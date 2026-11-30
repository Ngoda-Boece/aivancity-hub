'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-rev-'));
process.env.JWT_SECRET = 'x'.repeat(40);
const rev = require('../src/services/revision');

const EMAIL = 'ngoda.boece@aivancity.education';
const card = (id, session) => ({ id, session, type: 'vrai_faux', question: 'q', reponse: true, explication: 'e', source: { document: 'S', page: 1 }, statut: 'active' });
const DAY = 864e5;
const T0 = Date.parse('2026-12-01T10:00:00+01:00');

test('streak counts consecutive days and survives until the day is over', () => {
  assert.equal(rev.streak(['2026-11-28', '2026-11-29', '2026-11-30'], '2026-11-30'), 3);
  assert.equal(rev.streak(['2026-11-28', '2026-11-29'], '2026-11-30'), 2, 'today not done yet: still counted');
  assert.equal(rev.streak(['2026-11-27'], '2026-11-30'), 0);
});

test('Leitner: new cards in course order, missed card tomorrow, known card later', () => {
  rev.importDeck(EMAIL, 'mlops', 'MLOps', [card('mlops-m02-001', 'M02'), card('mlops-m01-001', 'M01'), card('mlops-m01-002', 'M01')]);
  let s = rev.session(EMAIL, { size: 10 }, T0);
  assert.deepEqual(s.map(c => c.id), ['mlops-m01-001', 'mlops-m01-002', 'mlops-m02-001']);
  rev.answer(EMAIL, [{ cardId: 'mlops-m01-001', correct: true, at: T0 }, { cardId: 'mlops-m01-002', correct: false, at: T0 + 1000 }], T0 + 2000);
  // Same day: nothing due, only the unseen card remains.
  assert.deepEqual(rev.session(EMAIL, {}, T0 + 3000).map(c => c.id), ['mlops-m02-001']);
  // Next day: the missed card is due (box 1 = 1 day); the known one (box 1 → 1 day too on first success).
  s = rev.session(EMAIL, {}, T0 + DAY);
  assert.ok(s.some(c => c.id === 'mlops-m01-002'));
  const sum = rev.summary(EMAIL, T0);
  assert.equal(sum.streak, 1);
  assert.equal(sum.doneToday, true);
});

test('answers are idempotent (an offline batch sent twice counts once)', () => {
  const batch = [{ cardId: 'mlops-m02-001', correct: true, at: T0 + 5000 }];
  assert.equal(rev.answer(EMAIL, batch, T0 + 6000), 1);
  assert.equal(rev.answer(EMAIL, batch, T0 + 7000), 0);
  assert.equal(rev.answer(EMAIL, [{ cardId: 'unknown-card', correct: true, at: T0 }], T0), 0);
});

test('boxes climb to 5 with spaced intervals; a miss sends back to box 1', () => {
  const id = 'mlops-m01-001';
  let t = T0 + 2 * DAY;
  for (let i = 0; i < 6; i++) { rev.answer(EMAIL, [{ cardId: id, correct: true, at: t }], t); t += 70 * DAY; }
  const st = rev.revStore.get(EMAIL).cards[id];
  assert.equal(st.box, 5);
  rev.answer(EMAIL, [{ cardId: id, correct: false, at: t }], t);
  assert.equal(rev.revStore.get(EMAIL).cards[id].box, 1);
  assert.equal(rev.revStore.get(EMAIL).cards[id].due, rev.addDays(rev.dayKey(t), 1));
});

test('reporting an error retires the card for this student only', () => {
  rev.report(EMAIL, 'mlops-m02-001', 'La réponse est ambiguë');
  assert.ok(!rev.session(EMAIL, { size: 20 }, T0 + 400 * DAY).some(c => c.id === 'mlops-m02-001'));
  assert.equal(rev.revStore.get(EMAIL).reports.at(-1).note, 'La réponse est ambiguë');
});

test('reminder: only at the chosen hour, only if something waits and today is not done', () => {
  rev.setReminder(EMAIL, { enabled: true, hour: 19 });
  const later = T0 + 500 * DAY;
  assert.ok(rev.reminderDue(EMAIL, 19, later));
  assert.equal(rev.reminderDue(EMAIL, 18, later), null);
  rev.setReminder(EMAIL, { enabled: false, hour: 19 });
  assert.equal(rev.reminderDue(EMAIL, 19, later), null);
  assert.equal(rev.setReminder(EMAIL, { enabled: true, hour: 3 }).hour, 19, 'night hours refused');
});

test('a session alternates card types instead of chaining one type', () => {
  const E2 = 'autre.etudiant@aivancity.education';
  const mk = (id, type) => ({ ...card(id, 'M01'), type });
  rev.importDeck(E2, 'd', 'D', [mk('d-m01-001', 'qcm'), mk('d-m01-002', 'qcm'), mk('d-m01-003', 'qcm'), mk('d-m01-004', 'vrai_faux'), mk('d-m01-005', 'trous')]);
  assert.deepEqual(rev.session(E2, {}, T0).map(c => c.type).slice(0, 4), ['qcm', 'vrai_faux', 'trous', 'qcm']);
});
