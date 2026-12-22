'use strict';

// Data safety of the Cloudflare version: several Worker instances share one D1 database.
// Each « instance » here is its own JsonStore, exactly as each isolate has its own memory.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-workers-'));
process.env.JWT_SECRET = 'w'.repeat(40);
process.env.NODE_ENV = 'test';
process.env.VAPID_PUBLIC_KEY = 'pub';
process.env.VAPID_PRIVATE_KEY = 'priv';

const { fakeD1 } = require('./helpers');
const { JsonStore, store } = require('../src/services/store');
const { merge } = require('../src/lib/merge');

const skip = fakeD1() ? false : 'node:sqlite absent (Node 22.5+)';
const A = 'marie.dupont@aivancity.education';
const B = 'paul.martin@aivancity.education';

let n = 0;
/** One more Worker instance with its own memory for namespace `ns`. */
function instance(ns, options) {
  const s = new JsonStore(path.join(process.env.DATA_DIR, `none-${n++}.json`), ns, options);
  JsonStore.all.delete(s); // driven by hand
  return s;
}
const put = (db, ns, key, value, updated = 1000) =>
  db.sqlite.prepare('INSERT INTO kv (ns, key, value, updated) VALUES (?, ?, ?, ?)').run(ns, key, JSON.stringify(value), updated);
const read = (db, ns, key) => {
  const r = db.sqlite.prepare('SELECT value FROM kv WHERE ns = ? AND key = ?').get(ns, key);
  return r ? JSON.parse(r.value) : null;
};
const todo = id => ({ id, title: id, done: false });

test('two instances changing the same student: both changes are kept', { skip }, async () => {
  const db = fakeD1();
  put(db, 'store', A, { prefs: { icsUrl: 'x' }, bookings: [], todos: [todo('t-1'), todo('t-2')] });
  const phone = instance('store');
  const laptop = instance('store');
  await phone.hydrateKeys(db, [A]);
  await laptop.hydrateKeys(db, [A]);

  phone.update(A, u => { u.todos.push(todo('t-3')); });
  laptop.update(A, u => { u.todos = u.todos.filter(x => x.id !== 't-1'); u.prefs.displayName = 'Marie'; });
  await phone.persist();
  await laptop.persist();

  const row = read(db, 'store', A);
  assert.deepEqual(row.todos.map(x => x.id), ['t-2', 't-3'], 'added on the phone, removed on the laptop');
  assert.deepEqual(row.prefs, { icsUrl: 'x', displayName: 'Marie' });
});

test('an empty record created by mistake never replaces a real one', { skip }, async () => {
  const db = fakeD1();
  const s = instance('store');
  await s.hydrateKeys(db, [A]); // nothing in D1 yet
  put(db, 'store', A, { prefs: {}, bookings: [], todos: [todo('t-1')] }); // written by another instance
  s.user(A); // reading a student without a row creates an empty one
  await s.persist();
  assert.equal(read(db, 'store', A).todos.length, 1);
});

test('same second, same address: the first password wins, the other request is told', { skip }, async () => {
  const db = fakeD1();
  const one = instance('accounts', { exclusiveField: 'hash' });
  const two = instance('accounts', { exclusiveField: 'hash' });
  await one.hydrateKeys(db, [A]);
  await two.hydrateKeys(db, [A]);
  one.set(A, { name: 'Marie', hash: 'h1', version: 1 });
  two.set(A, { name: 'Intrus', hash: 'h2', version: 1 });
  await one.persist();
  await two.persist();
  assert.equal(read(db, 'accounts', A).hash, 'h1');
  assert.ok(JsonStore.conflicts.has(`accounts:${A}`));
  assert.equal(two.get(A).hash, 'h1', 'the loser forgets its own version');
  JsonStore.conflicts.clear();
});

test('a row erased elsewhere is not brought back by a stale instance', { skip }, async () => {
  const db = fakeD1();
  put(db, 'push', A, { subs: [{ endpoint: 'e1' }], prefs: { morning: true }, sent: {} });
  const cron = instance('push');
  await cron.hydrate(db);
  db.sqlite.exec('DELETE FROM kv');
  cron.set(A, { ...cron.get(A), sent: { k: 1 }, plan: { at: 2, sigs: [] } });
  await cron.persist();
  assert.equal(read(db, 'push', A), null);
});

test('unchanged rows keep the same object, so a request in flight is not left with a stale copy', { skip }, async () => {
  const db = fakeD1();
  put(db, 'accounts', A, { name: 'Marie', hash: 'h1', version: 1 });
  const s = instance('accounts', { exclusiveField: 'hash' });
  await s.hydrateKeys(db, [A]);
  const held = s.get(A); // e.g. while the new password is being hashed
  await s.hydrateKeys(db, [A]);
  held.hash = 'h2';
  await s.persist();
  assert.equal(read(db, 'accounts', A).hash, 'h2');
});

test('a request served during the cron does not wipe the other students', { skip }, async () => {
  const db = fakeD1();
  put(db, 'store', A, { prefs: {}, bookings: [], todos: [todo('t-1')] });
  put(db, 'store', B, { prefs: {}, bookings: [] });
  const release = await JsonStore.hydrateAll(db);
  const request = await JsonStore.hydrateScope(db, { email: B }); // another student, same instance
  store.user(A).prefs.icsUrl; // what the cron does to read a timetable
  await JsonStore.persistAll();
  request.release();
  release();
  assert.equal(read(db, 'store', A).todos.length, 1);
  assert.equal(JsonStore.inUse.size, 0);
});

