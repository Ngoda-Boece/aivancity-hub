import { state, storage, userKey } from './state.js';
import { getLang } from './i18n.js';
import { isStandalone } from './pwa.js';

/**
 * Usage measurement, to improve the Hub (Paramètres › Mesure d'usage).
 * What is sent: screen names, named actions (« revise.finish »), durations,
 * device type. Never: texts, messages, notes, tasks, searches or addresses.
 * The server stores a pseudonym, not the student's address. Off = nothing sent.
 */
const QUEUE_MAX = 200;
const IDLE = 30 * 60 * 1000;
let queue = [];
let timer = null;
let current = null; // { view, since }

const off = () => !state.user || storage.get(userKey('usage-off')) === true;

function session() {
  const now = Date.now();
  let s = null;
  try { s = JSON.parse(sessionStorage.getItem('ah:usage-session') || 'null'); } catch { /* ignore */ }
  const fresh = !s || now - s.last > IDLE;
  if (fresh) s = { id: `s${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`, last: now };
  s.last = now;
  try { sessionStorage.setItem('ah:usage-session', JSON.stringify(s)); } catch { /* ignore */ }
  return { id: s.id, fresh };
}

function browser() {
  const ua = navigator.userAgent;
  if (navigator.brave) return 'brave';
  if (/Edg\//.test(ua)) return 'edge';
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Chrome\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua)) return 'safari';
  return 'autre';
}

const device = () => ({ mobile: matchMedia('(max-width: 900px), (pointer: coarse)').matches, standalone: isStandalone() });

export function track(name, props = {}) {
  if (off()) return;
  const s = session();
  if (s.fresh && name !== 'session_start') {
    queue.push({ name: 'session_start', ts: Date.now(), sid: s.id, view: current?.view || null,
      props: { lang: getLang(), browser: browser(), theme: document.documentElement.dataset.theme || 'system' } });
  }
  queue.push({ name, ts: Date.now(), sid: s.id, view: current?.view || null, props });
  if (queue.length > QUEUE_MAX) queue = queue.slice(-QUEUE_MAX);
  clearTimeout(timer);
  timer = setTimeout(flush, 15000);
}

export function flush({ keepalive = false } = {}) {
  clearTimeout(timer);
  if (!queue.length || off()) { queue = []; return; }
  const events = queue.splice(0, 60);
  fetch('/api/usage', {
    method: 'POST', keepalive, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'aivancity-hub' },
    body: JSON.stringify({ events, device: device() }),
  }).catch(() => { queue = events.concat(queue).slice(-QUEUE_MAX); });
  if (queue.length) timer = setTimeout(flush, 2000);
}

/** Called on every screen change: time spent on the previous screen, then the new one. */
export function trackView(view) {
  if (current && current.view !== view) {
    const ms = Date.now() - current.since;
    if (ms > 800 && document.visibilityState !== 'hidden') track('view_time', { view: current.view, ms: Math.min(ms, 3600000) });
  }
  if (current?.view === view) return;
  current = { view, since: Date.now() };
  track('view');
}

/**
 * Clicks and form submissions on the Hub's own controls, mapped to names.
 * One place, so screens need no extra code (and nothing typed is ever read).
 */
const CLICKS = [
  ['.cal-links a', el => ['calendar.add', { to: /google/.test(el.href) ? 'google' : 'outlook' }]],
  ['.draft-actions a.btn-primary', () => ['plume.outlook']],
  ['[data-share-score], [data-share-streak]', el => ['share.image', { kind: el.matches('[data-share-score]') ? 'score' : 'streak' }]],
  ['dialog [data-create]', () => ['deck.share']],
  ['.partage [data-import]', () => ['deck.import']],
  ['a[href*="edusign.app"]', () => ['edusign.open']],
  ['#services a.row', el => ['service.open', { id: (el.querySelector('.row-title')?.textContent || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30) }]],
  ['[data-copy-cmd]', () => ['pcsync.copy']],
  ['.course-actions a[href*="outlook.office.com"]', () => ['teacher.write']],
  ['dialog [data-submit]', () => ['booking.create']],
  ['[data-save-app]', () => ['tracker.add']],
  ['[data-install-now], [data-install-open]', () => ['pwa.install']],
  ['.doc-chip', () => ['doc.open']],
];
const SUBMITS = [
  ['[data-todo-form]', () => ['todo.add']],
  ['.job-search', () => ['jobs.search']],
  ['[data-team]', () => ['feedback.send', { kind: 'team' }]],
  ['[data-rate]', () => ['feedback.send', { kind: 'rating' }]],
];

export function startUsage() {
  document.addEventListener('click', e => {
    for (const [sel, fn] of CLICKS) {
      const el = e.target.closest?.(sel);
      if (el) { const [name, props] = fn(el); track(name, props); return; }
    }
  }, true);
  document.addEventListener('submit', e => {
    for (const [sel, fn] of SUBMITS) if (e.target.matches?.(sel)) { const [name, props] = fn(e.target); track(name, props); return; }
  }, true);
  document.addEventListener('change', e => { if (e.target.matches?.('[data-status]')) track('tracker.status', { to: e.target.value }); }, true);
  addEventListener('pagehide', () => flush({ keepalive: true }));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush({ keepalive: true }); });
  addEventListener('error', () => track('error'));
}
