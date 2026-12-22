'use strict';

/**
 * « Partager mon carnet » between students.
 *  - Workers: D1 table `shares` (migration 0008).
 *  - Node.js: DATA_DIR/shares.json.
 * A share is a frozen copy (cards + fiches) taken when the link is created,
 * valid 30 days, revocable by its author. The link token is the only key.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

const DAYS = 30;
const MAX_ACTIVE = 10;
const db = () => globalThis.__HUB_ENV?.DB || null;
const file = () => path.join(config.dataDir, 'shares.json');
const readAll = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; } };
const writeAll = all => { fs.mkdirSync(config.dataDir, { recursive: true }); fs.writeFileSync(file(), JSON.stringify(all)); };
const k = e => String(e).toLowerCase();

async function mine(email, now = Date.now()) {
  const d1 = db();
  if (d1) {
    const { results } = await d1.prepare('SELECT token, deck, title, created, expires, uses FROM shares WHERE email = ? AND expires > ? ORDER BY created DESC').bind(k(email), now).all();
    return results;
  }
  return Object.values(readAll()).filter(s => s.email === k(email) && s.expires > now)
    .sort((a, b) => b.created - a.created).map(({ token, deck, title, created, expires, uses }) => ({ token, deck, title, created, expires, uses }));
}

async function create(email, name, deck, title, payload, now = Date.now()) {
  if ((await mine(email, now)).length >= MAX_ACTIVE) return null;
  const row = { token: crypto.randomBytes(16).toString('base64url'), email: k(email), name, deck, title, payload: JSON.stringify(payload), created: now, expires: now + DAYS * 86400000, uses: 0 };
  const d1 = db();
  if (d1) {
    await d1.prepare('INSERT INTO shares (token, email, name, deck, title, payload, created, expires, uses) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)')
      .bind(row.token, row.email, row.name, row.deck, row.title, row.payload, row.created, row.expires).run();
  } else {
    const all = readAll();
    all[row.token] = row;
    writeAll(all);
  }
  return row;
}

async function find(token, now = Date.now()) {
  const d1 = db();
  const row = d1
    ? await d1.prepare('SELECT * FROM shares WHERE token = ?').bind(token).first()
    : readAll()[token] || null;
  return row && row.expires > now ? { ...row, payload: JSON.parse(row.payload) } : null;
}

async function used(token) {
  const d1 = db();
  if (d1) { await d1.prepare('UPDATE shares SET uses = uses + 1 WHERE token = ?').bind(token).run(); return; }
  const all = readAll();
  if (all[token]) { all[token].uses++; writeAll(all); }
}

async function revoke(email, token) {
  const d1 = db();
  if (d1) return (await d1.prepare('DELETE FROM shares WHERE token = ? AND email = ?').bind(token, k(email)).run()).meta?.changes > 0;
  const all = readAll();
  if (all[token]?.email !== k(email)) return false;
  delete all[token];
  writeAll(all);
  return true;
}

/** Deletes every link of a student (account erased). */
async function forget(email) {
  const d1 = db();
  if (d1) { await d1.prepare('DELETE FROM shares WHERE email = ?').bind(k(email)).run(); return; }
  const all = readAll();
  const kept = Object.fromEntries(Object.entries(all).filter(([, s]) => s.email !== k(email)));
  if (Object.keys(kept).length !== Object.keys(all).length) writeAll(kept);
}

module.exports = { mine, create, find, used, revoke, forget, DAYS, MAX_ACTIVE };
