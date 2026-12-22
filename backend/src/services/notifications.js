'use strict';

const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const { JsonStore } = require('./store');
const { sendPush } = require('./webpush');
const { getSchedule } = require('./schedule');
const { academicsFor } = require('./academics');
const revision = require('./revision');
const { store } = require('./store');

/**
 * Push subscriptions and notification settings, keyed by school e-mail:
 *   { subs: [{ endpoint, keys, createdAt, label }], prefs, sent: { key: ts }, plan: { at, sigs } }
 */
const pushStore = new JsonStore(path.join(config.dataDir, 'push.json'), 'push');

// todoDays: days before a task's due date when a reminder is sent (0 = the day itself).
const TODO_DAYS = [7, 3, 2, 1, 0];
const DEFAULT_PREFS = { courseBefore: 15, morning: true, deadlines: true, changes: true, edusign: true, todoDays: [3, 1] };
const TODO_HOUR = 9; // reminders go out from 9:00 (Paris), never at night
const MAX_SUBS = 5;
const TZ = 'Europe/Paris';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

function record(email) {
  const key = email.toLowerCase();
  const r = pushStore.get(key) || { subs: [], prefs: { ...DEFAULT_PREFS }, sent: {} };
  r.prefs = { ...DEFAULT_PREFS, ...r.prefs };
  r.sent ||= {};
  return r;
}

function save(email, r) {
  // Keep the record while there is a device OR a non-default setting (chosen before enabling a device).
  const customPrefs = JSON.stringify(r.prefs) !== JSON.stringify(DEFAULT_PREFS);
  pushStore.set(email.toLowerCase(), r.subs.length || customPrefs ? r : null);
}

function publicState(email) {
  const r = record(email);
  return {
    enabled: Boolean(config.vapid.publicKey && config.vapid.privateKey),
    publicKey: config.vapid.publicKey || null,
    devices: r.subs.map(s => ({ id: subId(s.endpoint), label: s.label || '', createdAt: s.createdAt })),
    prefs: r.prefs,
  };
}

const subId = endpoint => crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 12);

function subscribe(email, sub, label) {
  const r = record(email);
  r.subs = r.subs.filter(s => s.endpoint !== sub.endpoint);
  r.subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, createdAt: new Date().toISOString(), label });
  r.subs = r.subs.slice(-MAX_SUBS);
  save(email, r);
  return subId(sub.endpoint);
}

function unsubscribe(email, { endpoint, id }) {
  const r = record(email);
  r.subs = r.subs.filter(s => s.endpoint !== endpoint && subId(s.endpoint) !== id);
  save(email, r);
}

function setPrefs(email, prefs) {
  const r = record(email);
  const before = Number(prefs.courseBefore);
  r.prefs = {
    courseBefore: [0, 5, 10, 15, 30, 60].includes(before) ? before : r.prefs.courseBefore,
    morning: Boolean(prefs.morning),
    deadlines: Boolean(prefs.deadlines),
    changes: Boolean(prefs.changes),
    edusign: prefs.edusign === undefined ? r.prefs.edusign !== false : Boolean(prefs.edusign),
    todoDays: Array.isArray(prefs.todoDays)
      ? TODO_DAYS.filter(n => prefs.todoDays.map(Number).includes(n))
      : r.prefs.todoDays,
  };
  save(email, r);
  return r.prefs;
}

/** Sends a message to every device of a user; removes subscriptions that no longer exist. */
async function notifyUser(email, message, options) {
  if (!config.vapid.publicKey || !config.vapid.privateKey) return { sent: 0, failed: 0 };
  const r = record(email);
  let sent = 0;
  let failed = 0;
  const gone = new Set();
  for (const sub of r.subs) {
    try {
      const res = await sendPush(sub, message, config.vapid, options);
      if (res.ok) sent++;
      else failed++;
      if (res.gone) gone.add(sub.endpoint);
      if (!res.ok && !res.gone) console.warn(`[push] ${new URL(sub.endpoint).hostname} → ${res.status}`);
    } catch (err) {
      failed++;
      console.warn('[push] send failed:', err.message);
    }
  }
  if (gone.size) {
    // Read again: a device may have been added while the messages were being sent.
    const cur = record(email);
    cur.subs = cur.subs.filter(s => !gone.has(s.endpoint));
    save(email, cur);
  }
  return { sent, failed };
}

