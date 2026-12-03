// Lit les avis et messages des étudiants (lecture seule).
//   npm run retours                      → en ligne (D1 distant)
//   npm run retours -- --local           → base D1 locale
//   npm run retours -- --photos <dossier> → télécharge aussi les photos jointes (fb-<id>-<n>.jpg)
//   npm run retours -- --json            → sortie JSON (pour le tri automatique)
import fs from 'node:fs';
import path from 'node:path';
import { wrangler, arg } from './wrangler.mjs';

const where = arg('local') ? '--local' : '--remote';
const q = sql => JSON.parse(wrangler(['d1', 'execute', 'aivancity-hub', where, '--json', '--command', sql], { quiet: true }))[0].results;

const rows = q('SELECT id, email, kind, rating, message, meta, created FROM feedback ORDER BY id DESC LIMIT 50')
  .map(r => ({ ...r, meta: JSON.parse(r.meta || '{}'), who: r.email.split('@')[0] }));

const dir = arg('photos');
if (typeof dir === 'string') {
  fs.mkdirSync(dir, { recursive: true });
  for (const r of rows) {
    r.files = [];
    for (let n = 0; n < (Number(r.meta.photos) || 0); n++) {
      const file = path.resolve(dir, `fb-${r.id}-${n}.jpg`);
      if (!fs.existsSync(file)) {
        // wrangler écrit la valeur brute sur stdout : on la lit en binaire.
        const out = wrangler(['kv', 'key', 'get', `fb/${r.id}/${n}`, '--binding', 'DOCS', where], { quiet: true, binary: true });
        fs.writeFileSync(file, out);
      }
      r.files.push(file);
    }
  }
}

if (arg('json')) {
  console.log(JSON.stringify(rows.map(({ email, ...r }) => r), null, 2));
  process.exit(0);
}

const ratings = rows.filter(r => r.kind === 'rating' && r.rating);
const avg = ratings.length ? ratings.reduce((a, r) => a + r.rating, 0) / ratings.length : 0;
console.log(`\nAvis : ${ratings.length}${ratings.length ? `, moyenne ${avg.toFixed(2).replace('.', ',')}/5 (objectif 4,5)` : ''}`);
for (let s = 5; s >= 1; s--) { const n = ratings.filter(r => r.rating === s).length; if (n) console.log(`  ${'★'.repeat(s)}${'☆'.repeat(5 - s)}  ${n}`); }

const label = { rating: 'Avis', idea: 'Idée', bug: 'Problème', other: 'Autre' };
console.log(`\n${Math.min(rows.length, 30)} derniers retours :`);
for (const r of rows.slice(0, 30)) {
  const when = new Date(r.created).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });
  console.log(`- #${r.id} · ${when} · ${r.who} · ${label[r.kind] || r.kind}${r.rating ? ` ${r.rating}/5` : ''} · ${r.meta.page || '?'} · ${r.meta.version || ''}`);
  if (r.message) console.log(`    ${r.message.replace(/\n/g, '\n    ')}`);
  if (r.files?.length) for (const f of r.files) console.log(`    📷 ${f}`);
  else if (r.meta.photos) console.log(`    📷 ${r.meta.photos} photo${r.meta.photos > 1 ? 's' : ''} (ajoute --photos <dossier> pour les télécharger)`);
}
