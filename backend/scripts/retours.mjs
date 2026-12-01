// Lit les avis et messages des étudiants (lecture seule).
//   npm run retours            → en ligne (D1 distant)
//   npm run retours -- --local → base D1 locale
import { wrangler, arg } from './wrangler.mjs';

const where = arg('local') ? '--local' : '--remote';
const q = sql => JSON.parse(wrangler(['d1', 'execute', 'aivancity-hub', where, '--json', '--command', sql], { quiet: true }))[0].results;

const [avg] = q("SELECT COUNT(*) AS n, ROUND(AVG(rating), 2) AS moyenne FROM feedback WHERE kind = 'rating'");
const dist = q("SELECT rating, COUNT(*) AS n FROM feedback WHERE kind = 'rating' GROUP BY rating ORDER BY rating DESC");
console.log(`\nAvis : ${avg.n}${avg.n ? `, moyenne ${String(avg.moyenne).replace('.', ',')}/5 (objectif 4,5)` : ''}`);
for (const d of dist) console.log(`  ${'★'.repeat(d.rating)}${'☆'.repeat(5 - d.rating)}  ${d.n}`);

const rows = q('SELECT kind, rating, message, meta, created FROM feedback ORDER BY id DESC LIMIT 30');
const label = { rating: 'Avis', idea: 'Idée', bug: 'Problème', other: 'Autre' };
console.log(`\n30 derniers retours :`);
for (const r of rows) {
  const m = JSON.parse(r.meta || '{}');
  const when = new Date(r.created).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });
  console.log(`- ${when} · ${label[r.kind] || r.kind}${r.rating ? ` ${r.rating}/5` : ''} · ${m.page || '?'} · ${m.version || ''}`);
  if (r.message) console.log(`    ${r.message.replace(/\n/g, '\n    ')}`);
  if (m.photos) console.log(`    📷 ${m.photos} photo${m.photos > 1 ? 's' : ''} (à voir dans le tableau de bord #/admin)`);
}
