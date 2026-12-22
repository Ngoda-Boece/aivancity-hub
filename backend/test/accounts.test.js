'use strict';

// Sign-in safety: lockout per source, sign-up confirmed by e-mail, accounts created again.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const INVITE = 'HUB-TEST-1234';
const PW = 'mot de passe 42';
let base;
let server;
let config;

// An AI provider that accepts the request and never answers.
const mute = http.createServer(req => req.resume());

test.before(async () => {
  await new Promise(r => mute.listen(0, r));
  Object.assign(process.env, {
    NODE_ENV: 'test', JWT_SECRET: 'a'.repeat(40), INVITE_CODES: INVITE, TRUST_PROXY: 'true', SMTP_HOST: '',
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ah-acc-')), BOOKING_RECIPIENT: '',
    MISTRAL_API_KEY: 'test', AI_SILENCE_MS: '200', MISTRAL_API_URL: `http://127.0.0.1:${mute.address().port}/`,
  });
  config = require('../src/config');
  server = require('../src/app').createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => { server?.close(); mute.closeAllConnections(); mute.close(); });

const call = (method, p, body, { cookie = '', ip = '10.0.0.1' } = {}) => fetch(base + p, {
  method, body: body && JSON.stringify(body),
  headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'aivancity-hub', Cookie: cookie, 'X-Forwarded-For': ip },
});
const cookies = r => r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
const only = (all, name) => all.split('; ').find(c => c.startsWith(`${name}=`));

test('5 wrong passwords block where they were typed, not the student', async () => {
  const email = 'marie.dupont@aivancity.education';
  const created = await call('POST', '/auth/login', { email, password: PW, invite: INVITE }, { ip: '10.0.0.1' });
  assert.equal(created.status, 200);
  const device = only(cookies(created), 'ah_device');
  assert.ok(device);

  const wrong = i => call('POST', '/auth/login', { email, password: `mauvais mdp ${i}` }, { ip: '10.9.9.9' });
  for (let i = 0; i < 5; i++) assert.equal((await wrong(i)).status, 401);
  assert.equal((await wrong(6)).status, 429, 'the source of the attempts is blocked');
  // Another network, or the same network from the student's own device: still open.
  assert.equal((await call('POST', '/auth/login', { email, password: PW }, { ip: '10.0.0.2' })).status, 200);
  assert.equal((await call('POST', '/auth/login', { email, password: PW }, { ip: '10.9.9.9', cookie: device })).status, 200);

  // The device cookie is not a session, and is worth nothing for another address.
  const session = await (await call('GET', '/auth/session', null, { cookie: device.replace('ah_device', 'ah_session') })).json();
  assert.equal(session.user, null);
});

test('guessing spread over many addresses is blocked too, except on the student’s device', async () => {
  const email = 'paul.martin@aivancity.education';
  const device = only(cookies(await call('POST', '/auth/login', { email, password: PW, invite: INVITE })), 'ah_device');
  const counters = require('../src/services/counters');
  for (let i = 0; i < 50; i++) await counters.hit(`fail:${email}`, 15 * 60 * 1000);
  assert.equal((await call('POST', '/auth/login', { email, password: PW }, { ip: '10.0.0.77' })).status, 429);
  assert.equal((await call('POST', '/auth/login', { email, password: PW }, { ip: '10.0.0.77', cookie: device })).status, 200);
});

test('an account removed then created again: the sessions of the first owner are dead', async () => {
  const accounts = require('../src/services/accounts');
  const email = 'lea.roux@aivancity.education';
  const intruder = only(cookies(await call('POST', '/auth/login', { email, password: 'mot de passe intrus', invite: INVITE })), 'ah_session');
  assert.equal((await call('GET', '/me', null, { cookie: intruder })).status, 200);
  accounts.remove(email);
  await new Promise(r => setTimeout(r, 1100)); // versions are in seconds
  assert.equal((await call('POST', '/auth/login', { email, password: PW, invite: INVITE })).status, 200);
  assert.equal((await call('GET', '/me', null, { cookie: intruder })).status, 401);
});

