'use strict';

/**
 * POST   /usage            events from the app (pseudonymous, no content)
 * GET    /me/usage         is the measurement on for me?
 * PUT    /me/usage         { enabled } : turn it on or off
 * DELETE /me/usage         delete my usage data
 * GET    /admin/usage      the dashboard (ADMIN_EMAILS only)
 */
const express = require('express');
const config = require('../config');
const { store } = require('../services/store');
const { asyncRoute, HttpError } = require('../lib/http');
const { rateLimit } = require('../lib/rateLimit');
const usage = require('../services/usage');
const { build } = require('../services/usageReport');
const feedback = require('../services/feedback');

const router = express.Router();
const isAdmin = req => config.adminEmails.includes(req.user.email.toLowerCase());
const enabled = email => store.get(email)?.prefs?.analytics !== false;

router.post('/usage', rateLimit({ windowMs: 60 * 1000, max: 60, name: 'usage' }), asyncRoute(async (req, res) => {
  if (!enabled(req.user.email)) return res.status(204).end();
  const events = Array.isArray(req.body?.events) ? req.body.events : [];
  await usage.record(req.user.email, events, req.body?.device || {});
  res.status(204).end();
}));

router.get('/me/usage', (req, res) => res.json({ enabled: enabled(req.user.email) }));

router.put('/me/usage', (req, res) => {
  const on = req.body?.enabled !== false;
  store.update(req.user.email, u => { u.prefs ||= {}; u.prefs.analytics = on; });
  res.json({ enabled: on });
});

router.delete('/me/usage', asyncRoute(async (req, res) => {
  res.json({ deleted: await usage.forget(req.user.email) });
}));

router.get('/admin/usage', asyncRoute(async (req, res) => {
  if (!isAdmin(req)) throw new HttpError(403, 'forbidden', 'Réservé à l’administrateur du Hub.');
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const now = Date.now();
  const rows = await usage.rowsSince(now - usage.KEEP_DAYS * 86400000);
  const fb = await feedback.summary(now - days * 86400000).catch(() => null);
  res.json(build(rows, { days, now, adminUid: usage.uidOf(req.user.email), feedback: fb, dayOf: ts => usage.parisParts(ts).day }));
}));

module.exports = router;
