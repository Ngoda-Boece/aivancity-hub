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

const { createApp } = appModule;
const { JsonStore } = storeModule;
const { runNotifications } = notificationsModule;
const { dailyBackup } = backupModule;
const { purgeExpired } = countersModule;

const PORT = 8787;
createApp().listen(PORT);
const express = httpServerHandler({ port: PORT });

// Serialise D1 round-trips inside one isolate so a hydrate never interleaves with a persist.
let chain = Promise.resolve();
const exclusive = fn => (chain = chain.then(fn, fn));

export default {
  async fetch(request, env, ctx) {
    globalThis.__HUB_ENV = env;
    await exclusive(() => JsonStore.hydrateAll(env.DB));
    const response = await express.fetch(request, env, ctx);
    // Streaming responses (chat) keep running; persist once the body is done or right away otherwise.
    ctx.waitUntil(exclusive(() => JsonStore.persistAll()).catch(err => console.error('[store] persist failed:', err.message)));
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
      // Daily backup between 03:00 and 03:05 UTC (dailyBackup is idempotent per day).
      const now = new Date(event.scheduledTime || Date.now());
      if (now.getUTCHours() === 3 && now.getUTCMinutes() < 5) {
        const b = await dailyBackup(env.DB, now);
        console.log(`[backup] ${b.day} : ${b.skipped ? 'déjà faite' : `${b.rows} lignes`}`);
      }
    })());
  },
};
