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
const pdfPath = f => path.join(dir(), 'files', `${f.replace(/[^\w.-]/g, '_')}.pdf`);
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
  try { return fs.readFileSync(pdfPath(row.file)); } catch { return null; }
}

/** Deletes a student's documents (account erased). A file another student also has is kept. */
async function forget(email) {
  const e = env();
  if (e?.DB) {
    const { results } = await e.DB.prepare('SELECT DISTINCT file FROM docs WHERE email = ? AND file NOT IN (SELECT file FROM docs WHERE email != ?)')
      .bind(k(email), k(email)).all();
    if (results.length && !e.DOCS) throw new Error('Stockage des documents (DOCS) indisponible.');
    for (const r of results) await e.DOCS.delete(r.file);
    await e.DB.prepare('DELETE FROM docs WHERE email = ?').bind(k(email)).run();
    return;
  }
  const index = readIndex();
  const mine = Object.values(index[k(email)] || {});
  if (!mine.length) return;
  delete index[k(email)];
  const used = new Set(Object.values(index).flatMap(d => Object.values(d)).map(r => r.file));
  for (const r of mine) if (!used.has(r.file)) fs.rmSync(pdfPath(r.file), { force: true });
  fs.writeFileSync(indexFile(), JSON.stringify(index, null, 2));
}

module.exports = { list, find, file, pick, forget };
