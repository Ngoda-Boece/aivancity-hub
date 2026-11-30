'use strict';

const express = require('express');
const jwt = require('jsonwebtoken');
const config = require('../config');
const microsoft = require('../services/microsoft');
const { createSession, destroySession } = require('../services/sessions');
const { HttpError, asyncRoute } = require('../lib/http');
const accounts = require('../services/accounts');
const { notifyAdmin } = require('../services/mail');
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
  });
});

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
  if (result.status === 'invite_required') {
    throw new HttpError(403, 'invite_required', 'Bêta fermée : saisissez votre code d’invitation pour créer le compte.', { invite: invite ? 'Code d’invitation invalide.' : 'Code d’invitation requis pour un nouveau compte.' });
  }
  if (result.status === 'signup_closed') throw new HttpError(403, 'signup_closed', 'Les inscriptions sont fermées pour le moment.');
  if (result.status === 'wrong') throw new HttpError(401, 'bad_credentials', 'E-mail ou mot de passe incorrect.', { password: 'E-mail ou mot de passe incorrect.' });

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

  notifyAdmin({
    subject: `Mot de passe modifié : ${req.user.email}`,
    lines: [`Adresse : ${req.user.email}`, `Modifié le : ${result.account.passwordChangedAt}`, `IP : ${clientIp(req)}`],
  }).catch(err => console.error('[accounts] Notification failed:', err.message));
  // Every session signed with the old password version is now refused; this one gets a fresh cookie.
  createSession(res, localUser(req.user.email, result.account));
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
