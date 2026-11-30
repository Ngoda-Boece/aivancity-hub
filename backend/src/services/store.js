'use strict';

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { isWorker } = require('../lib/runtime');

/**
 * Small key → JSON persistence for per-user data (preferences, bookings,
 * accounts, push subscriptions…). `data.users` maps a key to a JSON object.
 *
 * Two back ends, same API:
 *  - Node.js: one JSON file, debounced atomic writes (temp file + rename).
 *  - Cloudflare Workers: one D1 table `kv(ns, key, value, updated)`. The worker
 *    calls `hydrate()` before each request and `persist()` after it. Only rows
 *    whose JSON changed are written, and rows changed locally but not yet saved
 *    are never overwritten by a hydrate.
 */
class JsonStore {
  constructor(file, ns) {
    this.file = file;
    this.ns = ns || path.basename(file, '.json');
    this.data = { users: {} };
    this.timer = null;
    this.snap = new Map(); // key → JSON as last read from / written to D1
    this.db = null;
    if (!isWorker) {
      try {
        this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
        this.data.users ||= {};
      } catch (err) {
        if (err.code !== 'ENOENT') console.warn(`[store] Could not read ${file}, starting empty:`, err.message);
      }
    }
    JsonStore.all.add(this);
  }

  user(email) {
    const key = email.toLowerCase();
    this.data.users[key] ||= { prefs: {}, bookings: [] };
    return this.data.users[key];
  }

  get(key) {
    return this.data.users[String(key).toLowerCase()] || null;
  }

  set(key, value) {
    const k = String(key).toLowerCase();
    if (value == null) delete this.data.users[k];
    else this.data.users[k] = value;
    this.scheduleSave();
  }

  update(email, mutator) {
    const result = mutator(this.user(email));
    this.scheduleSave();
    return result;
  }

  scheduleSave() {
    if (this.db) return; // Workers: persisted after the request
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 200);
  }

  flush() {
    if (this.db || isWorker) return;
    clearTimeout(this.timer);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[store] Save failed:', err.message);
    }
  }

  /** Workers: reload rows from D1, keeping keys changed locally and not yet persisted. */
  async hydrate(db) {
    this.db = db;
    const { results } = await db.prepare('SELECT key, value FROM kv WHERE ns = ?').bind(this.ns).all();
    const fresh = new Map(results.map(r => [r.key, r.value]));
    const users = {};
    // Unsaved local changes win over what is in D1.
    for (const [key, value] of Object.entries(this.data.users)) {
      if (JSON.stringify(value) !== this.snap.get(key)) users[key] = value;
    }
    for (const [key, json] of fresh) {
      if (key in users) continue;
      const deletedLocally = this.snap.has(key) && !(key in this.data.users);
      if (deletedLocally) continue;
      users[key] = JSON.parse(json);
      this.snap.set(key, json);
    }
    for (const key of [...this.snap.keys()]) {
      if (!fresh.has(key) && (key in this.data.users) && JSON.stringify(this.data.users[key]) === this.snap.get(key)) {
        delete users[key]; // removed in D1 by another instance
        this.snap.delete(key);
      }
    }
    this.data.users = users;
  }

  /** Workers: write changed rows and delete removed ones. */
  async persist() {
    if (!this.db) return;
    const stmts = [];
    const now = Date.now();
    const writes = [];
    for (const [key, value] of Object.entries(this.data.users)) {
      const json = JSON.stringify(value);
      if (json !== this.snap.get(key)) {
        stmts.push(this.db.prepare('INSERT INTO kv (ns, key, value, updated) VALUES (?, ?, ?, ?) ON CONFLICT(ns, key) DO UPDATE SET value = excluded.value, updated = excluded.updated').bind(this.ns, key, json, now));
        writes.push([key, json]);
      }
    }
    const removed = [...this.snap.keys()].filter(k => !(k in this.data.users));
    for (const key of removed) stmts.push(this.db.prepare('DELETE FROM kv WHERE ns = ? AND key = ?').bind(this.ns, key));
    if (!stmts.length) return;
    await this.db.batch(stmts);
    for (const [key, json] of writes) this.snap.set(key, json);
    for (const key of removed) this.snap.delete(key);
  }

  /**
   * Workers: load only the given keys (the student of this request) instead of
   * every row. Rows of other students are forgotten from memory, never deleted
   * in D1: a row with unsaved changes, a pending delete, or a key still used by
   * a request in flight is kept.
   */
  async hydrateKeys(db, keys) {
    this.db = db;
    const want = new Set(keys.filter(Boolean).map(k => String(k).toLowerCase()));
    for (const key of Object.keys(this.data.users)) {
      if (want.has(key) || JsonStore.inUse.has(`${this.ns}:${key}`)) continue;
      if (JSON.stringify(this.data.users[key]) === this.snap.get(key)) {
        delete this.data.users[key];
        this.snap.delete(key);
      }
    }
    if (!want.size) return;
    const list = [...want];
    const { results } = await db.prepare(`SELECT key, value FROM kv WHERE ns = ? AND key IN (${list.map(() => '?').join(', ')})`)
      .bind(this.ns, ...list).all();
    const fresh = new Map(results.map(r => [r.key, r.value]));
    for (const key of list) {
      const dirty = key in this.data.users && JSON.stringify(this.data.users[key]) !== this.snap.get(key);
      const pendingDelete = this.snap.has(key) && !(key in this.data.users);
      if (dirty || pendingDelete) continue; // local changes win until persisted
      if (fresh.has(key)) {
        this.data.users[key] = JSON.parse(fresh.get(key));
        this.snap.set(key, fresh.get(key));
      } else {
        delete this.data.users[key];
        this.snap.delete(key);
      }
    }
  }

  /**
   * Workers: load what one request needs.
   * scope = { email, sid, loginEmail, full: true | ['store', …] }.
   * Returns a release() to call once the request's changes are persisted.
   */
  static async hydrateScope(db, scope) {
    const held = [];
    await Promise.all([...JsonStore.all].map(s => {
      if (scope.full === true || (Array.isArray(scope.full) && scope.full.includes(s.ns))) return s.hydrate(db);
      const keys = s.ns === 'revoked' ? [scope.sid] : s.ns === 'accounts' ? [scope.email, scope.loginEmail] : [scope.email];
      for (const k of keys.filter(Boolean)) {
        const id = `${s.ns}:${String(k).toLowerCase()}`;
        JsonStore.inUse.set(id, (JsonStore.inUse.get(id) || 0) + 1);
        held.push(id);
      }
      return s.hydrateKeys(db, keys);
    }));
    return () => {
      for (const id of held) {
        const n = (JsonStore.inUse.get(id) || 1) - 1;
        if (n <= 0) JsonStore.inUse.delete(id); else JsonStore.inUse.set(id, n);
      }
    };
  }

  static async hydrateAll(db) { await Promise.all([...JsonStore.all].map(s => s.hydrate(db))); }
  static async persistAll() { await Promise.all([...JsonStore.all].map(s => s.persist())); }
}
JsonStore.all = new Set();
JsonStore.inUse = new Map(); // "ns:key" → number of requests in flight using it

const store = new JsonStore(path.join(config.dataDir, 'store.json'), 'store');
if (!isWorker) process.on('exit', () => store.flush());

module.exports = { store, JsonStore };
