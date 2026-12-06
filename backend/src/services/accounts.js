'use strict';

const crypto = require('crypto');
const path = require('path');
const { promisify } = require('util');
const config = require('../config');
const { JsonStore } = require('./store');
const { isWorker } = require('../lib/runtime');
const counters = require('./counters');

const scrypt = promisify(crypto.scrypt);
const KEYLEN = 64;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;

/**
 * Local accounts: the first password used with an address becomes that
 * account's password; it can be changed later. Only a salted scrypt hash is
 * stored, in a file separate from user data. The plain password is never
 * stored, logged or sent anywhere.
 */
const accounts = new JsonStore(path.join(config.dataDir, 'accounts.json'), 'accounts');
if (!isWorker) process.on('exit', () => accounts.flush());

/**
 * Failed sign-ins per address, shared by every instance (counters.js):
 * 5 failures within a 15-minute window lock the address until the window ends.
 */
const failKey = email => `fail:${email}`;

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

/** A real scrypt hash of a random password, computed once: unknown addresses cost the same as known ones. */
let dummy = null;
const dummyHash = () => (dummy ||= hashPassword(crypto.randomBytes(18).toString('base64')));

async function checkPassword(password, stored) {
  const [scheme, N, r, p, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem });
  return crypto.timingSafeEqual(actual, expected);
}

function find(email) {
  return accounts.data.users[email.toLowerCase()] || null;
}

async function lockedFor(email) {
  const { count, resetAt } = await counters.peek(failKey(email), LOCK_MS);
  return count >= MAX_FAILURES ? Math.max(1000, resetAt - Date.now()) : 0;
}

async function recordFailure(email) {
  await counters.hit(failKey(email), LOCK_MS);
}

function sameText(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Who may create an account (F-001). Without this, the first person to type a
 * student's address would own that account.
 *  - address listed in ALLOWED_EMAILS → yes;
 *  - INVITE_CODES set → only with a valid code;
 *  - neither set → open in development, closed in production.
 */
function signupPolicy() {
  if (config.inviteCodes.length) return 'invite';
  if (config.allowedEmails.length || config.isProd) return 'closed';
  return 'open';
}

function mayCreate(key, invite) {
  if (config.allowedEmails.includes(key)) return true;
  const policy = signupPolicy();
  if (policy === 'open') return true;
  if (policy === 'invite') return typeof invite === 'string' && config.inviteCodes.some(c => sameText(c, invite.trim()));
  return false;
}

/**
 * Signs in, creating the account on first use when sign-up is allowed.
 * Returns { status: 'created' | 'ok' | 'wrong' | 'locked', account?, retryAfterMs? }.
 * An unknown address without a valid invitation answers 'wrong', exactly like a wrong password.
 */
async function signIn(email, password, name, invite) {
  const key = email.toLowerCase();
  const wait = await lockedFor(key);
  if (wait) return { status: 'locked', retryAfterMs: wait };

  const existing = find(key);
  if (!existing) {
    if (!mayCreate(key, invite)) {
      // Same work and same answer as a wrong password: the response must not tell
      // whether an address has an account (account enumeration).
      await checkPassword(password, await dummyHash());
      await recordFailure(key);
      return { status: 'wrong' };
    }
    const now = new Date().toISOString();
    const hash = await hashPassword(password);
    if (find(key)) return signIn(email, password, name, invite); // created concurrently
    const account = { name, hash, createdAt: now, passwordChangedAt: now, version: 1 };
    accounts.data.users[key] = account;
    accounts.flush();
    return { status: 'created', account };
  }

  if (await checkPassword(password, existing.hash)) {
    await counters.reset(failKey(key));
    return { status: 'ok', account: existing };
  }
  await recordFailure(key);
  return { status: 'wrong' };
}

/** Returns { status: 'ok' | 'wrong' | 'missing', account? }. */
async function changePassword(email, current, next) {
  const key = email.toLowerCase();
  const existing = find(key);
  if (!existing) return { status: 'missing' };
  if (!(await checkPassword(current, existing.hash))) return { status: 'wrong' };
  existing.hash = await hashPassword(next);
  existing.passwordChangedAt = new Date().toISOString();
  existing.version = (existing.version || 1) + 1;
  accounts.flush();
  return { status: 'ok', account: existing };
}

/**
 * New password through an e-mailed reset link (« Mot de passe oublié »).
 * Refused if the password changed since the link was sent (version mismatch).
 * Bumping the version signs out every existing session; the lockout counter is cleared.
 * Returns { status: 'ok' | 'stale' | 'missing', account? }.
 */
async function resetPassword(email, next, expectedVersion) {
  const key = email.toLowerCase();
  const existing = find(key);
  if (!existing) return { status: 'missing' };
  if ((existing.version || 1) !== expectedVersion) return { status: 'stale' };
  existing.hash = await hashPassword(next);
  existing.passwordChangedAt = new Date().toISOString();
  existing.version = (existing.version || 1) + 1;
  accounts.flush();
  await counters.reset(failKey(key)).catch(() => {});
  return { status: 'ok', account: existing };
}

/** Current password version: sessions signed with an older version are refused. */
function passwordVersion(email) {
  return find(email)?.version ?? null;
}

function list() {
  return Object.entries(accounts.data.users).map(([email, a]) => ({
    email, name: a.name, createdAt: a.createdAt, passwordChangedAt: a.passwordChangedAt,
  }));
}

/** Deletes an account so its owner can register again (e.g. it was claimed by someone else). */
function remove(email) {
  const key = email.toLowerCase();
  if (!accounts.data.users[key]) return false;
  delete accounts.data.users[key];
  counters.reset(failKey(key)).catch(() => {});
  accounts.flush();
  return true;
}

module.exports = { signupPolicy, signIn, changePassword, resetPassword, passwordVersion, list, remove, accounts };
