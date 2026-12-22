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

const MAX_FAILURES = 5; // from one place (a network address, or a device already used by the student)
const MAX_FAILURES_TOTAL = 50; // from everywhere together: guessing spread over many addresses
const LOCK_MS = 15 * 60 * 1000;

/**
 * Local accounts: the first password used with an address becomes that
 * account's password; it can be changed later. Only a salted scrypt hash is
 * stored, in a file separate from user data. The plain password is never
 * stored, logged or sent anywhere.
 */
const accounts = new JsonStore(path.join(config.dataDir, 'accounts.json'), 'accounts', { exclusiveField: 'hash' });
if (!isWorker) process.on('exit', () => accounts.flush());

/**
 * Failed sign-ins, shared by every instance (counters.js), within a 15-minute window:
 *  - 5 failures from one source block that source only, so a classmate typing wrong
 *    passwords does not lock the student out;
 *  - 50 failures from everywhere block the address for unknown sources.
 * A device that already signed in to this account (`trusted`, see routes/auth.js) is its
 * own source and is not affected by the failures of the others.
 */
const failKey = email => `fail:${email}`;
const sourceKey = (email, from) => `${failKey(email)}|${from.source}`;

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

async function lockedFor(email, from) {
  const [mine, all] = await Promise.all([
    counters.peek(sourceKey(email, from), LOCK_MS),
    counters.peek(failKey(email), LOCK_MS),
  ]);
  const locked = mine.count >= MAX_FAILURES || (!from.trusted && all.count >= MAX_FAILURES_TOTAL);
  return locked ? Math.max(1000, mine.resetAt - Date.now()) : 0;
}

async function recordFailure(email, from) {
  await Promise.all([counters.hit(sourceKey(email, from), LOCK_MS), counters.hit(failKey(email), LOCK_MS)]);
}

/** Forgets the failures of an address, whatever their source. */
async function clearFailures(email) {
  await Promise.all([counters.reset(failKey(email)), counters.resetPrefix(`${failKey(email)}|`)]);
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
 * Creates an account; null if the address already has one.
 * The password version starts from the clock, not from 1: when an account claimed by
 * someone else is removed and created again by its owner, the sessions of the first
 * one never match the new version.
 */
async function create(email, password, name) {
  const key = email.toLowerCase();
  if (find(key)) return null;
  const hash = await hashPassword(password);
  if (find(key)) return null;
  const now = new Date();
  const account = { name, hash, createdAt: now.toISOString(), passwordChangedAt: now.toISOString(), version: Math.floor(now.getTime() / 1000) };
  accounts.data.users[key] = account;
  accounts.flush();
  return account;
}

/**
 * Stores a new password. The account is read again after the (slow) hashing: another
 * request may have reloaded or changed it meanwhile. Null if it did change.
 */
async function replacePassword(key, next, version) {
  const hash = await hashPassword(next);
  const account = find(key);
  if (!account || (account.version || 1) !== version) return null;
  account.hash = hash;
  account.passwordChangedAt = new Date().toISOString();
  account.version = version + 1;
  accounts.flush();
  return account;
}

/**
 * Signs in, creating the account on first use when sign-up is allowed.
 * `from` = { source, trusted } says where the attempt comes from (see failKey).
 * Returns { status: 'created' | 'ok' | 'verify' | 'wrong' | 'locked', account?, retryAfterMs? }.
 * 'verify': the address must first be confirmed by e-mail (REQUIRE_EMAIL_VERIFICATION); nothing is created.
 * An unknown address without a valid invitation answers 'wrong', exactly like a wrong password.
 */
async function signIn(email, password, name, invite, from = { source: 'unknown' }) {
  const key = email.toLowerCase();
  const wait = await lockedFor(key, from);
  if (wait) return { status: 'locked', retryAfterMs: wait };

  const existing = find(key);
  if (!existing) {
    if (!mayCreate(key, invite)) {
      // Same work and same answer as a wrong password: the response must not tell
      // whether an address has an account (account enumeration).
      await checkPassword(password, await dummyHash());
      await recordFailure(key, from);
      return { status: 'wrong' };
    }
    if (config.requireEmailVerification) return { status: 'verify' };
    const account = await create(key, password, name);
    return account ? { status: 'created', account } : signIn(email, password, name, invite, from); // created concurrently
  }

  if (await checkPassword(password, existing.hash)) {
    // A trusted device leaves the shared counter alone: it is still guarding against the others.
    await counters.reset(sourceKey(key, from));
    return { status: 'ok', account: existing };
  }
  await recordFailure(key, from);
  return { status: 'wrong' };
}

/** Returns { status: 'ok' | 'wrong' | 'stale' | 'missing', account? }. */
async function changePassword(email, current, next) {
  const key = email.toLowerCase();
  const existing = find(key);
  if (!existing) return { status: 'missing' };
  if (!(await checkPassword(current, existing.hash))) return { status: 'wrong' };
  const account = await replacePassword(key, next, existing.version || 1);
  return account ? { status: 'ok', account } : { status: 'stale' };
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
  const account = await replacePassword(key, next, expectedVersion);
  if (!account) return { status: 'stale' };
  await clearFailures(key).catch(() => {});
  return { status: 'ok', account };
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
  clearFailures(key).catch(() => {});
  accounts.flush();
  return true;
}

module.exports = { signupPolicy, signIn, create, clearFailures, changePassword, resetPassword, passwordVersion, list, remove, accounts };
