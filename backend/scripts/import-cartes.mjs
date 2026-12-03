// Importe les cartes de révision d'un carnet (cartes.json, hors dépôt) pour un étudiant.
//   node scripts/import-cartes.mjs --email prenom.nom@aivancity.education --deck mlops \
//     --title "MLOps" --file "<_Carnet>\cartes.json" [--remote | --local]
//     [--group "Clinic IA"]   dossier dans lequel le carnet est rangé (Cours et Réviser)
//     [--remplace ancien-id]  supprime un ancien carnet remplacé par celui-ci
// Sans --remote ni --local : écrit dans DATA_DIR/decks.json (serveur Node).
// Les autres carnets de l'étudiant sont conservés ; l'historique de révision n'est pas touché.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wrangler, arg, BACKEND } from './wrangler.mjs';

const email = String(arg('email', '')).toLowerCase();
const deck = String(arg('deck', '')).toLowerCase();
const title = String(arg('title', deck));
const file = arg('file');
const group = arg('group') && arg('group') !== true ? String(arg('group')).trim() : '';
const replaces = arg('remplace') && arg('remplace') !== true ? String(arg('remplace')).toLowerCase() : '';
if (!/^[^@\s]+@[^@\s]+$/.test(email) || !/^[a-z0-9-]{2,64}$/.test(deck) || !file || file === true) {
  console.error('Usage : --email <adresse> --deck <id> --title <titre> --file <cartes.json> [--remote|--local]');
  process.exit(1);
}

const TYPES = new Set(['qcm', 'vrai_faux', 'trous', 'association', 'explication']);
const cards = JSON.parse(fs.readFileSync(file, 'utf8'));
const errors = [];
const ids = new Set();
for (const c of cards) {
  if (!/^[a-z0-9-]{6,64}$/.test(c.id || '') || ids.has(c.id)) errors.push(`${c.id} : identifiant`);
  ids.add(c.id);
  if (!TYPES.has(c.type)) errors.push(`${c.id} : type`);
  if (!c.question || !c.explication || c.reponse === undefined || !c.source?.document) errors.push(`${c.id} : champ manquant`);
  if (c.type === 'qcm' && !(Array.isArray(c.choix) && Number.isInteger(c.reponse) && c.reponse < c.choix.length)) errors.push(`${c.id} : QCM`);
}
if (errors.length) { console.error(`Cartes refusées :\n${errors.join('\n')}`); process.exit(1); }

const keep = ['id', 'session', 'type', 'question', 'choix', 'reponse', 'explication', 'source', 'difficulte', 'statut', 'version'];
const slim = cards.map(c => Object.fromEntries(keep.filter(k => c[k] !== undefined).map(k => [k, c[k]])));
// Optional: the session fiches (*.fiche.md) of the notebook, read in the app and by « Révisions ».
const fichesDir = arg('fiches');
let fiches;
if (fichesDir && fichesDir !== true) {
  fiches = {};
  for (const name of fs.readdirSync(fichesDir).filter(n => n.endsWith('.fiche.md')).sort()) {
    const rawMd = fs.readFileSync(path.join(fichesDir, name), 'utf8').replace(/\r\n/g, '\n');
    const fm = rawMd.match(/^---\n([\s\S]*?)\n---\n/);
    const field = k => fm?.[1].match(new RegExp(`^${k}:\\s*"?([^"\\n]*)"?`, 'm'))?.[1]?.trim() || '';
    const s = field('session') || name.split('-')[0];
    fiches[s] = { session: s, title: field('titre') || s, date: field('date') || null, md: (fm ? rawMd.slice(fm[0].length) : rawMd).trim() };
  }
  if (!Object.keys(fiches).length) { console.error(`Aucune fiche (*.fiche.md) dans ${fichesDir}`); process.exit(1); }
}
const entry = { title, ...(group ? { group } : {}), importedAt: new Date().toISOString(), cards: slim, ...(fiches ? { fiches } : {}) };
const summary = `${slim.length} cartes, ${new Set(slim.map(c => c.session)).size} séances${fiches ? `, ${Object.keys(fiches).length} fiches` : ''}, carnet « ${group ? `${group} › ` : ''}${title} » (${deck})${replaces ? `, remplace « ${replaces} »` : ''}`;
const target = arg('remote') ? '--remote' : arg('local') ? '--local' : null;

if (!target) {
  const dataDir = process.env.DATA_DIR || path.join(BACKEND, 'data');
  const f = path.join(dataDir, 'decks.json');
  const all = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { users: {} };
  all.users ||= {};
  all.users[email] ||= { decks: {} };
  all.users[email].decks[deck] = entry;
  if (replaces && replaces !== deck) delete all.users[email].decks[replaces];
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(f, JSON.stringify(all, null, 2));
  console.log(`Importé dans ${f} : ${summary}.`);
} else {
  const q = s => `'${String(s).replace(/'/g, "''")}'`;
  // Merge with the student's other notebooks already in D1.
  const out = wrangler(['d1', 'execute', 'aivancity-hub', target, '--json', '--command', `SELECT value FROM kv WHERE ns='decks' AND key=${q(email)}`], { quiet: true });
  const row = JSON.parse(out)[0]?.results?.[0];
  const current = row ? JSON.parse(row.value) : { decks: {} };
  current.decks ||= {};
  current.decks[deck] = entry;
  if (replaces && replaces !== deck) delete current.decks[replaces];
  // D1 refuses SQL statements over 100 KB: the value is built in a staging row
  // (ns « decks-import ») by chunks of 60 KB, then copied in one statement, so
  // the student's row is never left half-written.
  const json = JSON.stringify(current);
  const chunks = json.match(/[\s\S]{1,60000}/g);
  const now = Date.now();
  const stage = `ns = 'decks-import' AND key = ${q(email)}`;
  const sql = [
    `DELETE FROM kv WHERE ${stage};`,
    `INSERT INTO kv (ns, key, value, updated) VALUES ('decks-import', ${q(email)}, ${q(chunks[0])}, ${now});`,
    ...chunks.slice(1).map(c => `UPDATE kv SET value = value || ${q(c)} WHERE ${stage};`),
    `INSERT INTO kv (ns, key, value, updated) SELECT 'decks', key, value, ${now} FROM kv WHERE ${stage} AND json_valid(value)
ON CONFLICT(ns, key) DO UPDATE SET value = excluded.value, updated = excluded.updated;`,
    `DELETE FROM kv WHERE ${stage};`,
  ].join('\n') + '\n';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-cartes-'));
  try {
    fs.writeFileSync(path.join(dir, 'import.sql'), sql);
    wrangler(['d1', 'execute', 'aivancity-hub', target, '--yes', '--file', path.join(dir, 'import.sql')], { quiet: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`Importé dans D1 (${target.slice(2)}) : ${summary}.`);
}
