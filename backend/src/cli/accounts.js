'use strict';

/**
 * Account administration (stop the server first: it keeps accounts in memory).
 *   npm run accounts -- list
 *   npm run accounts -- remove prenom.nom@aivancity.education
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
  console.log(accounts.remove(email) ? `Compte ${email} supprimé.` : `Aucun compte ${email}.`);
} else {
  console.log('Usage : npm run accounts -- list | remove <adresse>');
  process.exitCode = 1;
}