test('REQUIRE_EMAIL_VERIFICATION: an invitation code is no longer enough to take an address', async () => {
  const { outbox } = require('../src/services/mail');
  const { drain } = require('../src/lib/background');
  const email = 'jean.petit@aivancity.education';
  config.requireEmailVerification = true;
  try {
    const r = await call('POST', '/auth/login', { email, password: 'mot de passe intrus', invite: INVITE }, { ip: '10.0.0.5' });
    assert.equal(r.status, 202);
    assert.deepEqual(await r.json(), { user: null, verify: true });
    assert.equal(r.headers.get('set-cookie'), null, 'no session');
    assert.equal(require('../src/services/accounts').accounts.get(email), null, 'no account');
    await drain();
    assert.equal(outbox.at(-1).to, email);
    const token = /password\?t=([\w-]{43})/.exec(outbox.at(-1).text)[1];

    // The owner of the mailbox opens the link and chooses the password.
    const done = await call('POST', '/auth/reset', { token, password: PW }, { ip: '10.0.0.5' });
    assert.deepEqual(await done.json(), { ok: true, created: true });
    assert.equal((await call('POST', '/auth/reset', { token, password: 'encore un autre' }, { ip: '10.0.0.5' })).status, 400, 'single use');
    assert.equal((await call('POST', '/auth/login', { email, password: 'mot de passe intrus' }, { ip: '10.0.0.5' })).status, 401);
    assert.equal((await call('POST', '/auth/login', { email, password: PW }, { ip: '10.0.0.5' })).status, 200);
    // A wrong code is still refused, without any e-mail.
    const before = outbox.length;
    assert.equal((await call('POST', '/auth/login', { email: 'zoe.blanc@aivancity.education', password: PW, invite: 'FAUX' }, { ip: '10.0.0.5' })).status, 401);
    await drain();
    assert.equal(outbox.length, before);
  } finally { config.requireEmailVerification = false; }
});

test('impossible dates, too many open tasks, booking without recipient, silent AI', async () => {
  const cookie = cookies(await call('POST', '/auth/login', { email: 'marie.dupont@aivancity.education', password: PW }, { ip: '10.0.0.6' }));
  const me = (m, p, b) => call(m, p, b, { cookie });
  assert.equal((await me('POST', '/me/todos', { id: 'tache-001', title: 'x', due: '2027-02-31' })).status, 400);
  assert.equal((await me('POST', '/me/todos', { id: 'tache-001', title: 'x', due: '2028-02-29' })).status, 201);

  const many = Array.from({ length: 99 }, (_, i) => ({ id: `tache-1${String(i).padStart(2, '0')}`, title: `t${i}` }));
  assert.equal((await me('POST', '/me/todos', { items: many })).status, 201);
  assert.equal((await me('POST', '/me/todos', { id: 'tache-999', title: 'de trop' })).status, 400);
  const { todos } = await (await me('GET', '/me/todos')).json();
  assert.equal(todos.length, 100, 'no open task was dropped');
  assert.ok(todos.some(x => x.id === 'tache-001'));

  const b = await (await me('POST', '/bookings', { room: '105', date: '2099-03-02', start: '10:00', end: '12:00' })).json();
  assert.equal(b.booking.status, 'draft');
  assert.match(b.mailto, /^mailto:\?subject=/);

  const chat = await me('POST', '/chat', { botId: 'boece', messages: [{ role: 'user', content: 'Salut' }] });
  assert.equal(chat.status, 504);
  assert.equal((await chat.json()).error.code, 'ai_timeout');
});

test('sign-out clears the browser’s HTTP cache (course PDFs on a shared computer)', async () => {
  assert.equal((await call('POST', '/auth/logout', {})).headers.get('clear-site-data'), '"cache"');
});
