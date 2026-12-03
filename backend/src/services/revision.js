'use strict';

const path = require('path');
const config = require('../config');
const { JsonStore } = require('./store');

/**
 * Spaced-repetition revision (Leitner boxes), « Duolingo »-style daily sessions.
 *
 * Two stores, keyed by school e-mail:
 *  - decks    { decks: { [deckId]: { title, importedAt, cards: [card] } } }
 *    Imported by the administrator (scripts/import-cartes.mjs). Course content
 *    stays in the private database, never in the public repository.
 *  - revision { cards: { [cardId]: { box, due, seen, ok, ko, last } },
 *               days: ['YYYY-MM-DD'…], reminder: { enabled, hour }, reports: […], retired: [cardId] }
 *
 * Box intervals: a missed card comes back tomorrow; a known one in 3, 7, 21, then 60 days.
 */
const decksStore = new JsonStore(path.join(config.dataDir, 'decks.json'), 'decks');
const revStore = new JsonStore(path.join(config.dataDir, 'revision.json'), 'revision');

const INTERVAL_DAYS = { 1: 1, 2: 3, 3: 7, 4: 21, 5: 60 };
const MAX_BOX = 5;
const NEW_PER_SESSION = 7;
const SESSION_MAX = 20;
const TZ = 'Europe/Paris';

/** Calendar day in Paris, YYYY-MM-DD. */
function dayKey(ts = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
}

function addDays(day, n) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const key = email => String(email).toLowerCase();

function progress(email) {
  const r = revStore.get(key(email)) || {};
  return { cards: r.cards || {}, days: r.days || [], reminder: { enabled: false, hour: 19, ...r.reminder }, reports: r.reports || [], retired: r.retired || [], time: r.time || {} };
}

const decksOf = email => decksStore.get(key(email))?.decks || {};

function activeCards(email, deckId) {
  const p = progress(email);
  const retired = new Set(p.retired);
  const decks = decksOf(email);
  const ids = deckId ? [deckId] : Object.keys(decks);
  return ids.flatMap(id => (decks[id]?.cards || []).filter(c => c.statut !== 'retiree' && !retired.has(c.id)).map(c => ({ ...c, deck: id })));
}

/** Consecutive days with at least one answer, ending today or yesterday (a day is not lost until it is over). */
function streak(days, today = dayKey()) {
  const set = new Set(days);
  let d = set.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (set.has(d)) { n++; d = addDays(d, -1); }
  return n;
}

function summary(email, now = Date.now()) {
  const p = progress(email);
  const today = dayKey(now);
  const decks = decksOf(email);
  const list = Object.entries(decks).map(([id, d]) => {
    const cards = activeCards(email, id);
    const due = cards.filter(c => p.cards[c.id] && p.cards[c.id].due <= today).length;
    const fresh = cards.filter(c => !p.cards[c.id]).length;
    const mastered = cards.filter(c => (p.cards[c.id]?.box || 0) >= 4).length;
    const sessions = [...new Set(cards.map(c => c.session).filter(Boolean))].sort();
    const fiches = Object.values(d.fiches || {}).map(({ session: s, title, date }) => ({ session: s, title, date })).sort((a, b) => a.session.localeCompare(b.session));
    return { id, title: d.title || id, group: d.group || null, total: cards.length, due, new: fresh, mastered, sessions, fiches, importedAt: d.importedAt };
  });
  const answeredToday = Object.values(p.cards).filter(c => c.last && dayKey(c.last) === today).length;
  const time = p.time || {};
  const minutes = days => Math.round(Object.entries(time).filter(([d]) => days == null || d >= addDays(today, -days + 1)).reduce((n, [, sec]) => n + sec, 0) / 60);
  return {
    decks: list,
    due: list.reduce((n, d) => n + d.due, 0),
    streak: streak(p.days, today),
    doneToday: p.days.includes(today),
    answeredToday,
    minutes: { today: minutes(1), week: minutes(7), total: minutes(null) },
    mastered: list.reduce((n, d) => n + d.mastered, 0),
    reminder: p.reminder,
  };
}

