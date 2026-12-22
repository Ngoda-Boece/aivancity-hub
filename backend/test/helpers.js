'use strict';

const fs = require('fs');
const path = require('path');

/**
 * A stand-in for Cloudflare D1 on top of node:sqlite (Node 22.5+), with the real
 * migrations applied: the SQL of the Workers version runs for real in the tests.
 * Returns null when node:sqlite is not available (the tests are then skipped).
 */
function fakeD1() {
  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); } catch { return null; }
  const sqlite = new DatabaseSync(':memory:');
  const dir = path.join(__dirname, '..', 'migrations');
  for (const f of fs.readdirSync(dir).sort()) sqlite.exec(fs.readFileSync(path.join(dir, f), 'utf8'));

  const prepare = sql => {
    const make = params => {
      // ?1 ?2 … are used once and in order: same as anonymous parameters.
      const run = () => sqlite.prepare(sql.replace(/\?\d+/g, '?'));
      return {
        bind: (...p) => make(p),
        all: async () => ({ results: run().all(...params).map(r => ({ ...r })) }),
        first: async () => { const r = run().get(...params); return r ? { ...r } : null; },
        run: async () => ({ meta: { changes: Number(run().run(...params).changes) } }),
      };
    };
    return make([]);
  };
  return { sqlite, prepare, batch: async stmts => { const out = []; for (const s of stmts) out.push(await s.all()); return out; } };
}

module.exports = { fakeD1 };
