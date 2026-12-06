'use strict';

// Fixes of the 2026-10-26 audit + new features: invite-only sign-up (F-001),
// logout revocation (F-005), Microsoft tenant check (nOAuth), AI gateway fallback, Web Push.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const INVITE = 'HUB-TEST-1234';
const TENANT = '11111111-2222-3333-4444-555555555555';

// Fake gateway: first call fails before any token, so the Mistral fallback must answer.
// Mode "interrupt": sends one token then the gateway's cut-off event.
let gatewayMode = 'fail';
let gatewayBody = null;
const gateway = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    gatewayBody = JSON.parse(body);
    if (gatewayMode === 'fail') { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end('{"error":"all_routes_failed"}'); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'x-gateway-degraded': '1' });
    res.write('data: {"choices":[{"delta":{"content":"Début"}}]}\n\n');
    res.end('data: {"error":{"code":"interrupted"}}\n\n');
  });
});
let mistralCalls = 0;
const mistral = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    mistralCalls++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"Secours"}}]}\n\n');
    res.end('data: [DONE]\n\n');
  });
});

let base;
let server;

test.before(async () => {
  await new Promise(r => gateway.listen(0, r));
  await new Promise(r => mistral.listen(0, r));
  Object.assign(process.env, {
    NODE_ENV: 'test',
    JWT_SECRET: 'y'.repeat(40),
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ah-sec-')),
    INVITE_CODES: INVITE,
    GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`,
    GATEWAY_APP_KEY: 'k'.repeat(43),
    MISTRAL_API_KEY: 'test',
    MISTRAL_API_URL: `http://127.0.0.1:${mistral.address().port}/v1/chat/completions`,
    MS_CLIENT_ID: 'client-123', MS_CLIENT_SECRET: 's', MS_REDIRECT_URI: 'http://localhost/cb', MS_TENANT_ID: TENANT,
  });
  const { createApp } = require('../src/app');
  server = createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});

test.after(() => { server?.close(); gateway.close(); mistral.close(); });

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'aivancity-hub' };
const call = (method, p, body, cookie = '') =>
  fetch(base + p, { method, headers: { ...H, Cookie: cookie }, body: body && JSON.stringify(body) });
const cookieOf = r => (r.headers.get('set-cookie') || '').split(';')[0];
const PW = 'mot de passe 42';

test('F-001: a new account needs a valid invitation code', async () => {
  const cfg = await (await call('GET', '/auth/config')).json();
  assert.equal(cfg.signup, 'invite');

  let r = await call('POST', '/auth/login', { email: 'jean.dupont@aivancity.education', password: PW });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.code, 'bad_credentials');

  r = await call('POST', '/auth/login', { email: 'jean.dupont@aivancity.education', password: PW, invite: 'HUB-FAUX' });
  assert.equal(r.status, 401);

  r = await call('POST', '/auth/login', { email: 'jean.dupont@aivancity.education', password: PW, invite: INVITE });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).created, true);

  // Existing account: no code needed, password still required.
  r = await call('POST', '/auth/login', { email: 'jean.dupont@aivancity.education', password: PW });
  assert.equal(r.status, 200);
  r = await call('POST', '/auth/login', { email: 'jean.dupont@aivancity.education', password: 'autre mot de passe', invite: INVITE });
  assert.equal(r.status, 401);
});

test('login does not reveal whether an address has an account', async () => {
  const answer = async body => { const r = await call('POST', '/auth/login', body); return [r.status, await r.json()]; };
  // jean.dupont exists (previous test); marc.inconnu does not.
  for (const invite of [undefined, 'HUB-FAUX']) {
    const known = await answer({ email: 'jean.dupont@aivancity.education', password: 'pas le bon 123', invite });
    const unknown = await answer({ email: 'marc.inconnu@aivancity.education', password: 'pas le bon 123', invite });
    assert.deepEqual(unknown, known, `same status and body (invite: ${invite})`);
    assert.equal(known[0], 401);
  }
});

test('CSRF: a cross-site Origin is refused on writes, same origin and no Origin are accepted', async () => {
  const post = origin => fetch(base + '/auth/logout', { method: 'POST', headers: { ...H, ...(origin ? { Origin: origin } : {}) }, body: '{}' });
  assert.equal((await post('https://evil.example')).status, 403);
  assert.equal((await post('null')).status, 403);
  assert.equal((await post(new URL(base).origin)).status, 200);
  assert.equal((await post()).status, 200);
});

test('security.txt is served (RFC 9116)', async () => {
  const r = await fetch(new URL('/.well-known/security.txt', base));
  assert.equal(r.status, 200);
  const txt = await r.text();
  assert.match(txt, /^Contact: https:\/\/github\.com\/.+\/security\/advisories\/new$/m);
  assert.ok(new Date(/^Expires: (.+)$/m.exec(txt)[1]) > new Date(Date.now() + 300 * 24 * 3600 * 1000));
});