/* ---------------------------------------------------------------- planner */

function paris(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('fr-FR', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute, hm: `${p.hour}:${p.minute}` };
}

const hm = iso => paris(new Date(iso)).hm;
const cleanTitle = t => String(t || 'Cours').split('|').map(s => s.trim()).filter(Boolean)[0] || 'Cours';
const roomOf = e => e.room?.name || e.location || '';

function planHash(events) {
  const sig = events.map(e => `${e.start}|${e.end}|${cleanTitle(e.title)}|${e.location || ''}`).sort().join('\n');
  return crypto.createHash('sha256').update(sig).digest('hex').slice(0, 16);
}

/**
 * Did the timetable change since the last run? Only courses that start after now and
 * that both runs could see (the last run looked 14 days ahead) are compared.
 */
function planChange(prev, events, now) {
  const sig = e => `${e.start}|${e.end}|${cleanTitle(e.title)}|${e.location || ''}`;
  const upcoming = events.filter(e => new Date(e.start).getTime() > now);
  const until = (prev?.at || now) + 13 * 24 * HOUR;
  const common = list => list.filter(x => { const t = Date.parse(x.slice(0, x.indexOf('|'))); return t > now && t < until; }).sort().join('\n');
  const sigs = upcoming.map(sig);
  return { changed: Boolean(prev?.sigs) && common(prev.sigs) !== common(sigs), plan: { at: now, sigs }, hash: planHash(upcoming) };
}

/**
 * Decides which notifications are due for one user at `now`. Runs every
 * 5 minutes from the Workers cron trigger; `sent` keys make it idempotent.
 */
