'use strict';

const crypto = require('crypto');
const path = require('path');
const { promisify } = require('util');
const config = require('../config');
const { JsonStore } = require('./store');
const { isWorker } = require('../lib/runtime');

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

/** Failed sign-ins per address, in memory: 5 failures lock the address for 15 min. */
const failures = new Map();

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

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

function lockedFor(email) {
  const f = failures.get(email);
  if (!f || !f.lockedUntil) return 0;
  const left = f.lockedUntil - Date.now();
  if (left <= 0) { failures.delete(email); return 0; }
  return left;
}

function recordFailure(email) {
  const f = failures.get(email) || { count: 0, lockedUntil: 0 };
  f.count++;
  if (f.count >= MAX_FAILURES) { f.lockedUntil = Date.now() + LOCK_MS; f.count = 0; }
  failures.set(email, f);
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
 * Returns { status: 'created' | 'ok' | 'wrong' | 'locked' | 'invite_required' | 'signup_closed', account?, retryAfterMs? }.
 */
async function signIn(email, password, name, invite) {
  const key = email.toLowerCase();
  const wait = lockedFor(key);
  if (wait) return { status: 'locked', retryAfterMs: wait };

  const existing = find(key);
  if (!existing) {
    if (!mayCreate(key, invite)) {
      recordFailure(key);
      return { status: signupPolicy() === 'invite' ? 'invite_required' : 'signup_closed' };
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
    failures.delete(key);
    return { status: 'ok', account: existing };
  }
  recordFailure(key);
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
  failures.delete(key);
  accounts.flush();
  return true;
}

module.exports = { signupPolicy, signIn, changePassword, passwordVersion, list, remove, accounts };
