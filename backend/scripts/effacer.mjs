// Efface toutes les données d'un étudiant (compte, tâches, révisions, conversations, documents,
// messages, mesure d'usage…). Irréversible.
//   npm run effacer -- --email prenom.nom@aivancity.education --remote         → montre ce qui serait effacé
//   npm run effacer -- --email prenom.nom@aivancity.education --remote --yes   → efface
//   --local : base D1 locale (wrangler dev) ; sans --remote ni --local : serveur Node (DATA_DIR), arrêté.
// En ligne, le script dépose une demande que la tâche planifiée du Worker exécute dans les 5 minutes.
// Restent à part : tes exports hors ligne (npm run backup) et l'historique Time Travel de D1.
import { wrangler, arg, execSql } from './wrangler.mjs';

const email = String(arg('email', '')).trim().toLowerCase();
if (!/^[^@\s'"%&|<>^]+@[^@\s'"%&|<>^]+$/.test(email)) {
  console.error('Usage : npm run effacer -- --email <adresse> [--remote | --local] [--yes]');
  process.exit(1);
}
const target = arg('remote') ? '--remote' : arg('local') ? '--local' : null;

if (target) {
  const lit = `'${email}'`;
  // One column per count: D1 refuses more than 5 SELECT joined by UNION.
  const count = (label, from) => `(SELECT COUNT(*) FROM ${from}) AS "${label}"`;
  const sql = `SELECT ${[
    count('compte', `kv WHERE ns = 'accounts' AND key = ${lit}`),
    count('fiches de données', `kv WHERE ns NOT IN ('accounts', 'erase') AND key = ${lit}`),
    count('conversations', `chats WHERE email = ${lit}`),
    count('documents', `docs WHERE email = ${lit}`),
    count('partages', `shares WHERE email = ${lit}`),
    count('messages et avis', `feedback WHERE email = ${lit}`),
  ].join(', ')}`;
  const [row] = JSON.parse(wrangler(['d1', 'execute', 'aivancity-hub', target, '--json', '--command', sql], { quiet: true }))[0].results;
  console.log(`${email} (${target.slice(2)}) :`);
  for (const [quoi, n] of Object.entries(row)) console.log(`  ${String(n).padStart(4)}  ${quoi}`);
  console.log('  + mesure d’usage, copies quotidiennes, compteurs et liens de réinitialisation');
  if (!arg('yes')) {
    console.log('\nRien n’a été effacé. Relance avec --yes pour effacer définitivement.');
  } else {
    execSql(`INSERT INTO kv (ns, key, value, updated) VALUES ('erase', ${lit}, '{}', ${Date.now()}) ON CONFLICT(ns, key) DO NOTHING;`, target);
    console.log('\nDemande enregistrée : tout sera effacé au prochain passage de la tâche planifiée (5 minutes).');
    console.log('Relance la commande sans --yes ensuite : tous les compteurs doivent être à 0.');
  }
} else if (!arg('yes')) {
  console.log(`Rien n’a été effacé. Arrête le serveur Node, puis relance avec --yes pour effacer ${email} de DATA_DIR.`);
} else {
  const { default: erase } = await import('../src/services/erase.js');
  await erase.eraseAccount(email);
  console.log(`Données de ${email} effacées de DATA_DIR.`);
}
