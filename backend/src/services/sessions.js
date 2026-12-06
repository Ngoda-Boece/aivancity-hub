'use strict';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const path = require('path');
const config = require('../config');
const { JsonStore } = require('./store');

// Production: the `__Host-` prefix makes the browser refuse the cookie unless it is Secure, Path=/
// and without Domain, so no sub-domain or plain-HTTP page can plant or overwrite it.
// Local HTTP development keeps the plain name (a __Host- cookie needs HTTPS).
const LEGACY = 'ah_session';
const COOKIE = config.isProd ? '__Host-ah_session' : LEGACY;
const TTL_MS = config.sessionTtlHours * 3600 * 1000;

/**
 * Identity lives in a signed JWT stored in an httpOnly cookie (so page scripts
 * can never read it). Volatile server-side state — Microsoft tokens, scraped
 * data — lives in this map, keyed by the session id inside the JWT, and expires
 * with the session. Losing it on restart only degrades to "reconnect".
 */
const volatile = new Map();
let nextSweep = 0;

/**
 * Sessions ended by "Se déconnecter": their id is kept until the token would
 * have expired anyway, so a copied cookie stops working at logout (F-005).
 */
const revoked = new JsonStore(path.join(config.dataDir, 'revoked.json'), 'revoked');

function sweep() {
  const now = Date.now();
  if (now < nextSweep) return;
  nextSweep = now + 10 * 60 * 1000;
  for (const [sid, s] of volatile) if (s.expires <= now) volatile.delete(sid);
  for (const [sid, r] of Object.entries(revoked.data.users)) if (r.exp <= now) revoked.set(sid, null);
}

function createSession(res, user, extra = {}) {
  const sid = crypto.randomUUID();
  const claims = { sid, email: user.email, name: user.name, provider: user.provider, typ: 'session' };
  // Local accounts: a password change invalidates sessions signed with the old version.
  if (user.passwordVersion != null) claims.pv = user.passwordVersion;
  const token = jwt.sign(claims, config.jwtSecret, {
    expiresIn: Math.floor(TTL_MS / 1000),
  });
  volatile.set(sid, { ...extra, expires: Date.now() + TTL_MS });
  res.cookie(COOKIE, token, cookieOptions(TTL_MS));
  return sid;
}

function cookieOptions(maxAge) {
  return { httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge, path: '/' };
}

/** Sessions opened before the `__Host-` rename: same token moved to the new cookie, old one cleared. */
function upgradeCookie(res, session) {
  if (!session?.legacy) return;
  const left = session.exp * 1000 - Date.now();
  if (left > 0) res.cookie(COOKIE, session.token, cookieOptions(left));
  res.clearCookie(LEGACY, { path: '/' });
}

function readSession(req) {
  sweep();
  const legacy = !req.cookies?.[COOKIE] && COOKIE !== LEGACY && Boolean(req.cookies?.[LEGACY]);
  const token = legacy ? req.cookies[LEGACY] : req.cookies?.[COOKIE];
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    if (payload.typ !== 'session' || !payload.email) return null;
    if (payload.sid && revoked.get(payload.sid)) return null;
    return {
      sid: payload.sid,
      exp: payload.exp,
      legacy,
      token,
      passwordVersion: payload.pv ?? null,
      user: { email: payload.email, name: payload.name, provider: payload.provider },
      state: volatile.get(payload.sid) || null,
    };
  } catch {
    return null;
  }
}

function sessionState(sid) {
  let s = volatile.get(sid);
  if (!s) {
    s = { expires: Date.now() + TTL_MS };
    volatile.set(sid, s);
  }
  return s;
}

function destroySession(req, res) {
  const s = readSession(req);
  if (s) {
    volatile.delete(s.sid);
    revoked.set(s.sid, { exp: Date.now() + TTL_MS });
  }
  res.clearCookie(COOKIE, { path: '/' });
  if (COOKIE !== LEGACY) res.clearCookie(LEGACY, { path: '/' });
}

module.exports = { createSession, readSession, sessionState, destroySession, upgradeCookie, COOKIE, LEGACY };
