'use strict';

/**
 * Course documents (PDF) of a student, imported from his PC (scripts/sync-docs.mjs).
 *  - Workers: index in D1 (table docs, migration 0006), file in KV (binding DOCS).
 *  - Node.js: DATA_DIR/docs/index.json + DATA_DIR/docs/files/<key>.pdf
 * A student only ever reads his own rows: every query is scoped by e-mail.
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');

const env = () => globalThis.__HUB_ENV || null;
const dir = () => path.join(config.dataDir, 'docs');
const indexFile = () => path.join(dir(), 'index.json');
const readIndex = () => { try { return JSON.parse(fs.readFileSync(indexFile(), 'utf8')); } catch { return {}; } };
const k = email => String(email).toLowerCase();
// `source` is the path relative to the course folder on the student's PC (no user name, no drive):
// « Cours » uses its folders to sort the student's own work into sub-sections.
const PUBLIC = ['id', 'deck', 'session', 'title', 'kind', 'size', 'updated', 'source'];
const pick = r => Object.fromEntries(PUBLIC.map(f => [f, r[f] ?? null]));

async function list(email, deck) {
  const e = env();
  if (e?.DB) {
    const sql = `SELECT ${PUBLIC.join(', ')} FROM docs WHERE email = ?${deck ? ' AND deck = ?' : ''} ORDER BY deck, session, kind DESC, title`;
    const stmt = e.DB.prepare(sql);
    const { results } = await (deck ? stmt.bind(k(email), deck) : stmt.bind(k(email))).all();
    return results;
  }
  return Object.values(readIndex()[k(email)] || {})
    .filter(r => !deck || r.deck === deck)
    .sort((a, b) => `${a.deck}${a.session}${a.title}`.localeCompare(`${b.deck}${b.session}${b.title}`))
    .map(pick);
}

async function find(email, id) {
  const e = env();
  if (e?.DB) return e.DB.prepare('SELECT * FROM docs WHERE email = ? AND id = ?').bind(k(email), id).first();
  return readIndex()[k(email)]?.[id] || null;
}

/** The PDF bytes (ArrayBuffer on Workers, Buffer on Node), or null. */
async function file(row) {
  const e = env();
  if (e?.DOCS) return e.DOCS.get(row.file, 'arrayBuffer');
  try { return fs.readFileSync(path.join(dir(), 'files', `${row.file.replace(/[^\w.-]/g, '_')}.pdf`)); } catch { return null; }
}

module.exports = { list, find, file, pick };