test('F-005: a session cookie stops working after logout', async () => {
  const r = await call('POST', '/auth/login', { email: 'jean.dupont@aivancity.education', password: PW });
  const cookie = cookieOf(r);
  assert.equal((await call('GET', '/me', undefined, cookie)).status, 200);
  assert.equal((await call('POST', '/auth/logout', {}, cookie)).status, 200);
  assert.equal((await call('GET', '/me', undefined, cookie)).status, 401, 'copied cookie must be refused after logout');
});

test('nOAuth: id_token must come from the pinned tenant and this app', () => {
  const { checkIdToken } = require('../src/services/microsoft');
  const tok = claims => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
  const good = { aud: 'client-123', tid: TENANT, iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, preferred_username: 'Jean.Dupont@aivancity.education', exp: Date.now() / 1000 + 600 };
  assert.equal(checkIdToken(tok(good)).upn, 'jean.dupont@aivancity.education');
  const other = '99999999-2222-3333-4444-555555555555';
  assert.throws(() => checkIdToken(tok({ ...good, tid: other, iss: `https://login.microsoftonline.com/${other}/v2.0` })), /école/);
  assert.throws(() => checkIdToken(tok({ ...good, aud: 'other-app' })), /école/);
  assert.throws(() => checkIdToken(tok({ ...good, iss: 'https://evil.example/v2.0' })), /école/);
});

test('AI: gateway failing before the first token falls back to Mistral', async () => {
  const cookie = cookieOf(await call('POST', '/auth/login', { email: 'jean.dupont@aivancity.education', password: PW }));
  gatewayMode = 'fail';
  const before = mistralCalls;
  const r = await call('POST', '/chat', { botId: 'study', messages: [{ role: 'user', content: 'Salut' }] }, cookie);
  const text = await r.text();
  assert.match(text, /Secours/);
  assert.equal(mistralCalls, before + 1);
  assert.equal(gatewayBody.task, 'study');
  assert.equal(gatewayBody.data_class, 'personal');
  assert.equal(gatewayBody.stream, true);
  assert.ok(!('model' in gatewayBody));
  assert.ok(!gatewayBody.user.includes('@'), 'user id sent to the gateway must be pseudonymous');
});

test('AI: a cut-off after the first token is reported, never retried elsewhere', async () => {
  const cookie = cookieOf(await call('POST', '/auth/login', { email: 'jean.dupont@aivancity.education', password: PW }));
  gatewayMode = 'interrupt';
  const before = mistralCalls;
  const r = await call('POST', '/chat', { botId: 'campus', messages: [{ role: 'user', content: 'Salut' }] }, cookie);
  const text = await r.text();
  assert.match(text, /Début/);
  assert.match(text, /event: error/);
  assert.equal(mistralCalls, before, 'no fallback once the answer has started');
  assert.equal(gatewayBody.task, 'assistant');
});

test('Web Push: payload decrypts on the receiver side (RFC 8291) and VAPID header is well formed', async () => {
  const wp = require('../src/services/webpush');
  const subtle = globalThis.crypto.subtle;
  // Receiver (browser) keys.
  const ua = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPub = new Uint8Array(await subtle.exportKey('raw', ua.publicKey));
  const auth = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: wp.bytesToB64url(uaPub), auth: wp.bytesToB64url(auth) } };

  const body = await wp.encrypt('{"title":"Cours"}', sub);
  // Receiver-side decryption, written independently from the sender code path.
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPub = body.slice(21, 21 + idlen);
  const cipher = body.slice(21 + idlen);
  const asKey = await subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256));
  const hkdf = async (saltB, ikm, info, len) => {
    const k = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: saltB, info }, k, len * 8));
  };
  const te = new TextEncoder();
  const keyInfo = new Uint8Array([...te.encode('WebPush: info\0'), ...uaPub, ...asPub]);
  const ikm = await hkdf(auth, ecdh, keyInfo, 32);
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const aes = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, aes, cipher));
  assert.equal(plain[plain.length - 1], 2);
  assert.equal(new TextDecoder().decode(plain.slice(0, -1)), '{"title":"Cours"}');

  const keys = await wp.generateVapidKeys();
  const header = await wp.vapidAuthorization(sub.endpoint, { ...keys, subject: 'https://example.org' });
  assert.match(header, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
  assert.ok(wp.isPushEndpoint(sub.endpoint));
  assert.ok(!wp.isPushEndpoint('https://evil.example/fcm.googleapis.com'));
  assert.ok(!wp.isPushEndpoint('http://fcm.googleapis.com/x'));
});

test('push routes: only real push-service endpoints are accepted', async () => {
  const cookie = cookieOf(await call('POST', '/auth/login', { email: 'jean.dupont@aivancity.education', password: PW }));
  const bad = await call('POST', '/push/subscribe', { subscription: { endpoint: 'http://169.254.169.254/latest', keys: { p256dh: 'a', auth: 'b' } } }, cookie);
  assert.equal(bad.status, 400);
  const state = await (await call('GET', '/push', undefined, cookie)).json();
  assert.equal(state.enabled, false); // no VAPID keys in this test
  assert.deepEqual(state.devices, []);
});
