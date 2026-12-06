'use strict';

/**
 * Work that must finish after the response is sent (e.g. an e-mail whose sending
 * time would otherwise tell whether an account exists).
 *  - Node.js: the promise simply keeps running;
 *  - Workers: worker.mjs passes drain() to ctx.waitUntil, so the isolate stays
 *    alive until every pending task is done.
 * Failures are only logged.
 */
const pending = new Set();

function background(task, label = 'background') {
  const p = Promise.resolve()
    .then(task)
    .catch(err => console.error(`[${label}]`, err?.message || err))
    .finally(() => pending.delete(p));
  pending.add(p);
  return p;
}

const drain = () => Promise.all([...pending]);

module.exports = { background, drain };