/** Cards for one session: due ones first (oldest, weakest), then a few new ones. */
function session(email, { deck, size = 10, sessionFilter } = {}, now = Date.now()) {
  const p = progress(email);
  const today = dayKey(now);
  let cards = activeCards(email, deck);
  if (sessionFilter) cards = cards.filter(c => c.session === sessionFilter);
  const n = Math.min(Math.max(Number(size) || 10, 1), SESSION_MAX);
  const due = cards.filter(c => p.cards[c.id] && p.cards[c.id].due <= today)
    .sort((a, b) => p.cards[a.id].due.localeCompare(p.cards[b.id].due) || p.cards[a.id].box - p.cards[b.id].box);
  // New cards follow the course (M01 before M02) but alternate types inside a
  // session (QCM, true/false, fill-in…), so a session is never 7 QCMs in a row.
  const rank = new Map();
  const seenPerType = {};
  for (const c of cards.filter(x => !p.cards[x.id]).sort((a, b) => a.id.localeCompare(b.id))) {
    const k = `${c.session}|${c.type}`;
    seenPerType[k] = (seenPerType[k] || 0) + 1;
    rank.set(c.id, seenPerType[k]);
  }
  const TYPE_ORDER = { qcm: 0, vrai_faux: 1, trous: 2, association: 3, explication: 4 };
  const fresh = cards.filter(c => !p.cards[c.id]).sort((a, b) =>
    String(a.session).localeCompare(String(b.session)) || rank.get(a.id) - rank.get(b.id)
    || (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9) || a.id.localeCompare(b.id));
  const picked = [...due.slice(0, n)];
  for (const c of fresh) {
    if (picked.length >= n || picked.length - Math.min(due.length, n) >= NEW_PER_SESSION) break;
    picked.push(c);
  }
  return picked.map(c => ({ ...c, box: p.cards[c.id]?.box || 0 }));
}

/**
 * Records answers (batched, so a session played offline can be sent later).
 * Idempotent: an answer older than the last one recorded for the card is ignored.
 */
function answer(email, items, now = Date.now()) {
  const known = new Set(activeCards(email).map(c => c.id).concat(Object.keys(progress(email).cards)));
  const r = revStore.get(key(email)) || {};
  r.cards ||= {};
  r.days ||= [];
  r.time ||= {}; // day → seconds spent answering (3 min max counted per card)
  let applied = 0;
  for (const it of items) {
    const at = Math.min(Number(it.at) || now, now);
    if (!known.has(it.cardId)) continue;
    const c = r.cards[it.cardId] || { box: 0, seen: 0, ok: 0, ko: 0, last: 0 };
    if (at <= c.last) continue;
    const day = dayKey(at);
    if (it.correct) {
      c.box = Math.min((c.box || 0) + 1, MAX_BOX);
      c.ok++;
    } else {
      c.box = 1;
      c.ko++;
    }
    c.seen++;
    c.last = at;
    c.due = addDays(day, INTERVAL_DAYS[c.box]);
    r.cards[it.cardId] = c;
    if (!r.days.includes(day)) r.days.push(day);
    const ms = Math.min(Math.max(Number(it.ms) || 0, 0), 180000);
    if (ms) r.time[day] = Math.round((r.time[day] || 0) + ms / 1000);
    applied++;
  }
  r.days = r.days.sort().slice(-400);
  for (const d of Object.keys(r.time).sort().slice(0, -400)) delete r.time[d];
  revStore.set(key(email), r);
  return applied;
}

/** « Signaler une erreur » : the card leaves this student's revision at once; the note feeds the corrections. */
function report(email, cardId, note) {
  const card = activeCards(email).find(c => c.id === cardId) || null;
  const r = revStore.get(key(email)) || {};
  r.reports ||= [];
  r.retired ||= [];
  if (!r.retired.includes(cardId)) r.retired.push(cardId);
  r.reports.push({ cardId, note, at: new Date().toISOString(), question: card?.question || null });
  r.reports = r.reports.slice(-500);
  revStore.set(key(email), r);
}

