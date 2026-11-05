'use strict';

const { readSession } = require('../services/sessions');
const accounts = require('../services/accounts');
const { HttpError } = require('../lib/http');

/**
 * Attaches req.user / req.session when a valid session cookie is present.
 * A local session is only valid while its account exists with the same
 * password version (changing the password signs out other devices).
 */
function loadSession(req, _res, next) {
  const s = readSession(req);
  const stale = s && s.user.provider === 'local' && accounts.passwordVersion(s.user.email) !== s.passwordVersion;
  if (s && !stale) {
    req.user = s.user;
    req.session = s;
  }
  next();
}

function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'unauthenticated', 'Session expirée, reconnectez-vous.'));
  next();
}

module.exports = { loadSession, requireAuth };
