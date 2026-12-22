// Répond à un message « Écrire à l'équipe ». L'étudiant est prévenu par notification
// au prochain passage de la tâche planifiée (5 min) et voit la réponse dans l'app.
//   npm run repondre -- --id 3 --message "Salut ..."        → en ligne (D1 distant)
//   npm run repondre -- --id 3 --file reponse.txt [--local]
//   ajouter --dry pour afficher sans écrire
import fs from 'node:fs';
import { wrangler, arg, execSql } from './wrangler.mjs';

const id = Number(arg('id'));
const text = String(arg('file') ? fs.readFileSync(arg('file'), 'utf8') : arg('message') || '').trim();
if (!Number.isSafeInteger(id) || id <= 0 || text.length < 2) {
  console.error('Usage : npm run repondre -- --id <n> --message "<texte>" | --file <fichier> [--local] [--dry]');
  process.exit(1);
}
if (text.length > 2000) { console.error('Réponse trop longue (2000 caractères max).'); process.exit(1); }
const where = arg('local') ? '--local' : '--remote';
const q = sql => JSON.parse(wrangler(['d1', 'execute', 'aivancity-hub', where, '--json', '--command', sql], { quiet: true }))[0].results;
const lit = s => `'${String(s).replace(/'/g, "''")}'`;

const [row] = q(`SELECT id, kind, message, reply FROM feedback WHERE id = ${id}`);
if (!row) { console.error(`Message #${id} introuvable.`); process.exit(1); }
if (row.kind === 'rating') { console.error(`#${id} est un avis noté : pas de réponse possible.`); process.exit(1); }
console.log(`#${id} : ${row.message}\n${row.reply ? `(remplace la réponse : ${row.reply})\n` : ''}→ ${text}`);
if (arg('dry')) process.exit(0);
execSql(`UPDATE feedback SET reply = ${lit(text)}, replied = ${Date.now()}, reply_notified = 0, reply_seen = 0 WHERE id = ${id};`, where);
console.log('Réponse enregistrée : notification envoyée dans les 5 minutes.');
