// Restauration.
//   Essai sans risque (base locale jetable) : node scripts/restore.mjs --test [--file <export.sql>]
//     → charge le dernier export dans une D1 locale isolée et compte les lignes par espace.
//   Depuis la copie quotidienne du Worker :  node scripts/restore.mjs --day 2026-11-30 --remote --yes
//     → remplace le contenu de kv par celui du jour choisi (kv_backup).
//   Restauration à la minute : npx wrangler d1 time-travel restore aivancity-hub --timestamp <ISO>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wrangler, arg } from './wrangler.mjs';

if (arg('test')) {
  const dir = String(arg('dir', process.env.BACKUP_DIR || path.join(os.homedir(), 'OneDrive', 'Documents', 'Sauvegardes', 'aivancity-hub')));
  let file = arg('file');
  if (!file || file === true) {
    const last = fs.readdirSync(dir).filter(f => /^aivancity-hub-.*\.sql$/.test(f)).sort().pop();
    if (!last) throw new Error(`Aucun export dans ${dir}`);
    file = path.join(dir, last);
  }
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-restore-test-'));
  try {
    wrangler(['d1', 'execute', 'aivancity-hub', '--local', '--persist-to', persist, '--yes', '--file', file], { quiet: true });
    const out = wrangler(['d1', 'execute', 'aivancity-hub', '--local', '--persist-to', persist, '--json', '--command',
      'SELECT ns, COUNT(*) AS n FROM kv GROUP BY ns ORDER BY ns'], { quiet: true });
    const rows = JSON.parse(out)[0].results;
    console.log(`Restauration d'essai de ${path.basename(file)} : ${rows.map(r => `${r.ns}=${r.n}`).join(', ') || 'table vide'}.`);
    if (!rows.length) process.exitCode = 2;
  } finally {
    fs.rmSync(persist, { recursive: true, force: true });
  }
} else if (arg('day')) {
  const day = String(arg('day'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('--day AAAA-MM-JJ');
  if (!arg('yes')) { console.error(`Ceci remplace toutes les données par celles du ${day}. Relancez avec --yes.`); process.exit(1); }
  const target = arg('remote') ? '--remote' : '--local';
  const n = JSON.parse(wrangler(['d1', 'execute', 'aivancity-hub', target, '--json', '--command',
    `SELECT COUNT(*) AS n FROM kv_backup WHERE day = '${day}'`], { quiet: true }))[0].results[0].n;
  if (!n) { console.error(`Aucune copie du ${day} : rien n’a changé.`); process.exit(1); }
  wrangler(['d1', 'execute', 'aivancity-hub', target, '--yes', '--command',
    `DELETE FROM kv WHERE EXISTS (SELECT 1 FROM kv_backup WHERE day = '${day}'); INSERT INTO kv (ns, key, value, updated) SELECT ns, key, value, updated FROM kv_backup WHERE day = '${day}';`]);
  console.log(`${n} lignes restaurées depuis la copie du ${day} (${target.slice(2)}).`);
} else {
  console.error('Usage : --test [--file x.sql] | --day AAAA-MM-JJ --remote --yes');
  process.exit(1);
}
