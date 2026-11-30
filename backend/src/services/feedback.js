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
const file = () => path.join(config.dataDir, 'feedback.jsonl');

async function add({ email, kind, rating = null, message = '', meta = {} }, now = Date.now()) {
  const row = { kind, email: email.toLowerCase(), rating, message, meta: JSON.stringify(meta), created: now };
  const d1 = db();
  if (d1) {
    const r = await d1.prepare('INSERT INTO feedback (kind, email, rating, message, meta, created) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .bind(row.kind, row.email, row.rating, row.message, row.meta, row.created).first();
    return { id: r?.id ?? null };
  }
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.appendFileSync(file(), `${JSON.stringify({ ...row, notified: 0 })}\n`);
  return { id: null };
}

/** Date of the student's last rating (to ask at most once a month). */
async function lastRatingAt(email) {
  const key = email.toLowerCase();
  const d1 = db();
  if (d1) {
    const r = await d1.prepare("SELECT MAX(created) AS t FROM feedback WHERE email = ? AND kind = 'rating'").bind(key).first();
    return r?.t ?? null;
  }
  try {
    return fs.readFileSync(file(), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
      .filter(r => r.email === key && r.kind === 'rating').reduce((m, r) => Math.max(m, r.created), 0) || null;
  } catch { return null; }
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
  if (d1) rows = (await d1.prepare('SELECT kind, rating, message, created FROM feedback WHERE created >= ? ORDER BY created DESC LIMIT 500').bind(since).all()).results;
  else {
    try { rows = fs.readFileSync(file(), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => r.created >= since).reverse(); } catch { rows = []; }
  }
  const ratings = rows.filter(r => r.kind === 'rating' && r.rating);
  const dist = [5, 4, 3, 2, 1].map(n => ({ stars: n, count: ratings.filter(r => r.rating === n).length }));
  return {
    count: ratings.length,
    avg: ratings.length ? Math.round((ratings.reduce((a, r) => a + r.rating, 0) / ratings.length) * 10) / 10 : null,
    dist,
    recent: rows.filter(r => r.message).slice(0, 12).map(r => ({ kind: r.kind, rating: r.rating || null, message: r.message, created: r.created })),
  };
}

module.exports = { add, lastRatingAt, takeUnnotified, summary };