async function planFor(email, r, now) {
  const out = [];
  const { prefs, sent } = r;
  const user = { email, name: email, provider: 'local' };

  let schedule = null;
  try {
    schedule = await getSchedule({ user, session: null }, new Date(now - HOUR), new Date(now + 14 * 24 * HOUR));
  } catch (err) {
    console.warn('[notify] schedule failed:', err.message);
  }
  const events = schedule && schedule.source !== 'demo' ? schedule.events.filter(e => !e.allDay) : [];

  // 1. Course reminders, `courseBefore` minutes ahead (window of one cron period).
  if (prefs.courseBefore > 0) {
    for (const e of events) {
      const lead = new Date(e.start).getTime() - now;
      const key = `c:${e.start}:${cleanTitle(e.title)}`;
      if (lead > 0 && lead <= prefs.courseBefore * MIN + 2 * MIN && !sent[key]) {
        if (/jour f[ée]ri[ée]|semaine rattrapage/i.test(e.title)) continue;
        out.push({ key, urgency: 'high', ttl: Math.max(60, Math.round(lead / 1000)), message: {
          title: `${cleanTitle(e.title)} à ${hm(e.start)}`,
          body: [roomOf(e) && `Salle ${roomOf(e)}`, `dans ${Math.max(1, Math.round(lead / MIN))} min`].filter(Boolean).join(' · '),
          tag: `course-${e.start}`, url: '/#/schedule',
        } });
      }
    }
  }

  // 1b. « Signe ta présence » when a course starts (first 10 minutes).
  if (prefs.edusign !== false) {
    for (const e of events) {
      const since = now - new Date(e.start).getTime();
      const key = `s:${e.start}:${cleanTitle(e.title)}`;
      if (since >= -2 * MIN && since <= 10 * MIN && !sent[key]) {
        if (/jour f[ée]ri[ée]|semaine rattrapage|examen|partiel/i.test(e.title)) continue;
        out.push({ key, urgency: 'high', ttl: 15 * 60, message: {
          title: `Signe ta présence · ${cleanTitle(e.title)}`,
          body: 'Touche pour ouvrir Edusign (ou scanne le QR code projeté en cours).',
          tag: `sign-${e.start}`, url: config.edusignUrl || '/#/courses',
        } });
      }
    }
  }

  // 2. Morning summary at 7:00 (Paris), only on days with courses.
  const p = paris(new Date(now));
  if (prefs.morning && p.hour === 7 && !sent[`m:${p.day}`]) {
    const today = events.filter(e => paris(new Date(e.start)).day === p.day && !/jour f[ée]ri[ée]/i.test(e.title));
    if (today.length) {
      out.push({ key: `m:${p.day}`, message: {
        title: `Aujourd'hui : ${today.length} cours`,
        body: today.slice(0, 4).map(e => `${hm(e.start)} ${cleanTitle(e.title)}${roomOf(e) ? ` (${roomOf(e)})` : ''}`).join('\n'),
        tag: `morning-${p.day}`, url: '/#/',
      } });
    } else {
      sent[`m:${p.day}`] = now; // nothing to say today
    }
  }

  // 3. Deadlines: the day before (24 h) and 3 h before.
  if (prefs.deadlines) {
    for (const d of academicsFor(email)?.deadlines || []) {
      if (!d.due) continue;
      const left = new Date(d.due).getTime() - now;
      for (const [label, ahead] of [['24h', 24 * HOUR], ['3h', 3 * HOUR]]) {
        const key = `d:${d.id || d.title}:${label}`;
        if (left > 0 && left <= ahead && left > ahead - 6 * HOUR && !sent[key]) {
          out.push({ key, urgency: 'high', message: {
            title: `Échéance ${label === '24h' ? 'demain' : 'dans 3 h'} : ${d.title}`,
            body: `${d.course ? `${d.course} · ` : ''}à rendre ${new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, weekday: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(d.due))}`,
            tag: `deadline-${d.id || d.title}`, url: '/#/studies',
          } });
          break;
        }
      }
    }
  }

  // 3b. Personal tasks (« Mes tâches ») with a due date: N days before, as the student chose
  //     in Settings (default 3 days and the day before). Sent from 9:00 to 21:00 Paris, once.
  const todoDays = Array.isArray(prefs.todoDays) ? prefs.todoDays : DEFAULT_PREFS.todoDays;
  if (todoDays.length && p.hour >= TODO_HOUR && p.hour < 21) {
    const dayMs = d => Date.parse(`${d}T00:00:00Z`);
    const open = (store.get(email)?.todos || []).filter(x => !x.done && typeof x.due === 'string' && /^\d{4}-\d{2}-\d{2}/.test(x.due));
    let count = 0;
    for (const x of open) {
      const left = Math.round((dayMs(x.due.slice(0, 10)) - dayMs(p.day)) / (24 * HOUR));
      if (!todoDays.includes(left)) continue;
      const key = `t:${x.id}:${x.due.slice(0, 10)}:${left}`;
      if (sent[key] || count >= 5) continue;
      count++;
      out.push({ key, message: {
        title: `${left === 0 ? 'Aujourd’hui' : left === 1 ? 'Demain' : `Dans ${left} jours`} : ${x.title}`,
        body: left === 0 ? 'Cette tâche est à faire aujourd’hui.' : `À faire pour le ${new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(dayMs(x.due.slice(0, 10))))}.`,
        tag: `todo-${x.id}`, url: '/#/',
      } });
    }
  }

  // 4. Daily revision reminder, at the hour the student chose, only if cards are waiting
  //    and today's session is not done yet (set in « Réviser »).
  const rev = revision.reminderDue(email, p.hour, now);
  if (rev && !sent[`r:${p.day}`]) out.push({ key: `r:${p.day}`, message: rev });

  // 5. Timetable changes (live iCal sources only; a snapshot never changes).
  //    Only the period seen by both runs is compared: a course that ends, or a new day
  //    entering the 14-day window, is not a change (it used to send an alert each time).
  if (schedule && ['ics', 'school-ics', 'outlook'].includes(schedule.source)) {
    const { changed, plan, hash } = planChange(r.plan, events, now);
    r.plan = plan;
    delete r.planHash;
    if (changed && prefs.changes) {
      out.push({ key: `p:${hash}`, message: {
        title: 'Ton emploi du temps a changé',
        body: 'Un cours des deux prochaines semaines a été ajouté, déplacé ou supprimé.',
        tag: 'plan-change', url: '/#/schedule',
      } });
    }
  }
  return out;
}

