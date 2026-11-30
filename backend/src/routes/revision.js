'use strict';

const express = require('express');
const revision = require('../services/revision');
const { asyncRoute, HttpError } = require('../lib/http');
const { cleanText } = require('../lib/text');
const { rateLimit } = require('../lib/rateLimit');

/**
 * « Réviser » : daily spaced-repetition sessions on the cards of the student's
 * course notebooks (imported by the administrator).
 */
const router = express.Router();
const ID = /^[a-z0-9-]{6,64}$/;

router.get('/revision', (req, res) => {
  res.json(revision.summary(req.user.email));
});

/** One session fiche, to read in the app (links from « Révisions »). */
router.get('/revision/fiche/:deck/:session', (req, res) => {
  if (!/^[a-z0-9-]{2,64}$/.test(req.params.deck) || !/^[A-Za-z0-9-]{1,16}$/.test(req.params.session)) throw new HttpError(400, 'validation', 'Fiche invalide.');
  const f = revision.fiche(req.user.email, req.params.deck, req.params.session);
  if (!f) throw new HttpError(404, 'not_found', 'Fiche introuvable.');
  res.json({ fiche: f });
});

router.get('/revision/session', (req, res) => {
  const deck = typeof req.query.deck === 'string' ? req.query.deck.slice(0, 64) : undefined;
  const sessionFilter = typeof req.query.session === 'string' && /^[A-Za-z]\d{1,3}$/.test(req.query.session) ? req.query.session : undefined;
  res.json({ cards: revision.session(req.user.email, { deck, size: req.query.n, sessionFilter }) });
});

/** Batch of answers: { items: [{ cardId, correct, at }] } — a session played offline is sent in one go. */
router.post('/revision/answers', rateLimit({ windowMs: 60 * 1000, max: 120, name: 'revision' }), asyncRoute(async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 200) : [];
  const clean = items.filter(it => it && ID.test(String(it.cardId)) && typeof it.correct === 'boolean')
    .map(it => ({ cardId: String(it.cardId), correct: it.correct, at: Number(it.at) || Date.now(), ms: Number(it.ms) || 0 }));
  if (!clean.length) throw new HttpError(400, 'validation', 'Aucune réponse valide.');
  const applied = revision.answer(req.user.email, clean);
  res.json({ applied, summary: revision.summary(req.user.email) });
}));

router.post('/revision/report', rateLimit({ windowMs: 60 * 60 * 1000, max: 30, name: 'revision-report' }), asyncRoute(async (req, res) => {
  const cardId = String(req.body?.cardId || '');
  if (!ID.test(cardId)) throw new HttpError(400, 'validation', 'Carte inconnue.');
  revision.report(req.user.email, cardId, cleanText(req.body?.note, 1000));
  res.json({ ok: true });
}));

router.put('/revision/reminder', asyncRoute(async (req, res) => {
  res.json({ reminder: revision.setReminder(req.user.email, req.body || {}) });
}));

/* ---- « Partager mon carnet » ---- */
const shares = require('../services/shares');
const TOKEN = /^[\w-]{20,32}$/;
const DECK = /^[a-z0-9-]{2,64}$/;

router.get('/revision/shares', asyncRoute(async (req, res) => {
  res.json({ shares: await shares.mine(req.user.email) });
}));

router.post('/revision/share', rateLimit({ windowMs: 60 * 60 * 1000, max: 10, name: 'share' }), asyncRoute(async (req, res) => {
  const deck = String(req.body?.deck || '');
  if (!DECK.test(deck)) throw new HttpError(400, 'validation', 'Carnet invalide.');
  const snap = revision.deckSnapshot(req.user.email, deck);
  if (!snap) throw new HttpError(404, 'not_found', 'Carnet introuvable.');
  const row = await shares.create(req.user.email, req.user.name.split(' ')[0], deck, snap.title, { cards: snap.cards, fiches: snap.fiches });
  if (!row) throw new HttpError(400, 'too_many', `${shares.MAX_ACTIVE} liens actifs au plus : retire-en un d’abord.`);
  res.status(201).json({ share: { token: row.token, deck, title: snap.title, created: row.created, expires: row.expires, uses: 0 } });
}));

router.delete('/revision/share/:token', asyncRoute(async (req, res) => {
  if (!TOKEN.test(req.params.token)) throw new HttpError(400, 'validation', 'Lien invalide.');
  await shares.revoke(req.user.email, req.params.token);
  res.status(204).end();
}));

/** What the link contains, before importing it. */
router.get('/revision/shared/:token', asyncRoute(async (req, res) => {
  if (!TOKEN.test(req.params.token)) throw new HttpError(400, 'validation', 'Lien invalide.');
  const s = await shares.find(req.params.token);
  if (!s) throw new HttpError(404, 'not_found', 'Ce lien n’existe pas ou a expiré.');
  res.json({ shared: {
    title: s.title, deck: s.deck, from: s.name, expires: s.expires,
    cards: s.payload.cards.length, fiches: s.payload.fiches ? Object.keys(s.payload.fiches).length : 0,
    mine: s.email === req.user.email.toLowerCase(), alreadyHave: revision.hasDeck(req.user.email, s.deck),
  } });
}));

router.post('/revision/shared/:token/import', rateLimit({ windowMs: 60 * 60 * 1000, max: 10, name: 'share-import' }), asyncRoute(async (req, res) => {
  if (!TOKEN.test(req.params.token)) throw new HttpError(400, 'validation', 'Lien invalide.');
  const s = await shares.find(req.params.token);
  if (!s) throw new HttpError(404, 'not_found', 'Ce lien n’existe pas ou a expiré.');
  if (revision.hasDeck(req.user.email, s.deck)) throw new HttpError(409, 'exists', 'Tu as déjà ce carnet dans Réviser.');
  revision.importDeck(req.user.email, s.deck, s.title, s.payload.cards, s.payload.fiches || undefined);
  await shares.used(s.token);
  res.status(201).json({ deck: s.deck, title: s.title, cards: s.payload.cards.length });
}));

module.exports = router;
