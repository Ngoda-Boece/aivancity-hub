'use strict';

/**
 * Daily copy of the kv table into kv_backup, inside D1, with rotation.
 * Run by the Workers cron once a day. Restoring a day:
 *   npm run restore -- --day 2026-11-30 [--remote]
 */
const KEEP_DAYS = 7;

async function dailyBackup(db, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const oldest = new Date(now.getTime() - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  const done = await db.prepare('SELECT COUNT(*) AS n FROM kv_backup WHERE day = ?').bind(day).first();
  if (done?.n) return { day, skipped: true };
  await db.batch([
    db.prepare('INSERT INTO kv_backup (day, ns, key, value, updated) SELECT ?, ns, key, value, updated FROM kv').bind(day),
    db.prepare('DELETE FROM kv_backup WHERE day < ?').bind(oldest),
  ]);
  const rows = await db.prepare('SELECT COUNT(*) AS n FROM kv_backup WHERE day = ?').bind(day).first();
  return { day, rows: rows?.n || 0 };
}

module.exports = { dailyBackup, KEEP_DAYS };
