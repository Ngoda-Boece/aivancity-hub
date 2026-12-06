'use strict';

/**
 * Password reset links (« Mot de passe oublié »), following the OWASP Forgot
 * Password Cheat Sheet:
 *  - the token is 32 random bytes (CSPRNG); only its SHA-256 is stored;
 *  - one link per address: a new request replaces the previous one;
 *  - single use, valid 30 minutes, and tied to the password version, so it
 *    dies as soon as the password changes by any route.
 * Storage: D1 table password_resets on Workers (migration 0011), memory under Node.
 */
const crypto = require('crypto');

const TTL_MS = 30 * 60 * 1000;
const memory = new Map(); // tokenHash → { email, version, expires }
const db = () => globalThis.__HUB_ENV?.DB || null;
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Creates a link for an account; returns the raw token (to put in the e-mail only). */
async function create(email, version, now = Date.now()) {
  const key = email.toLowerCase();
  const token = crypto.randomBytes(32).toString('base64url');
  const row = { email: key, version, expires: now + TTL_MS };
  const d1 = db();
  if (d1) {
    await d1.batch([
      d1.prepare('DELETE FROM password_resets WHERE email = ? OR expires < ?').bind(key, now),
      d1.prepare('INSERT INTO password_resets (token_hash, email, version, expires) VALUES (?, ?, ?, ?)').bind(sha256(token), key, version, row.expires),
    ]);
  } else {
    for (const [h, r] of memory) if (r.email === key || r.expires < now) memory.delete(h);
    memory.set(sha256(token), row);
  }
  return token;
}

/** The pending reset for a token ({ email, version }) or null (unknown, malformed or expired). */
async function find(token, now = Date.now()) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
  const hash = sha256(token);
  const d1 = db();
  const row = d1
    ? await d1.prepare('SELECT email, version, expires FROM password_resets WHERE token_hash = ?').bind(hash).first()
    : memory.get(hash);
  if (!row || row.expires <= now) return null;
  return { email: row.email, version: row.version };
}

/** Forgets every link of an address (after a successful reset or a password change). */
async function clear(email) {
  const key = email.toLowerCase();
  const d1 = db();
  if (d1) await d1.prepare('DELETE FROM password_resets WHERE email = ?').bind(key).run();
  else for (const [h, r] of memory) if (r.email === key) memory.delete(h);
}

module.exports = { create, find, clear, TTL_MS, sha256, TOKEN_RE };
