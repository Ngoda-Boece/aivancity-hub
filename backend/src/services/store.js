'use strict';

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { isWorker } = require('../lib/runtime');
const { merge, same } = require('../lib/merge');

const MAX_ATTEMPTS = 6; // conditional writes retried after a conflict

/**
 * Small key → JSON persistence for per-user data (preferences, bookings,
 * accounts, push subscriptions…). `data.users` maps a key to a JSON object.
 *
 * Two back ends, same API:
 *  - Node.js: one JSON file, debounced atomic writes (temp file + rename).
 *  - Cloudflare Workers: one D1 table `kv(ns, key, value, updated)`. The worker
 *    loads the rows a request needs before it and writes the changed ones after it.
 *    Several Worker instances run at once, so every write is conditional on
 *    `updated` (the version that was read). When another instance wrote first, the
 *    row is read again, merged (lib/merge.js) and written again: nobody's change is lost.
 */
class JsonStore {
  /**
   * `exclusiveField`: a field two instances may not both change (the password hash).
   * The first write wins; the other request is told so (JsonStore.conflicts).
   */
  constructor(file, ns, { exclusiveField = null } = {}) {
    this.exclusiveField = exclusiveField;
    this.file = file;
    this.ns = ns || path.basename(file, '.json');
    this.data = { users: {} };
    this.timer = null;
    this.snap = new Map(); // key → JSON as last read from / written to D1
    this.ver = new Map(); // key → `updated` of that row in D1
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

  isDirty(key) {
    return key in this.data.users && JSON.stringify(this.data.users[key]) !== this.snap.get(key);
  }

  isPendingDelete(key) {
    return this.snap.has(key) && !(key in this.data.users);
  }

  /** Forgets a row in memory only (never deleted in D1). */
  evict(key) {
    delete this.data.users[key];
    this.snap.delete(key);
    this.ver.delete(key);
  }

  /**
   * Takes a row as D1 holds it. The object in memory is kept when nothing changed,
   * because a request in flight may be holding a reference to it.
   */
  adopt({ key, value, updated }) {
    if (this.snap.get(key) !== value || !(key in this.data.users)) this.data.users[key] = JSON.parse(value);
    this.snap.set(key, value);
    this.ver.set(key, updated);
  }

  /** Workers: reload rows from D1, keeping keys changed locally and not yet persisted. */
  async hydrate(db) {
    this.db = db;
    const { results } = await db.prepare('SELECT key, value, updated FROM kv WHERE ns = ?').bind(this.ns).all();
    const fresh = new Set();
    for (const row of results) {
      fresh.add(row.key);
      if (!this.isDirty(row.key) && !this.isPendingDelete(row.key)) this.adopt(row);
    }
    for (const key of [...this.snap.keys()]) {
      if (!fresh.has(key) && key in this.data.users && !this.isDirty(key)) this.evict(key); // removed by another instance
    }
  }

  /** Workers: write changed rows and delete removed ones, without overwriting another instance. */
  async persist() {
    if (!this.db) return;
    for (let attempt = 1; ; attempt++) {
      const ops = this.pendingOps();
      if (!ops.length) return;
      const results = await this.db.batch(ops.map(o => o.stmt));
      const refused = [];
      ops.forEach((o, i) => {
        if (!results[i].results?.length) { refused.push(o.key); return; }
        if (o.json === null) { this.snap.delete(o.key); this.ver.delete(o.key); } else { this.snap.set(o.key, o.json); this.ver.set(o.key, o.version); }
      });
      if (!refused.length) return;
      if (attempt === MAX_ATTEMPTS) throw new Error(`${this.ns} : ${refused.length} ligne(s) toujours en conflit après ${attempt} essais`);
      await this.reconcile(refused);
    }
  }

  /** One conditional statement per changed row; each returns the key only if it was applied. */
  pendingOps() {
    const now = Date.now();
    const ops = [];
    for (const [key, value] of Object.entries(this.data.users)) {
      const json = JSON.stringify(value);
      if (json === this.snap.get(key)) continue;
      const read = this.ver.get(key);
      const version = read === undefined ? now : Math.max(now, read + 1); // always moves forward
      const stmt = read === undefined
        ? this.db.prepare('INSERT INTO kv (ns, key, value, updated) VALUES (?, ?, ?, ?) ON CONFLICT(ns, key) DO NOTHING RETURNING key').bind(this.ns, key, json, version)
        : this.db.prepare('UPDATE kv SET value = ?, updated = ? WHERE ns = ? AND key = ? AND updated = ? RETURNING key').bind(json, version, this.ns, key, read);
      ops.push({ key, json, version, stmt });
    }
    for (const key of this.snap.keys()) {
      if (key in this.data.users) continue;
      ops.push({ key, json: null, stmt: this.db.prepare('DELETE FROM kv WHERE ns = ? AND key = ? AND updated = ? RETURNING key').bind(this.ns, key, this.ver.get(key)) });
    }
    return ops;
  }

  /** Another instance changed these rows since they were read: merge its version with ours. */
  async reconcile(keys) {
    const rows = await Promise.all(keys.map(key =>
      this.db.prepare('SELECT key, value, updated FROM kv WHERE ns = ? AND key = ?').bind(this.ns, key).first()));
    keys.forEach((key, i) => {
      const row = rows[i];
      const base = this.snap.has(key) ? JSON.parse(this.snap.get(key)) : undefined;
      const local = this.data.users[key];
      const remote = row ? JSON.parse(row.value) : undefined;

      const f = this.exclusiveField;
      if (f && local && !same(local[f], base?.[f]) && !same(remote?.[f], base?.[f]) && !same(local[f], remote?.[f])) {
        // Both set a password (or the account was erased meanwhile): the first one stays.
        JsonStore.conflicts.add(`${this.ns}:${key}`);
        this.evict(key);
        if (row) this.adopt(row);
        return;
      }

      const merged = merge(base, local ?? {}, remote ?? {});
      if (row) { this.snap.set(key, row.value); this.ver.set(key, row.updated); } else { this.snap.delete(key); this.ver.delete(key); }
      // Removed on one side: the row stays removed, unless the other side added items since (a device…).
      const removed = local === undefined || (base !== undefined && !row);
      const added = Object.values(merged).some(v => Array.isArray(v) && v.length);
      if (removed && !added) delete this.data.users[key];
      else this.data.users[key] = merged;
    });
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
    if (!JsonStore.held.get(this.ns)) {
      for (const key of Object.keys(this.data.users)) {
        if (want.has(key) || JsonStore.inUse.has(`${this.ns}:${key}`)) continue;
        if (!this.isDirty(key)) this.evict(key);
      }
    }
    if (!want.size) return;
    const list = [...want];
    const { results } = await db.prepare(`SELECT key, value, updated FROM kv WHERE ns = ? AND key IN (${list.map(() => '?').join(', ')})`)
      .bind(this.ns, ...list).all();
    const fresh = new Map(results.map(r => [r.key, r]));
    for (const key of list) {
      if (this.isDirty(key) || this.isPendingDelete(key)) continue; // local changes win until persisted
      if (fresh.has(key)) this.adopt(fresh.get(key));
      else this.evict(key);
    }
  }

  /** Keeps every loaded row of these stores in memory until the returned function is called. */
  static hold(namespaces) {
    for (const ns of namespaces) JsonStore.held.set(ns, (JsonStore.held.get(ns) || 0) + 1);
    return () => { for (const ns of namespaces) JsonStore.held.set(ns, JsonStore.held.get(ns) - 1); };
  }

  /**
   * Workers: load what one request needs.
   * scope = { email, sid, loginEmail, full: true | ['store', …] }.
   * Returns { release, conflict }: release() once the request's changes are persisted;
   * conflict() tells, before that, whether one of its changes was refused (see exclusiveField).
   */
  static async hydrateScope(db, scope) {
    const ids = [];
    const full = [...JsonStore.all].filter(s => scope.full === true || (Array.isArray(scope.full) && scope.full.includes(s.ns)));
    const unhold = JsonStore.hold(full.map(s => s.ns));
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      unhold();
      for (const id of ids) {
        const n = (JsonStore.inUse.get(id) || 1) - 1;
        if (n > 0) { JsonStore.inUse.set(id, n); continue; }
        JsonStore.inUse.delete(id);
        JsonStore.conflicts.delete(id); // every request concerned has seen it
      }
    };
    try {
      await Promise.all([...JsonStore.all].map(s => {
        if (full.includes(s)) return s.hydrate(db);
        const keys = s.ns === 'revoked' ? [scope.sid] : s.ns === 'accounts' ? [scope.email, scope.loginEmail] : [scope.email];
        for (const k of keys.filter(Boolean)) {
          const id = `${s.ns}:${String(k).toLowerCase()}`;
          JsonStore.inUse.set(id, (JsonStore.inUse.get(id) || 0) + 1);
          ids.push(id);
        }
        return s.hydrateKeys(db, keys);
      }));
    } catch (err) {
      release();
      throw err;
    }
    return { release, conflict: () => ids.some(id => JsonStore.conflicts.has(id)) };
  }

  /** Cron: loads every row and keeps them in memory until the returned function is called. */
  static async hydrateAll(db) {
    const release = JsonStore.hold([...JsonStore.all].map(s => s.ns));
    try {
      await Promise.all([...JsonStore.all].map(s => s.hydrate(db)));
    } catch (err) {
      release();
      throw err;
    }
    return release;
  }

  /** Writes every store; one failing does not stop the others, but it is reported. */
  static async persistAll() {
    const results = await Promise.allSettled([...JsonStore.all].map(s => s.persist()));
    const failed = results.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
}
JsonStore.all = new Set();
JsonStore.inUse = new Map(); // "ns:key" → number of requests in flight using it
JsonStore.held = new Map(); // ns → number of tasks that need all of its rows
JsonStore.conflicts = new Set(); // "ns:key" of refused changes, until the requests concerned are done

const store = new JsonStore(path.join(config.dataDir, 'store.json'), 'store');
if (!isWorker) process.on('exit', () => store.flush());

module.exports = { store, JsonStore };
