'use strict';

/**
 * Conversations with the assistants, kept on the server per student.
 *  - Workers: D1 table `chats` (migration 0005), one row per conversation.
 *  - Node.js: DATA_DIR/chats.json.
 * Limits: 40 conversations per assistant (the oldest are dropped), 80 messages
 * and 120 000 characters per conversation.
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');

const MAX_PER_BOT = 40;
const MAX_MESSAGES = 80;
const MAX_CHARS = 120000;

const db = () => globalThis.__HUB_ENV?.DB || null;
const file = () => path.join(config.dataDir, 'chats.json');
const readAll = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; } };
const writeAll = all => { fs.mkdirSync(config.dataDir, { recursive: true }); fs.writeFileSync(file(), JSON.stringify(all)); };
const k = email => String(email).toLowerCase();

/** Keeps the last messages within the limits. */
function trim(messages) {
  let out = messages.slice(-MAX_MESSAGES);
  while (out.length > 1 && JSON.stringify(out).length > MAX_CHARS) out = out.slice(1);
  return out;
}

async function list(email, bot) {
  const d1 = db();
  if (d1) {
    const { results } = await d1.prepare('SELECT id, bot, title, course, updated, json_array_length(messages) AS count FROM chats WHERE email = ? AND bot = ? ORDER BY updated DESC')
      .bind(k(email), bot).all();
    return results;
  }
  return Object.values(readAll()[k(email)] || {}).filter(c => c.bot === bot)
    .sort((a, b) => b.updated - a.updated).map(({ messages, ...c }) => ({ ...c, count: messages.length }));
}

async function get(email, id) {
  const d1 = db();
  if (d1) {
    const r = await d1.prepare('SELECT id, bot, title, course, messages, updated FROM chats WHERE email = ? AND id = ?').bind(k(email), id).first();
    return r ? { ...r, messages: JSON.parse(r.messages) } : null;
  }
  return readAll()[k(email)]?.[id] || null;
}

async function prune(email, bot) {
  const d1 = db();
  if (d1) {
    await d1.prepare('DELETE FROM chats WHERE email = ? AND bot = ? AND id NOT IN (SELECT id FROM chats WHERE email = ? AND bot = ? ORDER BY updated DESC LIMIT ?)')
      .bind(k(email), bot, k(email), bot, MAX_PER_BOT).run();
    return;
  }
  const all = readAll();
  const mine = Object.values(all[k(email)] || {}).filter(c => c.bot === bot).sort((a, b) => b.updated - a.updated);
  for (const c of mine.slice(MAX_PER_BOT)) delete all[k(email)][c.id];
  writeAll(all);
}

/** Creates or replaces a conversation. */
async function save(email, { id, bot, title, course = null, messages }, now = Date.now()) {
  const row = { id, bot, title, course, messages: trim(messages), updated: now };
  const d1 = db();
  if (d1) {
    await d1.prepare(`INSERT INTO chats (email, id, bot, title, course, messages, updated) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(email, id) DO UPDATE SET title = excluded.title, course = excluded.course, messages = excluded.messages, updated = excluded.updated`)
      .bind(k(email), id, bot, title, course, JSON.stringify(row.messages), now).run();
  } else {
    const all = readAll();
    (all[k(email)] ||= {})[id] = row;
    writeAll(all);
  }
  await prune(email, bot);
  return row;
}

async function rename(email, id, title) {
  const d1 = db();
  if (d1) return (await d1.prepare('UPDATE chats SET title = ? WHERE email = ? AND id = ?').bind(title, k(email), id).run()).meta?.changes > 0;
  const all = readAll();
  const c = all[k(email)]?.[id];
  if (!c) return false;
  c.title = title;
  writeAll(all);
  return true;
}

async function remove(email, id) {
  const d1 = db();
  if (d1) return (await d1.prepare('DELETE FROM chats WHERE email = ? AND id = ?').bind(k(email), id).run()).meta?.changes > 0;
  const all = readAll();
  if (!all[k(email)]?.[id]) return false;
  delete all[k(email)][id];
  writeAll(all);
  return true;
}

/** Deletes every conversation of a student (account erased). */
async function forget(email) {
  const d1 = db();
  if (d1) { await d1.prepare('DELETE FROM chats WHERE email = ?').bind(k(email)).run(); return; }
  const all = readAll();
  if (!all[k(email)]) return;
  delete all[k(email)];
  writeAll(all);
}

module.exports = { list, get, save, rename, remove, forget, MAX_PER_BOT, MAX_MESSAGES };
