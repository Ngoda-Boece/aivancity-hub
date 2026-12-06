'use strict';

const { readSession, upgradeCookie } = require('../services/sessions');
const accounts = require('../services/accounts');
const { store } = require('../services/store');
const { HttpError } = require('../lib/http');

/**
 * Display name chosen by the student (Paramètres), else the account's name,
 * else the one signed into the session. Read on every request so a rename
 * shows up without signing in again. Reads never create a user record.
 */
function currentName(user) {
  const chosen = store.get(user.email)?.prefs?.displayName;
  if (chosen) return chosen;
  if (user.provider === 'local') return accounts.accounts.get(user.email)?.name || user.name;
  return user.name;
}

/**
 * Attaches req.user / req.session when a valid session cookie is present.
 * A local session is only valid while its account exists with the same
 * password version (changing the password signs out other devices).
 */
function loadSession(req, res, next) {
  const s = readSession(req);
  const stale = s && s.user.provider === 'local' && accounts.passwordVersion(s.user.email) !== s.passwordVersion;
  if (s && !stale) {
    req.user = { ...s.user, name: currentName(s.user) };
    req.session = s;
    upgradeCookie(res, s);
  }
  next();
}

function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'unauthenticated', 'Session expirée, reconnectez-vous.'));
  next();
}

module.exports = { loadSession, requireAuth };
