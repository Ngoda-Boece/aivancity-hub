'use strict';

/**
 * GET /docs?deck=mlops     the student's course documents (index only)
 * GET /docs/:id/file       the PDF itself, for the in-app reader (owner only)
 */
const express = require('express');
const { asyncRoute, HttpError } = require('../lib/http');
const docs = require('../services/docs');

const router = express.Router();
const ID = /^[a-f0-9]{8,40}$/;
const DECK = /^[a-z0-9-]{2,64}$/;

router.get('/docs', asyncRoute(async (req, res) => {
  const deck = req.query.deck ? String(req.query.deck) : null;
  if (deck && !DECK.test(deck)) throw new HttpError(400, 'validation', 'Carnet invalide.');
  res.json({ docs: await docs.list(req.user.email, deck) });
}));

router.get('/docs/:id/file', asyncRoute(async (req, res) => {
  if (!ID.test(req.params.id)) throw new HttpError(400, 'validation', 'Document invalide.');
  const row = await docs.find(req.user.email, req.params.id);
  if (!row) throw new HttpError(404, 'not_found', 'Document introuvable.');
  const bytes = await docs.file(row);
  if (!bytes) throw new HttpError(404, 'not_found', 'Fichier manquant : relance la synchro depuis ton PC.');
  const body = Buffer.from(bytes);
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Length': String(body.length),
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.title)}.pdf`,
    // Private: per student; the reader keeps it for offline reading (cleared at sign-out, see routes/auth.js).
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}));

module.exports = router;
