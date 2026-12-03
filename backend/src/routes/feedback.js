'use strict';

/**
 * POST /api/feedback        rating (1–5 + optional comment) or a message to the team.
 * GET  /api/feedback/status whether to ask for a rating (at most once a month).
 * POST /api/feedback/:id/photos               one JPEG for the student's own message (3 max, within 15 min).
 * GET  /api/admin/feedback/:id/photos/:n      a photo, for the admin dashboard (ADMIN_EMAILS only).
 * POST /api/client-errors   browser errors, written to the Worker log only (mounted before auth).
 */
const express = require('express');
const { rateLimit } = require('../lib/rateLimit');
const { asyncRoute, HttpError } = require('../lib/http');
const { cleanText } = require('../lib/text');
const feedback = require('../services/feedback');
const config = require('../config');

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
  const { id } = await feedback.add({ email: req.user.email, kind, rating, message, meta: meta(body.meta) });
  res.status(201).json({ ok: true, id });
}));

const isAdmin = req => config.adminEmails.includes(req.user.email.toLowerCase());
const idParam = raw => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'validation', 'Message invalide.');
  return id;
};

// The student's own messages and the team's answers.
router.get('/feedback/mine', asyncRoute(async (req, res) => {
  const items = await feedback.mine(req.user.email);
  res.json({ items, unread: items.filter(i => i.unread).length });
}));

router.post('/feedback/:id/seen', asyncRoute(async (req, res) => {
  const ok = await feedback.markSeen(idParam(req.params.id), req.user.email);
  if (!ok) throw new HttpError(404, 'not_found', 'Message introuvable.');
  res.json({ ok: true });
}));

// The team answers a message (ADMIN_EMAILS only); the student is told by the next cron run.
router.post('/admin/feedback/:id/reply', rateLimit({ windowMs: 60 * 60 * 1000, max: 60, name: 'feedback-reply' }), asyncRoute(async (req, res) => {
  if (!isAdmin(req)) throw new HttpError(403, 'forbidden', 'Réservé à l’administrateur du Hub.');
  const id = idParam(req.params.id);
  const text = cleanText(req.body?.message, feedback.REPLY_MAX);
  if (text.length < 2) throw new HttpError(400, 'validation', 'Écris une réponse.', { message: 'Écris une réponse.' });
  if (!(await feedback.reply(id, text))) throw new HttpError(404, 'not_found', 'Message introuvable.');
  res.json({ ok: true });
}));

// Photos for « Écrire à l'équipe »: one JPEG per request (resized by the app), sent right after the message.
const JPEG = b => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const PHOTO_ERRORS = {
  not_found: [404, 'Message introuvable.'],
  too_late: [409, 'Ce message est trop ancien pour y ajouter des photos.'],
  too_many: [409, `${feedback.MAX_PHOTOS} photos au maximum par message.`],
  unavailable: [503, 'Les photos ne sont pas disponibles pour le moment.'],
};

router.post('/feedback/:id/photos',
  rateLimit({ windowMs: 60 * 60 * 1000, max: 30, name: 'feedback-photos' }),
  express.raw({ type: 'image/jpeg', limit: '1500kb' }),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'validation', 'Message invalide.');
    const bytes = req.body;
    if (!Buffer.isBuffer(bytes) || !JPEG(bytes)) throw new HttpError(415, 'validation', 'Envoie une image JPEG.');
    try {
      res.status(201).json({ photos: await feedback.addPhoto(id, req.user.email, bytes) });
    } catch (err) {
      const e = PHOTO_ERRORS[err.code];
      if (!e) throw err;
      throw new HttpError(e[0], err.code, e[1]);
    }
  }));

router.get('/admin/feedback/:id/photos/:n', asyncRoute(async (req, res) => {
  if (!config.adminEmails.includes(req.user.email.toLowerCase())) throw new HttpError(403, 'forbidden', 'Réservé à l’administrateur du Hub.');
  const id = Number(req.params.id);
  const n = Number(req.params.n);
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isInteger(n) || n < 0 || n >= feedback.MAX_PHOTOS) throw new HttpError(400, 'validation', 'Photo invalide.');
  const bytes = await feedback.photo(id, n);
  if (!bytes) throw new HttpError(404, 'not_found', 'Photo introuvable.');
  const body = Buffer.from(bytes);
  res.set({
    'Content-Type': 'image/jpeg',
    'Content-Length': String(body.length),
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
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
