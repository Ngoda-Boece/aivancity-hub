'use strict';

/**
 * Account administration (stop the server first: it keeps accounts in memory).
 *   npm run accounts -- list
 *   npm run accounts -- remove prenom.nom@aivancity.education
 * Only the accounts of a local Node server (DATA_DIR). For the online Hub, and to erase
 * all of a student's data: npm run effacer (scripts/effacer.mjs).
 * Removing an account lets its owner register again with a new password,
 * for instance when someone else claimed the address first.
 */
const accounts = require('../services/accounts');

const [command, email] = process.argv.slice(2);

if (command === 'list') {
  const all = accounts.list();
  if (!all.length) console.log('Aucun compte.');
  for (const a of all) console.log(`${a.email}\t${a.name}\tcréé ${a.createdAt}\tmot de passe ${a.passwordChangedAt}`);
} else if (command === 'remove' && email) {
  console.log(accounts.remove(email) ? `Compte ${email} supprimé de DATA_DIR.` : `Aucun compte ${email} dans DATA_DIR.`);
  console.log('Le Hub en ligne n’est pas concerné : utilise « npm run effacer -- --email <adresse> --remote ».');
} else {
  console.log('Usage : npm run accounts -- list | remove <adresse>');
  process.exitCode = 1;
}
