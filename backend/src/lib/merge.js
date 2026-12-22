'use strict';

/**
 * Three-way merge of one student's JSON row, used when two Worker instances
 * changed it at the same time (services/store.js).
 *   base   = what this instance read;  local = its version;  remote = what D1 holds now.
 * A side that did not touch a field gives way to the one that did; lists of items
 * (tasks, bookings, applications, devices…) are merged item by item. When both
 * sides changed the same simple value, the local (last) one wins.
 */
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Lists of plain words that only ever grow: merged as sets. */
const SETS = new Set(['days', 'retired']);

/** What identifies an item in a list, or null. */
function idOf(x) {
  if (!isObject(x)) return null;
  if (x.id !== undefined) return `id:${x.id}`;
  if (x.endpoint !== undefined) return `endpoint:${x.endpoint}`;
  if (x.cardId !== undefined) return `card:${x.cardId}:${x.at}`;
  return null;
}
const allIdentified = lists => lists.every(l => l.every(x => idOf(x) !== null));

function mergeLists(base, local, remote) {
  const B = new Map(base.map(x => [idOf(x), x]));
  const L = new Map(local.map(x => [idOf(x), x]));
  const R = new Map(remote.map(x => [idOf(x), x]));
  const out = [];
  for (const [id, l] of L) {
    if (R.has(id)) out.push(merge(B.get(id), l, R.get(id)));
    else if (!B.has(id) || !same(l, B.get(id))) out.push(l); // new here, or changed here and removed there
  }
  // Items only the other instance has: added there → kept; removed here → stay removed.
  const added = [...R].filter(([id]) => !L.has(id) && !B.has(id)).map(([, r]) => r);
  const inFront = remote.length > 0 && added.includes(remote[0]); // newest-first lists stay newest-first
  return inFront ? [...added, ...out] : [...out, ...added];
}

function mergeSets(base, local, remote) {
  const gone = new Set(base.filter(x => !local.includes(x) || !remote.includes(x)));
  return [...new Set([...remote, ...local])].filter(x => !gone.has(x));
}

function merge(base, local, remote, field = '') {
  if (same(local, base)) return remote;
  if (same(remote, base) || same(local, remote)) return local;
  // One side removed the value while the other changed it: removed, except new list items.
  if (local === undefined) local = Array.isArray(remote) ? [] : undefined;
  if (remote === undefined) remote = Array.isArray(local) ? [] : undefined;
  if (local === undefined || remote === undefined) return undefined;

  if (isObject(local) && isObject(remote)) {
    const b = isObject(base) ? base : {};
    const out = {};
    for (const k of new Set([...Object.keys(remote), ...Object.keys(local)])) {
      const v = merge(b[k], local[k], remote[k], k);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  if (Array.isArray(local) && Array.isArray(remote)) {
    const b = Array.isArray(base) ? base : [];
    if (SETS.has(field)) return mergeSets(b, local, remote);
    if (allIdentified([b, local, remote])) return mergeLists(b, local, remote);
  }
  return local;
}

module.exports = { merge, same };
