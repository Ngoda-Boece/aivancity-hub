'use strict';

/**
 * POST /api/feedback        rating (1–5 + optional comment) or a message to the team.
 * GET  /api/feedback/status whether to ask for a rating (at most once a month).
 * POST /api/client-errors   browser errors, written to the Worker log only (mounted before auth).
 */
const express = require('express');
const { rateLimit } = require('../lib/rateLimit');
const { asyncRoute, HttpError } = require('../lib/http');
const { cleanText } = require('../lib/text');
const feedback = require('../services/feedback');

const KINDS = new Set(['rating', 'idea', 'bug', 'other']);
const MONTH = 30 * 24 * 3600 * 1000;

function meta(raw) {
  const m = raw && typeof raw === 'object' ? raw : {};
  return { version: cleanText(m.version, 40), device: cleanText(m.device, 160), page: cleanText(m.page, 60), lang: cleanText(m.lang, 5) };
}

const router = express.Router();

router.get('/feedback/status', asyncRoute(async (req, res) => {
  const last = await feedback.lastRatingAt(req.user.email);
  res.json({ lastRatingAt: last, askRating: !last || Date.now() - last > MONTH });
}));

router.post('/feedback', rateLimit({ windowMs: 60 * 60 * 1000, max: 8, name: 'feedback' }), asyncRoute(async (req, res) => {
  const body = req.body || {};
  const kind = String(body.kind || '');
  if (!KINDS.has(kind)) throw new HttpError(400, 'validation', 'Type de message inconnu.');
  const message = cleanText(body.message, 2000);
  const rating = kind === 'rating' ? Math.trunc(Number(body.rating)) : null;
  if (kind === 'rating' && !(rating >= 1 && rating <= 5)) throw new HttpError(400, 'validation', 'Choisis une note de 1 à 5.', { rating: 'Note de 1 à 5.' });
  if (kind !== 'rating' && message.length < 5) throw new HttpError(400, 'validation', 'Écris quelques mots (5 caractères au moins).', { message: '5 caractères au moins.' });
  await feedback.add({ email: req.user.email, kind, rating, message, meta: meta(body.meta) });
  res.status(201).json({ ok: true });
}));

const errors = express.Router();
errors.post('/client-errors', rateLimit({ windowMs: 10 * 60 * 1000, max: 30, name: 'client-errors' }), (req, res) => {
  const b = req.body || {};
  // No student data in the log: message, place in the code, page and version only.
  console.error('[client]', JSON.stringify({
    message: cleanText(b.message, 300), source: cleanText(b.source, 200), stack: cleanText(b.stack, 800),
    page: cleanText(b.page, 60), version: cleanText(b.version, 40),
  }));
  res.status(204).end();
});

module.exports = router;
module.exports.errors = errors;
