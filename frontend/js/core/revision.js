import { api } from './api.js';
import { storage, userKey } from './state.js';
import { escapeHtml, raw } from './dom.js';

/**
 * Revision sessions that keep working offline (metro, train):
 *  - the session's cards are fetched once, then played locally;
 *  - answers wait in an outbox and are sent in one batch (idempotent on the server).
 */
const outboxKey = () => userKey('revision-outbox');
const lastSummaryKey = () => userKey('revision-summary');

const isNetworkError = err => !navigator.onLine || err?.status === 0 || err?.code === 'network';

export async function loadSummary() {
  try {
    await flushAnswers();
    const s = await api.get('/revision');
    storage.set(lastSummaryKey(), s);
    return s;
  } catch (err) {
    const cached = storage.get(lastSummaryKey(), null);
    if (cached && isNetworkError(err)) return { ...cached, offline: true };
    throw err;
  }
}

export async function loadSession({ deck, session, n = 10 } = {}) {
  const q = new URLSearchParams({ n: String(n) });
  if (deck) q.set('deck', deck);
  if (session) q.set('session', session);
  const { cards } = await api.get(`/revision/session?${q}`);
  return cards;
}

/** ms: time spent on the card (the server counts 3 minutes at most). */
export function recordAnswer(cardId, correct, ms = 0) {
  const box = storage.get(outboxKey(), []);
  box.push({ cardId, correct, at: Date.now(), ms: Math.round(ms) });
  storage.set(outboxKey(), box.slice(-500));
  storage.set(userKey('revision-started'), true);
  flushAnswers().catch(() => {});
}

export const pendingAnswers = () => storage.get(outboxKey(), []).length;

async function sendOutbox() {
  const box = storage.get(outboxKey(), []);
  if (!box.length) return null;
  try {
    const res = await api.post('/revision/answers', { items: box });
    // Keep anything recorded while the request was in flight.
    storage.set(outboxKey(), storage.get(outboxKey(), []).slice(box.length));
    storage.set(lastSummaryKey(), res.summary);
    return res.summary;
  } catch (err) {
    if (!isNetworkError(err)) storage.set(outboxKey(), []); // refused by the server: do not retry forever
    return null;
  }
}

/**
 * One send at a time. The lock is released in .finally(), which always runs
 * after the assignment — releasing it inside the async body could happen
 * before the assignment (empty outbox) and leave a stale lock for good.
 */
let flushing = null;
export function flushAnswers() {
  if (flushing) return flushing;
  flushing = sendOutbox().finally(() => { flushing = null; });
  return flushing;
}

export const reportCard = (cardId, note) => api.post('/revision/report', { cardId, note });
export const saveReminder = reminder => api.put('/revision/reminder', reminder);

/* ---------------------------------------------------------------- checking */

/** Lower case, no accents, no quotes/backticks, single spaces, no final punctuation. */
export function normalize(s) {
  return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[`'’"«»]/g, '').replace(/\s+/g, ' ').replace(/[.;:!?]+$/, '').trim();
}

export function checkTrous(given, expected) {
  const g = normalize(given);
  if (!g) return false;
  return String(expected).split(/\s+\/\s+|\s+ou\s+/).some(e => normalize(e) === g);
}

/** Fisher–Yates with a seed-free shuffle; returns a new array. */
export function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Text with `inline code` rendered as <code>, everything else escaped. */
export function rich(text) {
  return raw(String(text ?? '').split('`').map((part, i) => (i % 2 ? `<code>${escapeHtml(part)}</code>` : escapeHtml(part))).join(''));
}
