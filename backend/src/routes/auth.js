'use strict';

const express = require('express');
const jwt = require('jsonwebtoken');
const config = require('../config');
const microsoft = require('../services/microsoft');
const { createSession, destroySession } = require('../services/sessions');
const { HttpError, asyncRoute } = require('../lib/http');
const accounts = require('../services/accounts');
const { notifyAdmin, sendPasswordReset, sendPasswordChanged } = require('../services/mail');
const resets = require('../services/resets');
const counters = require('../services/counters');
const { background } = require('../lib/background');
const { requireAuth } = require('../middleware/auth');
const { Validator, isSchoolEmail } = require('../lib/validate');
const { nameFromEmail, cleanText } = require('../lib/text');
const { rateLimit, clientIp } = require('../lib/rateLimit');

const router = express.Router();
const OAUTH_COOKIE = 'ah_oauth';

function domainAllowed(email) {
  const domain = email.split('@')[1]?.toLowerCase();
  return !config.allowedEmailDomains.length || config.allowedEmailDomains.includes(domain);
}

/** Public: who is signed in (null when nobody) — avoids a 401 on every cold load. */
router.get('/auth/session', (req, res) => {
  res.json({ user: req.user || null });
});

router.get('/auth/config', (_req, res) => {
  res.json({
    microsoft: config.microsoft.enabled,
    localLogin: config.allowLocalLogin,
    signup: accounts.signupPolicy(),
    domains: config.allowedEmailDomains,
    // « Mot de passe oublié ? » is only offered when the Hub can actually send the e-mail.
    passwordReset: config.allowLocalLogin && mailReady(),
  });
});

const mailReady = () => config.smtp.enabled || process.env.NODE_ENV === 'test';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const parisTime = d => new Date(d).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'long', timeStyle: 'short' });
const RESET_MINUTES = Math.round(resets.TTL_MS / 60000);
const FORGOT_MIN_MS = 1500; // every answer takes at least this long, account or not
const RESET_PER_ADDRESS = 3; // e-mails per address per hour (no inbox flooding)

/** Absolute link base: PUBLIC_URL, never the Host header (it could be forged). Dev only: the request's origin. */
function linkBase(req) {
  if (config.publicUrl) return config.publicUrl.replace(/\/+$/, '');
  return config.isProd ? null : `${req.protocol}://${req.get('host')}`;
}

/** Tells the student (and the admin) that the password changed; failures are only logged. */
async function passwordChangedNotices(req, email, account, how) {
  const results = await Promise.allSettled([
    sendPasswordChanged({ to: email, when: parisTime(account.passwordChangedAt), how }),
    notifyAdmin({
      subject: `Mot de passe modifié : ${email}`,
      lines: [`Adresse : ${email}`, `Modifié le : ${account.passwordChangedAt}`, `Par : ${how}`, `IP : ${clientIp(req)}`],
    }),
  ]);
  for (const r of results) if (r.status === 'rejected') console.error('[accounts] Notification failed:', r.reason?.message);
}

const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const passwordOk = p => typeof p === 'string' && p.length >= PASSWORD_MIN && p.length <= PASSWORD_MAX;
const passwordRule = `Entre ${PASSWORD_MIN} et ${PASSWORD_MAX} caractères.`;

function localUser(email, account) {
  return { email, name: account.name || nameFromEmail(email), provider: 'local', passwordVersion: account.version };
}

/**
 * Sign-in with a school address (prenom.nom@domaine) and a password. The first
 * password used for an address creates the account; afterwards it is required.
 * The administrator is notified of every new account (address only).
 */
