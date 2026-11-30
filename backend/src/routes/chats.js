'use strict';

/**
 * Conversations with the assistants (per student, on the server).
 * GET    /chats?bot=boece       list (newest first)
 * GET    /chats/:id             one conversation with its messages
 * PUT    /chats/:id             create or replace { bot, title, course, messages }
 * PATCH  /chats/:id             rename { title }
 * DELETE /chats/:id
 */
const express = require('express');
const { asyncRoute, HttpError } = require('../lib/http');
const { rateLimit } = require('../lib/rateLimit');
const { cleanText } = require('../lib/text');
const { BOTS_BY_ID } = require('../data/bots');
const chats = require('../services/chats');

const ID = /^[\w-]{8,64}$/;
const COURSE = /^[a-z0-9-]{2,64}(\/[A-Za-z0-9-]{1,16})?$/;
const router = express.Router();

function checkId(id) {
  if (!ID.test(id)) throw new HttpError(400, 'validation', 'Identifiant de conversation invalide.');
  return id;
}

function cleanMessages(raw) {
  if (!Array.isArray(raw)) throw new HttpError(400, 'validation', 'Messages invalides.');
  return raw.slice(-chats.MAX_MESSAGES)
    .filter(m => !m?.error)
    .map(m => ({ role: m?.role === 'assistant' ? 'assistant' : 'user', content: cleanText(m?.content, 8000) }))
    .filter(m => m.content);
}

router.get('/chats', asyncRoute(async (req, res) => {
  const bot = String(req.query.bot || '');
  if (!BOTS_BY_ID[bot]) throw new HttpError(400, 'unknown_bot', 'Assistant inconnu.');
  res.json({ chats: await chats.list(req.user.email, bot) });
}));

router.get('/chats/:id', asyncRoute(async (req, res) => {
  const c = await chats.get(req.user.email, checkId(req.params.id));
  if (!c) throw new HttpError(404, 'not_found', 'Conversation introuvable.');
  res.json({ chat: c });
}));

router.put('/chats/:id', rateLimit({ windowMs: 60 * 1000, max: 40, name: 'chats' }), asyncRoute(async (req, res) => {
  const id = checkId(req.params.id);
  const b = req.body || {};
  if (!BOTS_BY_ID[b.bot]) throw new HttpError(400, 'unknown_bot', 'Assistant inconnu.');
  const course = b.course ? String(b.course) : null;
  if (course && !COURSE.test(course)) throw new HttpError(400, 'validation', 'Cours invalide.');
  const messages = cleanMessages(b.messages);
  const title = cleanText(b.title, 80) || cleanText(messages.find(m => m.role === 'user')?.content, 60) || 'Conversation';
  const saved = await chats.save(req.user.email, { id, bot: b.bot, title, course, messages });
  res.json({ chat: { id, bot: b.bot, title, course, updated: saved.updated, count: saved.messages.length } });
}));

router.patch('/chats/:id', asyncRoute(async (req, res) => {
  const title = cleanText(req.body?.title, 80);
  if (!title) throw new HttpError(400, 'validation', 'Donne un titre.', { title: 'Titre requis.' });
  if (!(await chats.rename(req.user.email, checkId(req.params.id), title))) throw new HttpError(404, 'not_found', 'Conversation introuvable.');
  res.json({ ok: true, title });
}));

router.delete('/chats/:id', asyncRoute(async (req, res) => {
  await chats.remove(req.user.email, checkId(req.params.id));
  res.status(204).end();
}));

module.exports = router;
