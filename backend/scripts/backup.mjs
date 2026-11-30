// Sauvegarde hors ligne de la base D1 (export SQL), avec rotation.
//   node scripts/backup.mjs [--dir <dossier>] [--keep 30]
// Dossier par défaut : BACKUP_DIR, sinon ~/OneDrive/Documents/Sauvegardes/aivancity-hub.
// Le Worker fait aussi une copie quotidienne dans D1 (table kv_backup, 7 jours) et
// D1 garde un historique « Time Travel » restaurable à la minute près.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wrangler, arg } from './wrangler.mjs';

const dir = String(arg('dir', process.env.BACKUP_DIR || path.join(os.homedir(), 'OneDrive', 'Documents', 'Sauvegardes', 'aivancity-hub')));
const keep = Number(arg('keep', 30)) || 30;
fs.mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
const file = path.join(dir, `aivancity-hub-${stamp}.sql`);
wrangler(['d1', 'export', 'aivancity-hub', '--remote', '--output', file], { quiet: true });
const size = fs.statSync(file).size;
if (size < 50) throw new Error(`Export vide : ${file}`);

const all = fs.readdirSync(dir).filter(f => /^aivancity-hub-.*\.sql$/.test(f)).sort();
const removed = all.slice(0, Math.max(0, all.length - keep));
for (const f of removed) fs.rmSync(path.join(dir, f));
console.log(`Sauvegarde : ${file} (${Math.round(size / 1024)} Ko). ${all.length - removed.length} gardée(s), ${removed.length} supprimée(s).`);
