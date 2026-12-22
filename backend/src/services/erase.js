'use strict';

/**
 * Erases everything the Hub keeps about one address (account, tasks, revision,
 * conversations, documents, messages, usage…), on Workers (D1 + KV) or Node (DATA_DIR).
 *
 * In production the administrator only leaves a request (npm run effacer): a row
 * kv('erase', address). The Worker's cron runs it within 5 minutes, because only the
 * Worker holds the secrets and bindings needed to find every piece of data.
 * Offline exports (npm run backup) and D1 Time Travel are not touched.
 */
const { JsonStore } = require('./store');
const chats = require('./chats');
const docs = require('./docs');
const shares = require('./shares');
const feedback = require('./feedback');
const usage = require('./usage');
const resets = require('./resets');
const accounts = require('./accounts'); // also registers the accounts store
require('./notifications'); // push, academics, revision and decks stores

const REQUESTS = 'erase';
/** Every per-student store; « revoked » is keyed by session and holds no address. */
const studentStores = () => [...JsonStore.all].filter(s => s.ns !== 'revoked');

async function eraseAccount(email, d1 = globalThis.__HUB_ENV?.DB || null) {
  const key = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(key)) throw new Error('Adresse invalide.');

  // Files first: their list is in the tables erased next, so a failure here can be retried.
  await docs.forget(key);
  await feedback.forget(key);
  await chats.forget(key);
  await shares.forget(key);
  await usage.forget(key);
  await resets.clear(key);
  await accounts.clearFailures(key);

  if (!d1) {
    for (const s of studentStores()) { s.set(key, null); s.flush(); }
    return;
  }
  const names = [...studentStores().map(s => s.ns), 'decks-import'];
  const marks = names.map(() => '?').join(', ');
  await d1.batch([
    d1.prepare(`DELETE FROM kv WHERE key = ? AND ns IN (${marks})`).bind(key, ...names),
    d1.prepare(`DELETE FROM kv_backup WHERE key = ? AND ns IN (${marks})`).bind(key, ...names),
    d1.prepare("DELETE FROM counters WHERE key = ? OR (key LIKE 'rl:%' AND substr(key, -length(?)) = ?)").bind(`forgot:${key}`, `:${key}`, `:${key}`),
  ]);
  for (const s of studentStores()) s.evict(key);
}

/** Cron: runs the pending requests; a request that fails stays and is tried again. */
async function runEraseRequests(d1) {
  const { results } = await d1.prepare('SELECT key FROM kv WHERE ns = ?').bind(REQUESTS).all();
  let done = 0;
  for (const { key } of results) {
    try {
      await eraseAccount(key, d1);
      await d1.prepare('DELETE FROM kv WHERE ns = ? AND key = ?').bind(REQUESTS, key).run();
      done++;
    } catch (err) {
      console.error('[erase] à reprendre au prochain passage :', err.message);
    }
  }
  return done;
}

module.exports = { eraseAccount, runEraseRequests, REQUESTS };