router.post('/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 20, name: 'login' }), asyncRoute(async (req, res) => {
  if (!config.allowLocalLogin) throw new HttpError(403, 'local_login_disabled', 'Utilisez la connexion Microsoft.');

  const email = cleanText(req.body?.email, 254).toLowerCase();
  const name = cleanText(req.body?.name, 80);
  const password = req.body?.password;
  const domains = config.allowedEmailDomains;
  new Validator()
    .check(isSchoolEmail(email, domains), 'email', `Utilisez votre adresse prenom.nom@${domains[0]}.`)
    .check(passwordOk(password), 'password', passwordRule)
    .done();

  const invite = typeof req.body?.invite === 'string' ? req.body.invite.slice(0, 100) : '';
  const result = await accounts.signIn(email, password, name || nameFromEmail(email), invite);
  if (result.status === 'locked') {
    res.setHeader('Retry-After', Math.ceil(result.retryAfterMs / 1000));
    throw new HttpError(429, 'account_locked', 'Trop d’essais : compte bloqué 15 minutes.');
  }
  // One answer for « unknown address », « wrong password » and « bad invitation »: nobody can
  // learn from this route whether an address has an account (account enumeration).
  if (result.status === 'wrong') {
    const msg = invite
      ? 'E-mail, mot de passe ou code d’invitation incorrect.'
      : 'E-mail ou mot de passe incorrect. Nouveau sur le Hub ? Ajoute ton code d’invitation.';
    throw new HttpError(401, 'bad_credentials', msg, { password: msg });
  }

  if (result.status === 'created') {
    notifyAdmin({
      subject: `Nouveau compte : ${email}`,
      lines: [`Adresse : ${email}`, `Nom : ${result.account.name}`, `Créé le : ${result.account.createdAt}`, `IP : ${clientIp(req)}`],
    }).catch(err => console.error('[accounts] Notification failed:', err.message));
  }
  const user = localUser(email, result.account);
  createSession(res, user);
  res.json({ user: { email: user.email, name: user.name, provider: user.provider }, created: result.status === 'created' });
}));

router.post('/auth/password', requireAuth, rateLimit({ windowMs: 15 * 60 * 1000, max: 10, name: 'password' }), asyncRoute(async (req, res) => {
  if (req.user.provider !== 'local') throw new HttpError(400, 'not_local', 'Votre mot de passe est géré par Microsoft.');
  const { current, next } = req.body || {};
  new Validator()
    .check(typeof current === 'string' && current.length > 0, 'current', 'Saisissez votre mot de passe actuel.')
    .check(passwordOk(next), 'next', passwordRule)
    .check(!passwordOk(next) || next !== current, 'next', 'Choisissez un mot de passe différent de l’actuel.')
    .done();

  const result = await accounts.changePassword(req.user.email, current, next);
  if (result.status === 'wrong') throw new HttpError(401, 'bad_credentials', 'Mot de passe actuel incorrect.', { current: 'Mot de passe actuel incorrect.' });
  if (result.status !== 'ok') throw new HttpError(404, 'no_account', 'Compte introuvable, reconnectez-vous.');

  await resets.clear(req.user.email).catch(() => {});
  await passwordChangedNotices(req, req.user.email, result.account, 'depuis Paramètres');
  // Every session signed with the old password version is now refused; this one gets a fresh cookie.
  createSession(res, localUser(req.user.email, result.account));
  res.json({ ok: true });
}));

/**
 * « Mot de passe oublié » (OWASP Forgot Password Cheat Sheet):
 *  - the same answer, after at least FORGOT_MIN_MS, whether the address has an account or not
 *    (the e-mail itself leaves after the answer);
 *  - limited per IP (5 / 15 min) and per address (3 e-mails / hour, silently);
 *  - the e-mail carries a single-use link valid 30 minutes; the token sits in the URL
 *    fragment (#/password?t=…), so it never reaches server logs or a Referer header.
 */
