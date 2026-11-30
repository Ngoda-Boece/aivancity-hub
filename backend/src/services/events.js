'use strict';

/**
 * Campus events shown in Vie étudiante, on the home screen and to Boece.
 *  - Workers: D1 table `events` (migration 0007), filled by `npm run import:events`.
 *  - Node.js: DATA_DIR/events.json (same format), if present.
 * When there is no real event yet, the demo ones are used and labelled as such.
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { demoEvents } = require('../data/demo');

const db = () => globalThis.__HUB_ENV?.DB || null;

async function realEvents() {
  const d1 = db();
  if (d1) {
    const { results } = await d1.prepare('SELECT id, title, start, end, all_day AS allDay, location, description, tag, organizer, url, source FROM events ORDER BY start').all();
    return results.map(e => ({ ...e, allDay: Boolean(e.allDay) }));
  }
  try {
    const list = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'events.json'), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

/** { events, demo }: upcoming (or ongoing) events, oldest first. */
async function upcomingEvents(now = Date.now()) {
  let real = [];
  try { real = await realEvents(); } catch (err) { console.warn('[events]', err.message); }
  const source = real.length ? real : demoEvents();
  const events = source
    .filter(e => new Date(e.end || e.start).getTime() >= now)
    .sort((a, b) => String(a.start).localeCompare(String(b.start)));
  return { events, demo: !real.length };
}

module.exports = { upcomingEvents };
