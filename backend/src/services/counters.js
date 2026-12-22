'use strict';

/**
 * Fixed-window counters shared by every server instance.
 *  - Cloudflare Workers: one D1 row per key, incremented atomically
 *    (INSERT … ON CONFLICT … RETURNING), so the limits hold even when
 *    Cloudflare runs several instances of the Worker at once.
 *  - Node.js (single process): in memory.
 * Used for rate limits and for the per-address lockout after failed sign-ins.
 */
const memory = new Map();
let nextSweep = 0;

const db = () => globalThis.__HUB_ENV?.DB || null;
const windowStart = (now, windowMs) => Math.floor(now / windowMs) * windowMs;

function sweepMemory(now) {
  if (now < nextSweep) return;
  nextSweep = now + 60 * 1000;
  for (const [k, v] of memory) if (v.expires <= now) memory.delete(k);
}

/** Adds one hit and returns { count, resetAt } for the current window. */
async function hit(key, windowMs, now = Date.now()) {
  const start = windowStart(now, windowMs);
  const resetAt = start + windowMs;
  const d1 = db();
  if (d1) {
    const row = await d1.prepare(
      `INSERT INTO counters (key, win, count, expires) VALUES (?1, ?2, 1, ?3)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN counters.win = excluded.win THEN counters.count + 1 ELSE 1 END,
         win = excluded.win, expires = excluded.expires
       RETURNING count`,
    ).bind(key, start, resetAt).first();
    return { count: row?.count ?? 1, resetAt };
  }
  sweepMemory(now);
  const e = memory.get(key);
  if (!e || e.win !== start) { memory.set(key, { win: start, count: 1, expires: resetAt }); return { count: 1, resetAt }; }
  e.count++;
  return { count: e.count, resetAt };
}

/** Current count without adding a hit. */
async function peek(key, windowMs, now = Date.now()) {
  const start = windowStart(now, windowMs);
  const resetAt = start + windowMs;
  const d1 = db();
  if (d1) {
    const row = await d1.prepare('SELECT count FROM counters WHERE key = ? AND win = ?').bind(key, start).first();
    return { count: row?.count ?? 0, resetAt };
  }
  const e = memory.get(key);
  return { count: e && e.win === start ? e.count : 0, resetAt };
}

async function reset(key) {
  const d1 = db();
  if (d1) await d1.prepare('DELETE FROM counters WHERE key = ?').bind(key).run();
  else memory.delete(key);
}

/** Forgets every counter whose key starts with `prefix`. */
async function resetPrefix(prefix) {
  const d1 = db();
  if (d1) await d1.prepare('DELETE FROM counters WHERE key >= ? AND key < ?').bind(prefix, `${prefix}\u{10FFFF}`).run();
  else for (const k of memory.keys()) if (k.startsWith(prefix)) memory.delete(k);
}

/** Cron housekeeping (Workers): drops expired rows. */
async function purgeExpired(d1, now = Date.now()) {
  await d1.prepare('DELETE FROM counters WHERE expires < ?').bind(now - 60 * 1000).run();
}

module.exports = { hit, peek, reset, resetPrefix, purgeExpired };