test('cron: a device added during the run is kept, and one failing student does not stop the others', { skip }, async () => {
  const push = require('../src/services/notifications');
  const db = fakeD1();
  const due = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
  const sub = e => ({ endpoint: `https://fcm.googleapis.com/${e}`, keys: {} });
  put(db, 'push', B, { subs: [sub('b')], prefs: { todoDays: null, courseBefore: 0 }, sent: null });
  put(db, 'push', A, { subs: [sub('old')], prefs: {}, sent: {} });
  put(db, 'academics', B, { deadlines: 42 }); // not a list: planning fails for this student
  put(db, 'academics', A, { deadlines: [{ id: 'd', title: 'Devoir', due }] });
  const release = await JsonStore.hydrateAll(db);
  const running = push.runNotifications();
  push.subscribe(A, { endpoint: 'https://fcm.googleapis.com/new', keys: { p256dh: 'x', auth: 'y' } }, 'Téléphone');
  const r = await running;
  await JsonStore.persistAll();
  release();
  assert.equal(r.failed, 1);
  assert.deepEqual(read(db, 'push', A).subs.map(s => s.endpoint.split('/').pop()), ['old', 'new']);
});

test('erasing a student removes every trace in D1 and KV, and nothing of the others', { skip }, async () => {
  const { runEraseRequests } = require('../src/services/erase');
  const usage = require('../src/services/usage');
  const db = fakeD1();
  const files = new Map([['doc-shared', 1], ['doc-mine', 1], ['fb/1/0', 1], ['fb/2/0', 1]]);
  globalThis.__HUB_ENV = { DB: db, DOCS: { delete: async k => { files.delete(k); } } };
  try {
    const run = (sql, ...p) => db.sqlite.prepare(sql).run(...p);
    for (const [i, who] of [A, B].entries()) {
      for (const ns of ['store', 'accounts', 'push', 'revision', 'decks', 'academics']) {
        put(db, ns, who, { x: 1 });
        run('INSERT INTO kv_backup VALUES (?, ?, ?, ?, ?)', '2026-12-21', ns, who, '{}', 1);
      }
      run("INSERT INTO chats (email, id, bot, updated) VALUES (?, 'c', 'boece', 1)", who);
      run("INSERT INTO docs (email, id, deck, title, file, size, sha, updated) VALUES (?, 'd1', 'm', 't', 'doc-shared', 1, 's', 1)", who);
      run("INSERT INTO shares VALUES (?, ?, 'n', 'd', 't', '{}', 1, 2, 0)", `tok${i}`, who);
      run('INSERT INTO feedback (id, kind, email, meta, created) VALUES (?, ?, ?, ?, 1)', i + 1, 'bug', who, '{"photos":1}');
      run("INSERT INTO password_resets VALUES (?, ?, 1, 2)", `h${i}`, who);
      for (const k of [`rl:chat:${who}`, `fail:${who}`, `fail:${who}|ip:1`, `forgot:${who}`]) run('INSERT INTO counters VALUES (?, 1, 1, 1)', k);
      await usage.record(who, [{ name: 'view', view: 'home' }], {});
    }
    run("INSERT INTO docs (email, id, deck, title, file, size, sha, updated) VALUES (?, 'd2', 'm', 't', 'doc-mine', 1, 's', 1)", A);
    put(db, 'erase', A, {});

    const tables = ['kv', 'kv_backup', 'chats', 'docs', 'shares', 'feedback', 'password_resets', 'counters', 'usage_events'];
    const dump = () => Object.fromEntries(tables.map(t => [t, db.sqlite.prepare(`SELECT * FROM ${t}`).all()]));
    const others = dump();
    assert.equal(await runEraseRequests(db), 1);
    const after = dump();
    for (const t of tables) {
      assert.ok(!JSON.stringify(after[t]).includes(A), `${t}: nothing left`);
      const mine = t === 'usage_events' ? r => r.uid === usage.uidOf(A) : r => JSON.stringify(r).includes(A);
      assert.equal(after[t].length, others[t].filter(r => !mine(r)).length, `${t}: other rows untouched`);
    }
    assert.deepEqual([...files.keys()], ['doc-shared', 'fb/2/0']);
  } finally { delete globalThis.__HUB_ENV; }
});

test('merge: words, devices and simple values', () => {
  assert.deepEqual(merge({ days: ['1'] }, { days: ['1', '2'] }, { days: ['1', '3'] }), { days: ['1', '3', '2'] });
  assert.deepEqual(merge({ v: 1 }, { v: 2 }, { v: 3 }), { v: 2 }, 'both changed: the last write wins');
  assert.deepEqual(
    merge({ subs: [{ endpoint: 'a' }] }, {}, { subs: [{ endpoint: 'a' }, { endpoint: 'b' }] }),
    { subs: [{ endpoint: 'b' }] }, 'removed here, another device added there',
  );
  assert.deepEqual(merge(undefined, { applications: [{ id: 1 }] }, { applications: [{ id: 2 }] }).applications.map(x => x.id), [2, 1]);
});
