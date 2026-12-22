'use strict';

const express = require('express');
const { store } = require('../services/store');
const { asyncRoute, HttpError } = require('../lib/http');
const { Validator, isDate } = require('../lib/validate');
const { cleanText } = require('../lib/text');
const { rateLimit } = require('../lib/rateLimit');

/**
 * Personal to-do list, kept on the server so the phone and the computer show
 * the same tasks. One small operation per request (create / update / delete),
 * so two devices never overwrite each other's whole list: the last change to a
 * given task wins, nothing else is touched.
 */
const router = express.Router();

const MAX_TODOS = 100;
const TITLE_MAX = 140;
const ID = /^[\w-]{8,64}$/;

const list = email => store.get(email)?.todos || [];

function clean(raw, existing = {}) {
  const item = { ...existing };
  if (raw.title !== undefined) item.title = cleanText(raw.title, TITLE_MAX);
  if (raw.due !== undefined) item.due = raw.due || null;
  if (raw.done !== undefined) item.done = raw.done === true;
  return item;
}

function validate(item, field = '') {
  new Validator()
    .check(typeof item.title === 'string' && item.title.length > 0, `${field}title`, 'Écrivez un titre (140 caractères au plus).')
    .check(item.due == null || isDate(item.due), `${field}due`, 'Date d’échéance invalide.')
    .done();
}

const ordered = todos => [...todos].sort((a, b) => (a.done - b.done) || (b.createdAt || '').localeCompare(a.createdAt || ''));

router.get('/me/todos', (req, res) => {
  res.json({ todos: ordered(list(req.user.email)) });
});

/**
 * Creates one task ({ id, title, due }) or imports several ({ items: [...] },
 * used once to bring over the tasks a browser kept locally). An id the server
 * already knows is ignored, so a retried request never duplicates a task.
 */
router.post('/me/todos', rateLimit({ windowMs: 60 * 1000, max: 60, name: 'todos' }), asyncRoute(async (req, res) => {
  const incoming = Array.isArray(req.body?.items) ? req.body.items.slice(0, MAX_TODOS) : [req.body || {}];
  const now = new Date().toISOString();
  const items = incoming.map((raw, i) => {
    const id = String(raw.id || '');
    if (!ID.test(id)) throw new HttpError(400, 'validation', 'Identifiant de tâche invalide.');
    const item = clean(raw, { id, done: false, due: null });
    validate(item, incoming.length > 1 ? `items.${i}.` : '');
    return { ...item, createdAt: typeof raw.createdAt === 'string' && isDate(raw.createdAt.slice(0, 10)) ? raw.createdAt : now, updatedAt: now };
  });
  const todos = store.update(req.user.email, u => {
    let next = [...(u.todos || [])];
    const known = new Set(next.map(x => x.id));
    for (const item of items) if (!known.has(item.id)) next.push(item);
    if (next.length > MAX_TODOS) {
      // Beyond the cap, only the oldest finished tasks go: an open one is never dropped silently.
      if (next.filter(x => !x.done).length > MAX_TODOS) throw new HttpError(400, 'too_many', `${MAX_TODOS} tâches en cours au plus : termine ou supprime les plus anciennes.`);
      next = ordered(next).slice(0, MAX_TODOS);
    }
    u.todos = next;
    return u.todos;
  });
  res.status(201).json({ todos: ordered(todos) });
}));

router.patch('/me/todos/:id', asyncRoute(async (req, res) => {
  const existing = list(req.user.email).find(x => x.id === req.params.id);
  if (!existing) throw new HttpError(404, 'not_found', 'Cette tâche n’existe plus.');
  const item = clean(req.body || {}, existing);
  validate(item);
  item.updatedAt = new Date().toISOString();
  store.update(req.user.email, u => { u.todos = u.todos.map(x => (x.id === item.id ? item : x)); });
  res.json({ todo: item });
}));

router.delete('/me/todos/:id', (req, res) => {
  store.update(req.user.email, u => { u.todos = (u.todos || []).filter(x => x.id !== req.params.id); });
  res.status(204).end();
});

module.exports = router;
