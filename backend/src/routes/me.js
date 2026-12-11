'use strict';

const express = require('express');
const config = require('../config');
const { store } = require('../services/store');
const { aiAvailable } = require('../services/mistral');
const { academicsFor } = require('../services/academics');
const push = require('../services/notifications');
const { fetchIcs } = require('../services/schedule');
const { asyncRoute } = require('../lib/http');
const { cleanText } = require('../lib/text');
const { Validator } = require('../lib/validate');
const accounts = require('../services/accounts');

const router = express.Router();

function capabilities(req) {
  return {
    ai: aiAvailable(),
    outlook: req.user.provider === 'microsoft' && Boolean(req.session?.state?.ms),
    emailDelivery: req.user.provider === 'microsoft' || config.smtp.enabled,
    aipoints: Boolean(config.aipointsCsvUrl),
    schoolCalendar: Boolean(config.scheduleIcsUrl),
    scraping: config.enableScraping && config.adminEmails.includes(req.user.email.toLowerCase()),
    admin: config.adminEmails.includes(req.user.email.toLowerCase()),
    push: push.publicState(req.user.email).enabled,
    imported: Boolean(academicsFor(req.user.email)),
  };
}

router.get('/me', (req, res) => {
  const prefs = store.user(req.user.email).prefs;
  res.json({
    user: req.user,
    capabilities: capabilities(req),
    prefs: { icsUrl: prefs.icsUrl || '' },
  });
});

const NAME_MIN = 2;
const NAME_MAX = 60;

/**
 * Changes the name shown in the Hub (greeting, avatar, assistants). Stored in
 * the student's preferences; local accounts also get it on the account.
 */
router.put('/me/profile', asyncRoute(async (req, res) => {
  const name = cleanText(req.body?.name, NAME_MAX).replace(/\s+/g, ' ').trim();
  new Validator()
    .check(name.length >= NAME_MIN && /\p{L}/u.test(name), 'name', `Entre ${NAME_MIN} et ${NAME_MAX} caractères, avec au moins une lettre.`)
    .done();
  store.update(req.user.email, u => { u.prefs.displayName = name; });
  if (req.user.provider === 'local') {
    const account = accounts.accounts.get(req.user.email);
    if (account) accounts.accounts.set(req.user.email, { ...account, name });
  }
  res.json({ user: { ...req.user, name } });
}));

/** Saves the personal calendar link after checking it really is an iCal feed. */
router.put('/me/prefs', asyncRoute(async (req, res) => {
  const icsUrl = cleanText(req.body?.icsUrl, 2000);
  if (icsUrl) await fetchIcs(icsUrl);
  store.update(req.user.email, u => { u.prefs.icsUrl = icsUrl; });
  res.json({ prefs: { icsUrl } });
}));

const POINTS_MAX = 10000;

/** The student's AI Points total as read on Atlas (the school's own count), with the day it was noted. */
router.put('/me/aipoints', asyncRoute(async (req, res) => {
  const total = Number(req.body?.total);
  new Validator()
    .check(Number.isInteger(total) && total >= 0 && total <= POINTS_MAX, 'total', `Un nombre entier entre 0 et ${POINTS_MAX}.`)
    .done();
  const aiPoints = { total, at: new Date().toISOString() };
  store.update(req.user.email, u => { u.aiPoints = aiPoints; });
  res.json({ mine: aiPoints });
}));

module.exports = router;
