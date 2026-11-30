// Importe les données scolaires réelles d'un étudiant (préparées en JSON, hors dépôt).
//   node scripts/import-academics.mjs --email prenom.nom@aivancity.education --file data.json [--ics planning.ics] [--remote | --local]
// Format du JSON : { courses: [], grades: [], attendance: {}, deadlines: [], documents: [], sources: [] }
// (voir README). Sans --remote ni --local : écrit dans DATA_DIR/academics.json (serveur Node).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wrangler, arg, BACKEND } from './wrangler.mjs';

const email = String(arg('email', '')).toLowerCase();
const file = arg('file');
if (!/^[^@\s]+@[^@\s]+$/.test(email) || !file || file === true) {
  console.error('Usage : --email <adresse> --file <données.json> [--ics <fichier.ics>] [--remote|--local]');
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const ics = arg('ics');
if (ics && ics !== true) data.icsSnapshot = fs.readFileSync(ics, 'utf8');
data.importedAt = new Date().toISOString();

const summary = `${data.courses?.length || 0} cours, ${data.grades?.length || 0} notes, ${data.deadlines?.length || 0} échéances, ${data.documents?.length || 0} documents${data.icsSnapshot ? ', planning iCal' : ''}`;
const target = arg('remote') ? '--remote' : arg('local') ? '--local' : null;

if (!target) {
  const dataDir = process.env.DATA_DIR || path.join(BACKEND, 'data');
  const f = path.join(dataDir, 'academics.json');
  const all = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { users: {} };
  all.users ||= {};
  all.users[email] = data;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(f, JSON.stringify(all, null, 2));
  console.log(`Importé dans ${f} : ${summary}.`);
} else {
  const q = s => `'${String(s).replace(/'/g, "''")}'`;
  const sql = `INSERT INTO kv (ns, key, value, updated) VALUES ('academics', ${q(email)}, ${q(JSON.stringify(data))}, ${Date.now()})
ON CONFLICT(ns, key) DO UPDATE SET value = excluded.value, updated = excluded.updated;\n`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-import-'));
  try {
    fs.writeFileSync(path.join(dir, 'import.sql'), sql);
    wrangler(['d1', 'execute', 'aivancity-hub', target, '--yes', '--file', path.join(dir, 'import.sql')], { quiet: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`Importé dans D1 (${target.slice(2)}) : ${summary}.`);
}
