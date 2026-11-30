// Importe les événements du campus (annonces BDE / école) dans le Hub.
//   npm run import:events -- --file events.json [--remote | --local | --data-dir <dossier>] [--replace]
// Format : [{ id, title, start, end?, location?, description?, tag?, organizer?, url?, source? }]
//   start/end en ISO 8601 (ex. 2026-12-03T18:00:00+01:00) ; tag : bde | ecole | career | tech | talk | sport | autre.
// --replace retire d'abord tous les événements existants. Les événements passés depuis plus de 30 jours sont retirés.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wrangler, arg } from './wrangler.mjs';

const file = arg('file');
if (!file || file === true || !fs.existsSync(file)) { console.error('Usage : npm run import:events -- --file events.json [--remote|--local|--data-dir <dossier>] [--replace]'); process.exit(1); }
const TAGS = new Set(['bde', 'ecole', 'career', 'tech', 'talk', 'sport', 'autre']);
const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
const errors = [];
const isIso = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && !Number.isNaN(Date.parse(v));
const events = raw.map((e, i) => {
  const where = `#${i + 1} ${e.title || ''}`;
  if (!/^[a-z0-9-]{3,64}$/.test(e.id || '')) errors.push(`${where} : id (minuscules, chiffres, tirets)`);
  if (!e.title || e.title.length > 140) errors.push(`${where} : titre`);
  if (!isIso(e.start)) errors.push(`${where} : start (ISO 8601 avec l'heure)`);
  if (e.end && (!isIso(e.end) || Date.parse(e.end) < Date.parse(e.start))) errors.push(`${where} : end`);
  if (e.tag && !TAGS.has(e.tag)) errors.push(`${where} : tag`);
  if (e.url && !/^https:\/\//.test(e.url)) errors.push(`${where} : url (https)`);
  return {
    id: e.id, title: e.title, start: new Date(e.start).toISOString(), end: e.end ? new Date(e.end).toISOString() : null,
    allDay: e.allDay === true, location: e.location || null, description: (e.description || '').slice(0, 400) || null, tag: e.tag || 'autre',
    organizer: e.organizer || null, url: e.url || null, source: e.source || null,
  };
});
if (errors.length) { console.error(`Événements refusés :\n${errors.join('\n')}`); process.exit(1); }

const now = Date.now();
const dataDir = arg('data-dir') && arg('data-dir') !== true ? arg('data-dir') : null;
if (dataDir) {
  const f = path.join(dataDir, 'events.json');
  const current = arg('replace') ? [] : (() => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return []; } })();
  const byId = new Map(current.map(e => [e.id, e]));
  for (const e of events) byId.set(e.id, e);
  const kept = [...byId.values()].filter(e => Date.parse(e.end || e.start) > now - 30 * 86400000);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(f, JSON.stringify(kept, null, 2));
  console.log(`${events.length} événements importés dans ${f} (${kept.length} au total).`);
} else {
  const target = arg('local') ? '--local' : '--remote';
  const q = v => (v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
  const sql = [
    ...(arg('replace') ? ['DELETE FROM events;'] : []),
    ...events.map(e => `INSERT INTO events (id, title, start, end, all_day, location, description, tag, organizer, url, source, updated) VALUES (${[e.id, e.title, e.start, e.end].map(q).join(', ')}, ${e.allDay ? 1 : 0}, ${[e.location, e.description, e.tag, e.organizer, e.url, e.source].map(q).join(', ')}, ${now})
ON CONFLICT(id) DO UPDATE SET title = excluded.title, start = excluded.start, end = excluded.end, all_day = excluded.all_day, location = excluded.location, description = excluded.description, tag = excluded.tag, organizer = excluded.organizer, url = excluded.url, source = excluded.source, updated = excluded.updated;`),
    `DELETE FROM events WHERE COALESCE(end, start) < ${q(new Date(now - 30 * 86400000).toISOString())};`,
  ].join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-events-'));
  try {
    fs.writeFileSync(path.join(dir, 'events.sql'), sql);
    wrangler(['d1', 'execute', 'aivancity-hub', target, '--yes', '--file', path.join(dir, 'events.sql')], { quiet: true });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(`${events.length} événements importés dans D1 (${target.slice(2)}).`);
}
