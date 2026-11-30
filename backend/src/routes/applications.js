'use strict';

const express = require('express');
const crypto = require('crypto');
const { store } = require('../services/store');
const { asyncRoute, HttpError } = require('../lib/http');
const { Validator, isDate } = require('../lib/validate');
const { cleanText } = require('../lib/text');
const { rateLimit } = require('../lib/rateLimit');

/**
 * Internship / work-study applications of the student (Carrière › Mon suivi),
 * kept on the server so phone and computer agree. One small operation per
 * request; the last change to a given application wins.
 *   status: saved (à postuler) · applied · interview · offer · rejected
 */
const router = express.Router();
const MAX = 200;
const STATUSES = ['saved', 'applied', 'interview', 'offer', 'rejected'];
const ID = /^[\w-]{8,64}$/;
const isUrl = v => { try { return ['http:', 'https:'].includes(new URL(v).protocol); } catch { return false; } };
const isDateTime = v => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}/.test(v);

const list = email => store.get(email)?.applications || [];

function clean(raw, existing = {}) {
  const a = { ...existing };
  if (raw.company !== undefined) a.company = cleanText(raw.company, 100);
  if (raw.role !== undefined) a.role = cleanText(raw.role, 140);
  if (raw.url !== undefined) a.url = raw.url ? String(raw.url).slice(0, 500) : '';
  if (raw.location !== undefined) a.location = cleanText(raw.location, 80);
  if (raw.status !== undefined) a.status = String(raw.status);
  if (raw.interviewAt !== undefined) a.interviewAt = raw.interviewAt || null;
  if (raw.notes !== undefined) a.notes = cleanText(raw.notes, 1000);
  return a;
}

function validate(a) {
  new Validator()
    .check(a.company || a.role, 'company', 'Indique au moins l’entreprise ou le poste.')
    .check(STATUSES.includes(a.status), 'status', 'Statut inconnu.')
    .check(!a.url || isUrl(a.url), 'url', 'Lien invalide (http ou https).')
    .check(a.interviewAt == null || isDateTime(a.interviewAt) || isDate(a.interviewAt), 'interviewAt', 'Date d’entretien invalide.')
    .done();
}

/** Dates kept by the server: when it was sent, when the status last changed. */
function stamp(a, before) {
  const now = new Date().toISOString();
  if (a.status !== before?.status) a.statusAt = now;
  if (a.status === 'applied' && !a.appliedAt) a.appliedAt = now;
  a.updatedAt = now;
  return a;
}

router.get('/me/applications', (req, res) => {
  res.json({ applications: list(req.user.email) });
});

/** One application, or { items: [...] } to import several at once (offers saved before 30/11/2026). */
router.post('/me/applications', rateLimit({ windowMs: 60 * 1000, max: 40, name: 'applications' }), asyncRoute(async (req, res) => {
  const incoming = Array.isArray(req.body?.items) ? req.body.items.slice(0, 50) : [req.body || {}];
  const items = incoming.map(raw => {
    const a = clean(raw, { id: `app-${crypto.randomUUID()}`, status: 'saved', company: '', role: '', url: '', location: '', notes: '', interviewAt: null, createdAt: new Date().toISOString() });
    validate(a);
    return stamp(a, null);
  });
  const all = store.update(req.user.email, u => {
    u.applications ||= [];
    // The same offer (same link) is not added twice.
    const known = new Set(u.applications.map(a => a.url).filter(Boolean));
    const fresh = items.filter(a => !a.url || (!known.has(a.url) && known.add(a.url)));
    // Checked before changing anything: a refused request leaves the list untouched.
    if (u.applications.length + fresh.length > MAX) throw new HttpError(400, 'too_many', `${MAX} candidatures au plus : supprime les plus anciennes.`);
    u.applications.unshift(...fresh); // keeps the order given (newest first)
    return u.applications;
  });
  res.status(201).json({ applications: all });
}));

router.patch('/me/applications/:id', rateLimit({ windowMs: 60 * 1000, max: 60, name: 'applications' }), asyncRoute(async (req, res) => {
  if (!ID.test(req.params.id)) throw new HttpError(400, 'validation', 'Identifiant invalide.');
  const updated = store.update(req.user.email, u => {
    const i = (u.applications || []).findIndex(a => a.id === req.params.id);
    if (i < 0) throw new HttpError(404, 'not_found', 'Candidature introuvable.');
    const before = u.applications[i];
    const a = clean(req.body || {}, before);
    validate(a);
    u.applications[i] = stamp(a, before);
    return u.applications[i];
  });
  res.json({ application: updated });
}));

router.delete('/me/applications/:id', (req, res) => {
  if (!ID.test(req.params.id)) throw new HttpError(400, 'validation', 'Identifiant invalide.');
  store.update(req.user.email, u => { u.applications = (u.applications || []).filter(a => a.id !== req.params.id); });
  res.status(204).end();
});

module.exports = router;
module.exports.STATUSES = STATUSES;