function setReminder(email, { enabled, hour }) {
  const r = revStore.get(key(email)) || {};
  const h = Number(hour);
  r.reminder = { enabled: Boolean(enabled), hour: Number.isInteger(h) && h >= 6 && h <= 22 ? h : 19 };
  revStore.set(key(email), r);
  return r.reminder;
}

/** For the notification cron: should this student get today's reminder now? */
function reminderDue(email, hourInParis, now = Date.now()) {
  const s = summary(email, now);
  if (!s.reminder.enabled || s.reminder.hour !== hourInParis || s.doneToday) return null;
  const waiting = s.due || Math.min(s.decks.reduce((n, d) => n + d.new, 0), NEW_PER_SESSION);
  if (!waiting) return null;
  return {
    title: s.streak ? `Révision : ${s.streak} jour${s.streak > 1 ? 's' : ''} de suite` : 'Révision du jour',
    body: s.due ? `${s.due} carte${s.due > 1 ? 's' : ''} t'attend${s.due > 1 ? 'ent' : ''}, environ 5 minutes.` : 'De nouvelles cartes à découvrir, environ 5 minutes.',
    tag: `revision-${dayKey(now)}`, url: '/#/revise',
  };
}

/** `group` (optional) is the folder the notebook is shown in, e.g. « Clinic IA » › « POLYMNIVOX (LSV) ». */
function importDeck(email, deckId, title, cards, fiches, group) {
  const r = decksStore.get(key(email)) || { decks: {} };
  r.decks ||= {};
  r.decks[deckId] = { title, ...(group ? { group } : {}), importedAt: new Date().toISOString(), cards, ...(fiches ? { fiches } : {}) };
  decksStore.set(key(email), r);
}

/** A frozen copy of one notebook, for « Partager mon carnet ». */
function deckSnapshot(email, deckId) {
  const d = decksOf(email)[deckId];
  return d ? { title: d.title || deckId, cards: d.cards || [], fiches: d.fiches || null } : null;
}
const hasDeck = (email, deckId) => Boolean(decksOf(email)[deckId]);

/** One session fiche of a notebook (Markdown written from the course documents). */
function fiche(email, deckId, sessionId) {
  const d = decksOf(email)[deckId];
  const f = d?.fiches?.[sessionId];
  return f ? { deck: deckId, deckTitle: d.title || deckId, deckGroup: d.group || null, session: f.session, title: f.title, date: f.date || null, md: f.md } : null;
}

/** Keeps the « En bref » and « Notions clés » parts of a fiche (whole course overview). */
function essentials(md) {
  const parts = md.split(/\n(?=## )/);
  const keep = parts.filter(p => /^## (En bref|Notions cl[ée]s|Définitions)/i.test(p));
  return (keep.length ? keep : parts.slice(0, 2)).join('\n');
}

/**
 * Text given to « Révisions »: the chosen session fiche in full, or the
 * essentials of every fiche of the notebook. Each block starts with its tag
 * so the assistant can cite [M04 · Support p.7].
 */
function courseMaterial(email, deckId, sessionId, max = 18000) {
  const d = decksOf(email)[deckId];
  if (!d?.fiches) return null;
  const all = Object.values(d.fiches).sort((a, b) => a.session.localeCompare(b.session));
  const toc = `Notebook « ${d.title || deckId} », sessions: ${all.map(f => `[${f.session}] ${f.title}`).join(' · ')}`;
  const chosen = sessionId ? all.filter(f => f.session === sessionId) : all;
  const blocks = chosen.map(f => `### [${f.session}] ${f.title}\n${sessionId ? f.md : essentials(f.md)}`);
  let text = `${toc}\n\n${blocks.join('\n\n')}`;
  if (text.length > max) text = `${text.slice(0, max)}\n[…material cut for length]`;
  return { title: d.title || deckId, session: sessionId || null, text };
}

module.exports = { decksStore, revStore, dayKey, addDays, streak, summary, session, answer, report, setReminder, reminderDue, importDeck, fiche, courseMaterial, deckSnapshot, hasDeck, INTERVAL_DAYS };
