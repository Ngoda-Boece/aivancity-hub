'use strict';

/**
 * Student feedback: ratings (1–5 + comment) and « Écrire à l'équipe » messages.
 *  - Workers: D1 table `feedback` (migration 0004).
 *  - Node.js: one JSON line per entry in DATA_DIR/feedback.jsonl.
 * Admins are told by the cron (it loads every account, a student request does not).
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');

const db = () => globalThis.__HUB_ENV?.DB || null;
const kv = () => globalThis.__HUB_ENV?.DOCS || null;
const file = () => path.join(config.dataDir, 'feedback.jsonl');
const photoDir = () => path.join(config.dataDir, 'feedback-photos');

/** Photos joined to « Écrire à l'équipe » : at most 3, JPEG, sent within 15 min of the message. */
const MAX_PHOTOS = 3;
const PHOTO_WINDOW = 15 * 60 * 1000;

async function add({ email, kind, rating = null, message = '', meta = {} }, now = Date.now()) {
  const row = { kind, email: email.toLowerCase(), rating, message, meta: JSON.stringify(meta), created: now };
  const d1 = db();
  if (d1) {
    const r = await d1.prepare('INSERT INTO feedback (kind, email, rating, message, meta, created) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .bind(row.kind, row.email, row.rating, row.message, row.meta, row.created).first();
    return { id: r?.id ?? null };
  }
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.appendFileSync(file(), `${JSON.stringify({ ...row, id: now, notified: 0 })}\n`);
  return { id: now };
}

function readFile() {
  try { return fs.readFileSync(file(), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; }
}

async function findRow(id) {
  const d1 = db();
  if (d1) return d1.prepare('SELECT id, kind, email, meta, created FROM feedback WHERE id = ?').bind(id).first();
  return readFile().find(r => r.id === id) || null;
}

const photosOf = row => { try { return Number(JSON.parse(row?.meta || '{}').photos) || 0; } catch { return 0; } };
const nodeCount = id => { try { return fs.readdirSync(photoDir()).filter(f => f.startsWith(`${id}-`)).length; } catch { return 0; } };
const fail = code => Object.assign(new Error(code), { code });

/**
 * Adds one photo to the student's own message (not to a rating).
 * Returns the new count, or throws { code }: not_found | too_late | too_many.
 */
async function addPhoto(id, email, bytes, now = Date.now()) {
  const row = await findRow(id);
  if (!row || row.email !== email.toLowerCase() || row.kind === 'rating') throw fail('not_found');
  if (now - row.created > PHOTO_WINDOW) throw fail('too_late');
  const d1 = db();
  const store = kv();
  if (d1) {
    if (!store) throw fail('unavailable');
    const n = photosOf(row);
    if (n >= MAX_PHOTOS) throw fail('too_many');
    await store.put(`fb/${id}/${n}`, bytes, { metadata: { type: 'image/jpeg', created: now } });
    await d1.prepare("UPDATE feedback SET meta = json_set(COALESCE(meta, '{}'), '$.photos', ?) WHERE id = ?").bind(n + 1, id).run();
    return n + 1;
  }
  const n = nodeCount(id);
  if (n >= MAX_PHOTOS) throw fail('too_many');
  fs.mkdirSync(photoDir(), { recursive: true });
  fs.writeFileSync(path.join(photoDir(), `${id}-${n}.jpg`), Buffer.from(bytes));
  return n + 1;
}

/** Photo bytes for the admin dashboard, or null. */
async function photo(id, n) {
  if (db()) return kv() ? kv().get(`fb/${id}/${n}`, 'arrayBuffer') : null;
  try { return fs.readFileSync(path.join(photoDir(), `${id}-${n}.jpg`)); } catch { return null; }
}

/** Date of the student's last rating (to ask at most once a month). */
async function lastRatingAt(email) {
  const key = email.toLowerCase();
  const d1 = db();
  if (d1) {
    const r = await d1.prepare("SELECT MAX(created) AS t FROM feedback WHERE email = ? AND kind = 'rating'").bind(key).first();
    return r?.t ?? null;
  }
  return readFile().filter(r => r.email === key && r.kind === 'rating').reduce((m, r) => Math.max(m, r.created), 0) || null;
}

/** Cron (Workers): entries not yet announced to the admins; marks them as announced. */
async function takeUnnotified(limit = 20) {
  const d1 = db();
  if (!d1) return [];
  const { results } = await d1.prepare('SELECT id, kind, rating, message FROM feedback WHERE notified = 0 ORDER BY id LIMIT ?').bind(limit).all();
  if (results.length) await d1.prepare(`UPDATE feedback SET notified = 1 WHERE id IN (${results.map(() => '?').join(', ')})`).bind(...results.map(r => r.id)).run();
  return results;
}

/** Ratings and messages since a date, for the admin dashboard. */
async function summary(since) {
  const d1 = db();
  let rows;
  if (d1) rows = (await d1.prepare('SELECT id, kind, rating, message, meta, created, reply, replied, reply_seen FROM feedback WHERE created >= ? ORDER BY created DESC LIMIT 500').bind(since).all()).results;
  else rows = readFile().filter(r => r.created >= since).reverse();
  const ratings = rows.filter(r => r.kind === 'rating' && r.rating);
  const dist = [5, 4, 3, 2, 1].map(n => ({ stars: n, count: ratings.filter(r => r.rating === n).length }));
  return {
    count: ratings.length,
    avg: ratings.length ? Math.round((ratings.reduce((a, r) => a + r.rating, 0) / ratings.length) * 10) / 10 : null,
    dist,
    recent: rows.filter(r => r.message).slice(0, 12).map(r => ({
      id: r.id ?? null, kind: r.kind, rating: r.rating || null, message: r.message, created: r.created,
      photos: d1 ? photosOf(r) : (r.id ? nodeCount(r.id) : 0),
      reply: r.reply || null, replied: r.replied || null, replySeen: Boolean(r.reply_seen),
    })),
  };
}

/* ---------------------------------------------------------------- replies */

const REPLY_MAX = 2000;

/** Node.js fallback: rewrites the JSON lines file with one entry changed. */
function updateFile(id, patch) {
  const rows = readFile();
  const row = rows.find(r => r.id === id);
  if (!row) return null;
  Object.assign(row, typeof patch === 'function' ? patch(row) : patch);
  fs.writeFileSync(file(), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return row;
}

/** The team answers a message (not a rating). Returns false if the message does not exist. */
async function reply(id, text, now = Date.now()) {
  const d1 = db();
  if (d1) {
    const r = await d1.prepare("UPDATE feedback SET reply = ?, replied = ?, reply_notified = 0, reply_seen = 0 WHERE id = ? AND kind != 'rating'")
      .bind(text, now, id).run();
    return (r?.meta?.changes ?? 0) > 0;
  }
  const row = readFile().find(r => r.id === id);
  if (!row || row.kind === 'rating') return false;
  updateFile(id, { reply: text, replied: now, reply_notified: 0, reply_seen: 0 });
  return true;
}

/** The student's own messages (not ratings), newest first, with the team's answer. */
async function mine(email, limit = 20) {
  const key = email.toLowerCase();
  const d1 = db();
  const rows = d1
    ? (await d1.prepare("SELECT id, kind, message, created, reply, replied, reply_seen FROM feedback WHERE email = ? AND kind != 'rating' ORDER BY id DESC LIMIT ?").bind(key, limit).all()).results
    : readFile().filter(r => r.email === key && r.kind !== 'rating').reverse().slice(0, limit);
  return rows.map(r => ({
    id: r.id, kind: r.kind, message: r.message, created: r.created,
    reply: r.reply || null, replied: r.replied || null, unread: Boolean(r.reply) && !r.reply_seen,
  }));
}

/** The student opened the answer. */
async function markSeen(id, email) {
  const key = email.toLowerCase();
  const d1 = db();
  if (d1) {
    const r = await d1.prepare('UPDATE feedback SET reply_seen = 1 WHERE id = ? AND email = ? AND reply IS NOT NULL').bind(id, key).run();
    return (r?.meta?.changes ?? 0) > 0;
  }
  const row = readFile().find(r => r.id === id);
  if (!row || row.email !== key || !row.reply) return false;
  updateFile(id, { reply_seen: 1 });
  return true;
}

/** Cron: answers the students have not been told about yet; marks them as told. */
async function takeUnnotifiedReplies(limit = 20) {
  const d1 = db();
  if (!d1) return [];
  const { results } = await d1.prepare('SELECT id, email, reply FROM feedback WHERE reply IS NOT NULL AND reply_notified = 0 ORDER BY id LIMIT ?').bind(limit).all();
  if (results.length) await d1.prepare(`UPDATE feedback SET reply_notified = 1 WHERE id IN (${results.map(() => '?').join(', ')})`).bind(...results.map(r => r.id)).run();
  return results;
}

/** Deletes a student's ratings, messages and photos (account erased). */
async function forget(email) {
  const key = email.toLowerCase();
  const d1 = db();
  if (d1) {
    const { results } = await d1.prepare('SELECT id, meta FROM feedback WHERE email = ?').bind(key).all();
    for (const r of results) {
      const n = photosOf(r);
      if (n && !kv()) throw new Error('Stockage des photos (DOCS) indisponible.');
      for (let i = 0; i < n; i++) await kv().delete(`fb/${r.id}/${i}`);
    }
    await d1.prepare('DELETE FROM feedback WHERE email = ?').bind(key).run();
    return;
  }
  const rows = readFile();
  const mine = rows.filter(r => r.email === key);
  if (!mine.length) return;
  for (const r of mine) for (let i = 0; i < MAX_PHOTOS; i++) fs.rmSync(path.join(photoDir(), `${r.id}-${i}.jpg`), { force: true });
  fs.writeFileSync(file(), rows.filter(r => r.email !== key).map(r => `${JSON.stringify(r)}\n`).join(''));
}

module.exports = {
  add, lastRatingAt, takeUnnotified, summary, addPhoto, photo, MAX_PHOTOS,
  reply, mine, markSeen, takeUnnotifiedReplies, forget, REPLY_MAX,
};
