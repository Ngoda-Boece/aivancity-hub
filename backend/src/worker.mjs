/**
 * Cloudflare Workers entry point.
 *  - /api/* → the same Express app as under Node (nodejs_compat + node:http bridge);
 *  - everything else → static assets (frontend/), configured in wrangler.toml;
 *  - cron (every 5 min) → push notifications.
 * Per-user data lives in D1 (table kv): loaded before each request, written after it.
 */
import { httpServerHandler } from 'cloudflare:node';
import appModule from './app.js';
import storeModule from './services/store.js';
import notificationsModule from './services/notifications.js';
import backupModule from './services/backup.js';
import countersModule from './services/counters.js';
import usageModule from './services/usage.js';
import eraseModule from './services/erase.js';
import resetsModule from './services/resets.js';
import backgroundModule from './lib/background.js';
import configModule from './config.js';
import jwt from 'jsonwebtoken';

const { createApp } = appModule;
const { JsonStore } = storeModule;
const { runNotifications } = notificationsModule;
const { dailyBackup } = backupModule;
const { purgeExpired } = countersModule;
const { runEraseRequests } = eraseModule;
const config = configModule;

const PORT = 8787;
createApp().listen(PORT);
const express = httpServerHandler({ port: PORT });

// Current name first, then the one used before the `__Host-` rename (sessions.js).
const SESSION_COOKIES = ['__Host-ah_session', 'ah_session'];

/** Student of the request, from the signed session cookie (verified, never trusted blindly). */
function sessionClaims(request) {
  const parts = (request.headers.get('cookie') || '').split(/;\s*/);
  const name = SESSION_COOKIES.find(n => parts.some(c => c.startsWith(`${n}=`)));
  if (!name) return null;
  const raw = parts.find(c => c.startsWith(`${name}=`));
  try {
    const payload = jwt.verify(decodeURIComponent(raw.slice(name.length + 1)), config.jwtSecret);
    return payload.typ === 'session' && payload.email ? payload : null;
  } catch {
    return null;
  }
}

/**
 * What a request needs from D1:
 *  - the signed-in student's rows (and his session id for revocation);
 *  - at sign-in and « mot de passe oublié », the account of the address typed in;
 *  - with a reset link, the account its token belongs to;
 *  - bookings compare every student's bookings (room conflicts): full « store ».
 */
async function requestScope(request) {
  const url = new URL(request.url);
  const claims = sessionClaims(request);
  const scope = { email: claims?.email?.toLowerCase(), sid: claims?.sid };
  if (request.method === 'POST' && (url.pathname === '/api/auth/login' || url.pathname === '/api/auth/forgot')) {
    try { scope.loginEmail = String((await request.clone().json())?.email || '').toLowerCase().slice(0, 254); } catch { /* invalid body: the route answers 400 */ }
  }
  // Password reset link: the account is the one the (hashed) token points to.
  if (request.method === 'POST' && url.pathname === '/api/auth/reset') {
    try { scope.loginEmail = (await resetsModule.find((await request.clone().json())?.token))?.email; } catch { /* the route answers 400 */ }
  }
  if (url.pathname.startsWith('/api/bookings')) scope.full = ['store'];
  return scope;
}

const isWrite = method => !['GET', 'HEAD', 'OPTIONS'].includes(method);

/** Same error format as middleware/errors.js, for a change that could not be stored. */
function notSaved(status, code, message) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

/** Housekeeping steps of the cron are independent: one failing never skips the next. */
async function step(name, fn) {
  try { return await fn(); } catch (err) { console.error(`[cron] ${name} :`, err.message); return null; }
}

// Serialise D1 round-trips inside one isolate so a hydrate never interleaves with a persist.
let chain = Promise.resolve();
const exclusive = fn => (chain = chain.then(fn, fn));

export default {
  async fetch(request, env, ctx) {
    globalThis.__HUB_ENV = env;
    // Load only what this request needs (its student), not every student's data.
    const scope = await requestScope(request);
    // Emergency switch (wrangler var HUB_FULL_HYDRATE=1): back to loading every student.
    if (env.HUB_FULL_HYDRATE === '1') scope.full = true;
    const { release, conflict } = await exclusive(() => JsonStore.hydrateScope(env.DB, scope));
    let response;
    try {
      response = await express.fetch(request, env, ctx);
    } catch (err) {
      release();
      throw err;
    }
    // Tasks started by the route after its answer (e.g. the reset e-mail) finish before the isolate sleeps.
    ctx.waitUntil(backgroundModule.drain());
    const saving = exclusive(() => JsonStore.persistAll());
    if (!isWrite(request.method)) {
      ctx.waitUntil(saving.catch(err => console.error('[store] persist failed:', err.message)).finally(release));
      return response;
    }
    // A change is only confirmed to the student once it is stored in D1.
    try {
      await saving;
      if (!conflict()) return response;
      await response.body?.cancel();
      return notSaved(409, 'conflict', 'Ce compte vient d’être modifié ailleurs. Réessaie.');
    } catch (err) {
      console.error('[store] persist failed:', err.message);
      await response.body?.cancel();
      return notSaved(503, 'not_saved', 'Enregistrement impossible pour le moment. Réessaie dans un instant.');
    } finally {
      release();
    }
  },

  async scheduled(event, env, ctx) {
    globalThis.__HUB_ENV = env;
    ctx.waitUntil((async () => {
      const now = new Date(event.scheduledTime || Date.now());
      const hourly = now.getUTCMinutes() < 5;
      // Before the notifications: an erased student must not receive any more.
      const erased = await step('effacements', () => runEraseRequests(env.DB));
      if (erased) console.log(`[cron] ${erased} compte(s) effacé(s)`);

      await step('notifications', async () => {
        const release = await exclusive(() => JsonStore.hydrateAll(env.DB));
        try {
          const result = await runNotifications(Date.now());
          if (result.sent) console.log(`[cron] ${result.sent} notification(s) envoyée(s)`);
        } finally {
          await exclusive(() => JsonStore.persistAll()).finally(release);
        }
      });

      await step('compteurs', () => purgeExpired(env.DB));
      await step('liens expirés', () => env.DB.prepare('DELETE FROM password_resets WHERE expires < ?').bind(Date.now()).run());
      if (hourly) {
        await step('mesure d’usage (180 jours)', () => usageModule.purge());
        // Signed-out sessions whose cookie has expired anyway.
        await step('sessions révoquées', () => env.DB.prepare("DELETE FROM kv WHERE ns = 'revoked' AND json_extract(value, '$.exp') < ?").bind(Date.now()).run());
      }
      // Daily backup from 03:00 UTC (idempotent per day), tried again every hour if it failed.
      if (hourly && now.getUTCHours() >= 3) {
        const b = await step('sauvegarde', () => dailyBackup(env.DB, now));
        if (b && !b.skipped) console.log(`[backup] ${b.day} : ${b.rows} lignes`);
      }
    })());
  },
};