/** Cron: tells the admins (ADMIN_EMAILS) about new ratings and messages, one push per run. */
async function announceFeedback() {
  const items = await require('./feedback').takeUnnotified();
  if (!items.length || !config.adminEmails.length) return 0;
  const ratings = items.filter(i => i.kind === 'rating');
  const msgs = items.length - ratings.length;
  const parts = [];
  if (msgs) parts.push(`${msgs} message${msgs > 1 ? 's' : ''}`);
  if (ratings.length) parts.push(`${ratings.length} avis (moyenne ${(ratings.reduce((s, r) => s + r.rating, 0) / ratings.length).toFixed(1).replace('.', ',')}/5)`);
  const first = items.find(i => i.message)?.message || '';
  const message = { title: `Retours : ${parts.join(' et ')}`, body: first.slice(0, 120) || 'Voir avec npm run retours.', tag: 'hub-feedback', url: '/#/settings' };
  let sent = 0;
  for (const email of config.adminEmails) sent += (await notifyUser(email, message, { urgency: 'normal', ttl: 24 * 3600, topic: 'hub-feedback' })).sent;
  return sent;
}

/** Cron: tells each student that the team answered his message. */
async function announceReplies() {
  const items = await require('./feedback').takeUnnotifiedReplies();
  let sent = 0;
  for (const it of items) {
    const message = { title: 'L’équipe du Hub t’a répondu', body: String(it.reply).slice(0, 140), tag: `hub-reply-${it.id}`, url: '/#/settings#mes-messages' };
    sent += (await notifyUser(it.email, message, { urgency: 'normal', ttl: 3 * 24 * 3600, topic: 'hub-reply' })).sent;
  }
  return sent;
}

/** Plans and sends what is due for one student; returns the number of messages sent. */
async function runForUser(email, now) {
  const work = { ...record(email) };
  if (!work.subs.length) return 0;
  work.sent = { ...work.sent };
  let total = 0;
  for (const n of await planFor(email, work, now)) {
    const res = await notifyUser(email, n.message, { urgency: n.urgency || 'normal', ttl: n.ttl || 4 * 3600, topic: n.message.tag });
    if (res.sent) { work.sent[n.key] = now; total += res.sent; }
  }
  // Read again before saving: the student may have changed his devices or settings meanwhile.
  // Only what the cron owns (sent, plan) is written.
  const cur = record(email);
  cur.sent = Object.fromEntries(Object.entries({ ...cur.sent, ...work.sent }).filter(([, ts]) => now - ts <= 7 * 24 * HOUR));
  if (work.plan) cur.plan = work.plan;
  delete cur.planHash;
  save(email, cur);
  return total;
}

/** Cron entry point: plans and sends every due notification. */
async function runNotifications(now = Date.now()) {
  if (!config.vapid.publicKey || !config.vapid.privateKey) return { users: 0, sent: 0 };
  let total = await announceFeedback().catch(err => { console.warn('[feedback] announce:', err.message); return 0; });
  total += await announceReplies().catch(err => { console.warn('[feedback] replies:', err.message); return 0; });
  const users = Object.keys(pushStore.data.users);
  let failed = 0;
  for (const email of users) {
    // One student's bad data must not deprive the others of their reminders.
    try { total += await runForUser(email, now); } catch (err) { failed++; console.error('[notify] student skipped:', err.message); }
  }
  return { users: users.length, sent: total, failed };
}

module.exports = { pushStore, publicState, subscribe, unsubscribe, setPrefs, notifyUser, runNotifications, planFor, planChange, DEFAULT_PREFS, TODO_DAYS };
