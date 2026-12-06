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
import resetsModule from './services/resets.js';
import backgroundModule from './lib/background.js';
import configModule from './config.js';
import jwt from 'jsonwebtoken';

const { createApp } = appModule;
const { JsonStore } = storeModule;
const { runNotifications } = notificationsModule;
const { dailyBackup } = backupModule;
const { purgeExpired } = countersModule;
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
    const release = await exclusive(() => JsonStore.hydrateScope(env.DB, scope));
    let response;
    try {
      response = await express.fetch(request, env, ctx);
    } catch (err) {
      release();
      throw err;
    }
    // Tasks started by the route after its answer (e.g. the reset e-mail) finish before the isolate sleeps.
    ctx.waitUntil(backgroundModule.drain());
    // Streaming responses (chat) keep running; persist once the body is done or right away otherwise.
    ctx.waitUntil(exclusive(() => JsonStore.persistAll())
      .catch(err => console.error('[store] persist failed:', err.message))
      .finally(release));
    return response;
  },

  async scheduled(event, env, ctx) {
    globalThis.__HUB_ENV = env;
    ctx.waitUntil((async () => {
      await exclusive(() => JsonStore.hydrateAll(env.DB));
      const result = await runNotifications(Date.now());
      await exclusive(() => JsonStore.persistAll());
      if (result.sent) console.log(`[cron] ${result.sent} notification(s) envoyée(s)`);
      await purgeExpired(env.DB).catch(err => console.warn('[counters] purge:', err.message));
      await env.DB.prepare('DELETE FROM password_resets WHERE expires < ?').bind(Date.now()).run().catch(err => console.warn('[resets] purge:', err.message));
      // Usage data older than 180 days.
      if (new Date(event.scheduledTime || Date.now()).getUTCMinutes() < 5) await usageModule.purge().catch(err => console.warn('[usage] purge:', err.message));
      // Daily backup between 03:00 and 03:05 UTC (dailyBackup is idempotent per day).
      const now = new Date(event.scheduledTime || Date.now());
      if (now.getUTCHours() === 3 && now.getUTCMinutes() < 5) {
        const b = await dailyBackup(env.DB, now);
        console.log(`[backup] ${b.day} : ${b.skipped ? 'déjà faite' : `${b.rows} lignes`}`);
      }
    })());
  },
};