router.post('/auth/forgot', rateLimit({ windowMs: 15 * 60 * 1000, max: 5, name: 'forgot' }), asyncRoute(async (req, res) => {
  if (!config.allowLocalLogin) throw new HttpError(403, 'local_login_disabled', 'Utilisez la connexion Microsoft.');
  const started = Date.now();
  const email = cleanText(req.body?.email, 254).toLowerCase();
  const domains = config.allowedEmailDomains;
  new Validator().check(isSchoolEmail(email, domains), 'email', `Utilisez votre adresse prenom.nom@${domains[0]}.`).done();
  if (!mailReady()) throw new HttpError(503, 'mail_unavailable', 'L’envoi d’e-mails n’est pas encore configuré : écris à l’administrateur du Hub.');

  try {
    const account = accounts.accounts.get(email);
    const base = linkBase(req);
    if (account && base) {
      const { count } = await counters.hit(`forgot:${email}`, 60 * 60 * 1000);
      if (count <= RESET_PER_ADDRESS) {
        const token = await resets.create(email, account.version || 1);
        // Sent after the answer: its duration must not reveal that the account exists.
        background(async () => {
          await sendPasswordReset({ to: email, link: `${base}/#/password?t=${token}`, minutes: RESET_MINUTES });
          console.info(`[accounts] Lien de réinitialisation envoyé à ${email}`);
        }, 'accounts');
      }
    }
  } catch (err) {
    console.error('[accounts] Reset e-mail failed:', err.message);
  }
  await sleep(Math.max(0, FORGOT_MIN_MS - (Date.now() - started)));
  res.json({ ok: true });
}));

/** New password from an e-mailed link. Every session is signed out; the student signs in again. */
router.post('/auth/reset', rateLimit({ windowMs: 15 * 60 * 1000, max: 10, name: 'reset' }), asyncRoute(async (req, res) => {
  if (!config.allowLocalLogin) throw new HttpError(403, 'local_login_disabled', 'Utilisez la connexion Microsoft.');
  const password = req.body?.password;
  new Validator().check(passwordOk(password), 'password', passwordRule).done();
  const invalid = () => new HttpError(400, 'reset_invalid', 'Ce lien a expiré ou a déjà servi. Demande un nouveau lien.');

  const pending = await resets.find(req.body?.token);
  if (!pending) throw invalid();
  const result = await accounts.resetPassword(pending.email, password, pending.version);
  await resets.clear(pending.email); // single use, whatever happened
  if (result.status !== 'ok') throw invalid();

  await passwordChangedNotices(req, pending.email, result.account, 'lien « Mot de passe oublié »');
  res.json({ ok: true });
}));

router.get('/auth/microsoft', (_req, res) => {
  if (!config.microsoft.enabled) throw new HttpError(404, 'ms_disabled', 'Connexion Microsoft non configurée.');
  const { url, state, verifier } = microsoft.createAuthRequest();
  res.cookie(OAUTH_COOKIE, jwt.sign({ state, verifier }, config.jwtSecret, { expiresIn: 600 }), {
    httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: 600000, path: '/api/auth',
  });
  res.redirect(url);
});

router.get('/auth/microsoft/callback', asyncRoute(async (req, res) => {
  const fail = reason => res.redirect(`/#/login?error=${encodeURIComponent(reason)}`);
  res.clearCookie(OAUTH_COOKIE, { path: '/api/auth' });

  if (req.query.error) return fail(String(req.query.error_description || req.query.error).slice(0, 200));

  let pending;
  try {
    pending = jwt.verify(req.cookies[OAUTH_COOKIE] || '', config.jwtSecret);
  } catch {
    return fail('Session de connexion expirée, réessayez.');
  }
  if (!req.query.code || req.query.state !== pending.state) return fail('Réponse Microsoft invalide.');

  const state = { ms: await microsoft.exchangeCode(String(req.query.code), pending.verifier) };
  const profile = await microsoft.getProfile(state);
  if (!profile.email || !domainAllowed(profile.email)) return fail('Ce compte Microsoft n’appartient pas à l’école.');

  createSession(res, { email: profile.email, name: profile.name || nameFromEmail(profile.email), provider: 'microsoft' }, state);
  res.redirect('/#/');
}));

router.post('/auth/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

module.exports = router;
