'use strict';

// Data kept in the browser: nothing the student did offline is lost, nothing personal stays after sign-out.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

class FakeStorage {
  getItem(k) { return Object.hasOwn(this, k) ? this[k] : null; }
  setItem(k, v) { Object.defineProperty(this, k, { value: String(v), enumerable: true, configurable: true, writable: true }); }
  removeItem(k) { delete this[k]; }
}
globalThis.localStorage = new FakeStorage();
globalThis.sessionStorage = new FakeStorage();
globalThis.document ||= { documentElement: {} };
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, language: 'fr', userAgent: '' }, configurable: true });

const load = f => import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'js', f)).href);
const A = 'marie.dupont@aivancity.education';

/** Fake server: `reply(method, path, body)` returns [status, json]. */
let calls = [];
let reply = () => [200, {}];
globalThis.fetch = async (url, { method, body }) => {
  const sent = body ? JSON.parse(body) : undefined;
  calls.push([method, url, sent]);
  const r = await reply(method, url, sent);
  if (!r) throw new TypeError('network');
  return new Response(r[0] === 204 ? null : JSON.stringify(r[1]), { status: r[0] });
};
const reset = fn => { calls = []; reply = fn; };

test('answers: more than 200 offline answers all reach the server, a server error loses nothing', async () => {
  const { state, storage, userKey } = await load('core/state.js');
  const { flushAnswers, pendingAnswers } = await load('core/revision.js');
  state.user = { email: A };
  storage.set(userKey('revision-outbox'), Array.from({ length: 450 }, (_, i) => ({ cardId: `carte-${i}`, correct: true, at: i })));
  reset(() => [503, { error: { code: 'not_saved' } }]);
  await flushAnswers();
  assert.equal(pendingAnswers(), 450);
  reset(() => [200, { summary: { due: 0 } }]);
  await flushAnswers();
  assert.deepEqual(calls.map(c => c[2].items.length), [200, 200, 50]);
  assert.equal(pendingAnswers(), 0);
});

test('tasks: one added while the queue is being sent is not lost; a server error keeps it', async () => {
  const { state } = await load('core/state.js');
  const todos = await load('core/todos.js');
  state.user = { email: A };
  reset(() => null); // offline
  await todos.addTodo({ title: 'un' });
  assert.equal(todos.pendingCount(), 1);
  reset(() => [500, {}]);
  await todos.flushOutbox();
  assert.equal(todos.pendingCount(), 1, 'kept after a server error');

  let second;
  reset(() => { second ||= todos.addTodo({ title: 'deux' }); return [201, { todos: [] }]; });
  await todos.flushOutbox();
  await second;
  assert.deepEqual(calls.map(c => c[2].title), ['un', 'deux']);
  assert.equal(todos.pendingCount(), 0);
});

test('tasks: the next student on the same page does not see the previous list', async () => {
  const { state } = await load('core/state.js');
  const { cachedTodos } = await load('core/todos.js');
  assert.ok(cachedTodos().length > 0);
  state.user = { email: 'paul.martin@aivancity.education' };
  assert.deepEqual(cachedTodos(), []);
  state.user = { email: A };
});

test('sign-out: personal data leaves the browser, unsent work and display flags stay', async () => {
  const { state, storage, userKey } = await load('core/state.js');
  const { logout } = await load('core/session.js');
  state.user = { email: A };
  storage.set('theme', 'dark');
  storage.set(userKey('welcome-v1'), true);
  storage.set(userKey('simulator'), [{ name: 'ML', score: 12 }]);
  storage.set(userKey('todos-outbox'), []);
  storage.set(userKey('revision-summary'), { due: 3 });

  reset(() => null); // no network: the session would stay open on the server
  await assert.rejects(logout());
  assert.ok(state.user, 'still signed in');

  storage.set(userKey('revision-outbox'), [{ cardId: 'c', correct: true, at: 1 }]);
  reset((_m, url) => (url.includes('answers') ? [503, {}] : [200, { ok: true }]));
  const keys = [];
  await logout();
  for (const k of Object.keys(localStorage)) keys.push(k);
  assert.deepEqual(keys.sort(), ['ah:theme', `ah:u:${A}:revision-outbox`, `ah:u:${A}:welcome-v1`].sort());
  assert.equal(state.user, null);
});

test('texts: French and English have the same keys', async () => {
  const keys = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? keys(v, `${p}${k}.`) : [p + k])).sort();
  const [fr, en] = await Promise.all(['fr', 'en'].map(l => load(`i18n/${l}.js`)));
  const dict = m => m.default || Object.values(m)[0];
  assert.deepEqual(keys(dict(en)), keys(dict(fr)));
});

test('service worker: every module is in the offline shell', () => {
  const fs = require('fs');
  const front = path.join(__dirname, '..', '..', 'frontend');
  const sw = fs.readFileSync(path.join(front, 'sw.js'), 'utf8');
  const walk = d => fs.readdirSync(path.join(front, d), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`/${d}/${e.name}`]));
  assert.deepEqual(walk('js').filter(f => !sw.includes(`'${f}'`)), []);
});
