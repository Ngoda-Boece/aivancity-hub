'use strict';

/**
 * Usage measurement of the Hub, to improve the product.
 *  - Students are pseudonymous: uid = HMAC(address), never the address, never
 *    any content (no message, note, task or search text).
 *  - Each student can turn it off and delete his data (Paramètres › Mesure d'usage).
 *  - Workers: D1 table usage_events (migration 0009); Node: DATA_DIR/usage.jsonl.
 *  - Kept 180 days (cron).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

const KEEP_DAYS = 180;
const NAME = /^[a-z][a-z0-9_.]{1,40}$/;
const VIEW = /^[a-z][a-z0-9_-]{0,30}$/;
const db = () => globalThis.__HUB_ENV?.DB || null;
const file = () => path.join(config.dataDir, 'usage.jsonl');

const uidOf = email => crypto.createHmac('sha256', `usage:${config.analyticsSalt || config.jwtSecret}`).update(String(email).toLowerCase()).digest('hex').slice(0, 16);

function parisParts(ts) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' })
    .formatToParts(new Date(ts)).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, wday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}

/** Only short words and numbers: no free text can reach the table. */
function cleanProps(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(raw).slice(0, 6)) {
    if (!/^[a-z][a-zA-Z0-9_]{0,20}$/.test(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.round(v * 100) / 100;
    else if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string' && /^[\w./:-]{0,40}$/.test(v)) out[k] = v;
  }
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

function cleanDevice(d) {
  const kind = d?.mobile ? 'mobile' : 'desktop';
  const mode = d?.standalone ? 'app' : 'web';
  return `${kind}|${mode}`;
}

async function record(email, events, device, now = Date.now()) {
  const uid = uidOf(email);
  const dev = cleanDevice(device);
  const rows = [];
  for (const e of events.slice(0, 60)) {
    if (!NAME.test(String(e?.name || ''))) continue;
    const ts = Math.min(Math.max(Number(e.ts) || now, now - 7 * 86400000), now); // no future, no very old
    const sid = /^[\w-]{6,40}$/.test(String(e.sid || '')) ? e.sid : 'nosession';
    rows.push({ ts, ...parisParts(ts), uid, sid, name: e.name, view: VIEW.test(String(e.view || '')) ? e.view : null, props: cleanProps(e.props), device: dev });
  }
  if (!rows.length) return 0;
  const d1 = db();
  if (d1) {
    await d1.batch(rows.map(r => d1.prepare('INSERT INTO usage_events (ts, day, hour, wday, uid, sid, name, view, props, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(r.ts, r.day, r.hour, r.wday, r.uid, r.sid, r.name, r.view, r.props, r.device)));
  } else {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.appendFileSync(file(), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  }
  return rows.length;
}

async function rowsSince(since) {
  const d1 = db();
  if (d1) {
    const { results } = await d1.prepare('SELECT ts, day, hour, wday, uid, sid, name, view, props, device FROM usage_events WHERE ts >= ? ORDER BY ts LIMIT 200000').bind(since).all();
    return results;
  }
  try {
    return fs.readFileSync(file(), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => r.ts >= since);
  } catch { return []; }
}

async function forget(email) {
  const uid = uidOf(email);
  const d1 = db();
  if (d1) return (await d1.prepare('DELETE FROM usage_events WHERE uid = ?').bind(uid).run()).meta?.changes || 0;
  try {
    const all = fs.readFileSync(file(), 'utf8').split('\n').filter(Boolean);
    const kept = all.filter(l => JSON.parse(l).uid !== uid);
    fs.writeFileSync(file(), kept.length ? `${kept.join('\n')}\n` : '');
    return all.length - kept.length;
  } catch { return 0; }
}

async function purge(now = Date.now()) {
  const d1 = db();
  if (d1) await d1.prepare('DELETE FROM usage_events WHERE ts < ?').bind(now - KEEP_DAYS * 86400000).run();
}

module.exports = { record, rowsSince, forget, purge, uidOf, parisParts, KEEP_DAYS };
