'use strict';

// Which push notifications are due, at a given time, from a timetable + deadlines.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-notif-'));
process.env.JWT_SECRET = 'z'.repeat(40);

const ICS = [
  'BEGIN:VCALENDAR', 'VERSION:2.0',
  'BEGIN:VEVENT', 'UID:1', 'DTSTART;TZID=Europe/Paris:20261201T090000', 'DTEND;TZID=Europe/Paris:20261201T110000',
  'SUMMARY:Data Governance | Cours | KOUAKOU-KAN Stéphane', 'LOCATION:106 - VECTOR (H)', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:2', 'DTSTART;TZID=Europe/Paris:20261201T111500', 'DTEND;TZID=Europe/Paris:20261201T131500',
  'SUMMARY:MLOps | Cours | ESTIVAL Josselin', 'LOCATION:104 - Quantum', 'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const { academics } = require('../src/services/academics');
const { planFor } = require('../src/services/notifications');
const EMAIL = 'jean.dupont@aivancity.education';
academics.set(EMAIL, {
  icsSnapshot: ICS,
  deadlines: [{ id: 'velo', title: 'Devoir VéloCité', course: 'MLOps', due: '2026-12-06T22:59:00Z' }],
});
const fresh = () => ({ subs: [{}], prefs: { courseBefore: 15, morning: true, deadlines: true, changes: true }, sent: {} });

test('course reminder 15 min before, with clean title and room', async () => {
  const due = await planFor(EMAIL, fresh(), Date.parse('2026-12-01T07:46:00Z')); // 08:46 Paris
  const c = due.find(n => n.key.startsWith('c:'));
  assert.ok(c, 'reminder expected');
  assert.equal(c.message.title, 'Data Governance à 09:00');
  assert.match(c.message.body, /106/);
  assert.equal((await planFor(EMAIL, fresh(), Date.parse('2026-12-01T07:20:00Z'))).filter(n => n.key.startsWith('c:')).length, 0, 'too early');
});

test('Edusign: « signe ta présence » when the course starts, once, and can be turned off', async () => {
  const r = fresh();
  const at = await planFor(EMAIL, r, Date.parse('2026-12-01T08:03:00Z')); // 09:03 Paris, Data Governance started at 09:00
  const s = at.find(n => n.key.startsWith('s:'));
  assert.ok(s, 'reminder expected');
  assert.equal(s.message.title, 'Signe ta présence · Data Governance');
  assert.match(s.message.body, /Edusign/);
  assert.equal(s.message.url, 'https://edusign.app/student/login', 'opens Edusign directly');
  r.sent[s.key] = Date.now();
  assert.equal((await planFor(EMAIL, r, Date.parse('2026-12-01T08:06:00Z'))).filter(n => n.key.startsWith('s:')).length, 0, 'not twice');
  assert.equal((await planFor(EMAIL, fresh(), Date.parse('2026-12-01T08:25:00Z'))).filter(n => n.key.startsWith('s:')).length, 0, 'too late');
  const off = { ...fresh(), prefs: { ...fresh().prefs, edusign: false } };
  assert.equal((await planFor(EMAIL, off, Date.parse('2026-12-01T08:03:00Z'))).filter(n => n.key.startsWith('s:')).length, 0, 'turned off');
});

test('morning summary at 7:00 Paris lists the day', async () => {
  const due = await planFor(EMAIL, fresh(), Date.parse('2026-12-01T06:02:00Z')); // 07:02 Paris
  const m = due.find(n => n.key.startsWith('m:'));
  assert.equal(m.message.title, "Aujourd'hui : 2 cours");
  assert.match(m.message.body, /09:00 Data Governance/);
  assert.match(m.message.body, /11:15 MLOps/);
});

test('deadline reminders the day before and 3 h before, once each', async () => {
  const r = fresh();
  const day = await planFor(EMAIL, r, Date.parse('2026-12-05T23:30:00Z'));
  const d = day.find(n => n.key.startsWith('d:'));
  assert.match(d.message.title, /demain : Devoir VéloCité/);
  r.sent[d.key] = Date.now();
  assert.equal((await planFor(EMAIL, r, Date.parse('2026-12-05T23:35:00Z'))).filter(n => n.key.startsWith('d:')).length, 0, 'not twice');
  const h3 = await planFor(EMAIL, r, Date.parse('2026-12-06T20:30:00Z'));
  assert.match(h3.find(n => n.key.startsWith('d:')).message.title, /dans 3 h/);
});

test('settings chosen before enabling a device are kept', () => {
  const { setPrefs, publicState } = require('../src/services/notifications');
  setPrefs('marie.curie@aivancity.education', { courseBefore: 30, morning: false, deadlines: true, changes: false });
  const s = publicState('marie.curie@aivancity.education');
  assert.equal(s.prefs.courseBefore, 30);
  assert.equal(s.prefs.morning, false);
});

test('already-sent reminders are not repeated', async () => {
  const r = fresh();
  const first = await planFor(EMAIL, r, Date.parse('2026-12-01T07:46:00Z'));
  for (const n of first) r.sent[n.key] = 1;
  assert.equal((await planFor(EMAIL, r, Date.parse('2026-12-01T07:50:00Z'))).filter(n => n.key.startsWith('c:')).length, 0);
});

test('timetable: a course ending or a new day entering the window is not a change', () => {
  const { planChange } = require('../src/services/notifications');
  const ev = (start, end, title, location = '') => ({ start, end, title, location });
  const dg = ev('2026-12-01T08:00:00Z', '2026-12-01T10:00:00Z', 'Data Governance');
  const ml = ev('2026-12-01T13:15:00Z', '2026-12-01T15:15:00Z', 'Practical ML', '109');
  const far = ev('2026-12-15T08:00:00Z', '2026-12-15T10:00:00Z', 'MLOps');
  const t0 = Date.parse('2026-12-01T07:00:00Z');
  const first = planChange(null, [dg, ml], t0);
  assert.equal(first.changed, false, 'first run never alerts');
  // 4 h later: Data Governance is over and a course 14 days ahead appeared → no alert.
  const later = planChange(first.plan, [ml, far], Date.parse('2026-12-01T11:00:00Z'));
  assert.equal(later.changed, false);
  // The room of a coming course changes → alert.
  const moved = planChange(later.plan, [{ ...ml, location: '104' }, far], Date.parse('2026-12-01T11:05:00Z'));
  assert.equal(moved.changed, true);
  // A coming course is removed → alert.
  assert.equal(planChange(moved.plan, [far], Date.parse('2026-12-01T11:10:00Z')).changed, true);
});

test('task reminders: chosen days before the due date, from 9:00 Paris, once', async () => {
  const { store } = require('../src/services/store');
  const { setPrefs } = require('../src/services/notifications');
  const who = 'lea.martin@aivancity.education';
  store.set(who, { todos: [
    { id: 'task-rapport-1', title: 'Rapport de stage', due: '2026-12-10', done: false },
    { id: 'task-fini-0001', title: 'Déjà fait', due: '2026-12-10', done: true },
    { id: 'task-sansdate1', title: 'Sans date', due: null, done: false },
  ] });
  const r = { subs: [{}], prefs: { courseBefore: 0, morning: false, deadlines: false, changes: false, edusign: false, todoDays: [3, 1] }, sent: {} };
  assert.equal((await planFor(who, r, Date.parse('2026-12-07T06:30:00Z'))).filter(n => n.key.startsWith('t:')).length, 0, 'not before 9:00');
  const j3 = (await planFor(who, r, Date.parse('2026-12-07T08:10:00Z'))).filter(n => n.key.startsWith('t:')); // 09:10 Paris
  assert.equal(j3.length, 1, 'only the open task with a date');
  assert.equal(j3[0].message.title, 'Dans 3 jours : Rapport de stage');
  r.sent[j3[0].key] = Date.now();
  assert.equal((await planFor(who, r, Date.parse('2026-12-07T10:00:00Z'))).filter(n => n.key.startsWith('t:')).length, 0, 'not twice');
  assert.equal((await planFor(who, r, Date.parse('2026-12-08T08:10:00Z'))).filter(n => n.key.startsWith('t:')).length, 0, '2 days before not chosen');
  const j1 = (await planFor(who, r, Date.parse('2026-12-09T08:10:00Z'))).filter(n => n.key.startsWith('t:'));
  assert.equal(j1[0].message.title, 'Demain : Rapport de stage');
  const none = { ...r, prefs: { ...r.prefs, todoDays: [] }, sent: {} };
  assert.equal((await planFor(who, none, Date.parse('2026-12-09T08:10:00Z'))).filter(n => n.key.startsWith('t:')).length, 0, 'turned off');
  // Settings: only allowed values are kept; an old client without todoDays keeps the choice.
  assert.deepEqual(setPrefs(who, { courseBefore: 15, todoDays: [0, 3, 99, '7'] }).todoDays, [7, 3, 0]);
  assert.deepEqual(setPrefs(who, { courseBefore: 15 }).todoDays, [7, 3, 0]);
});
