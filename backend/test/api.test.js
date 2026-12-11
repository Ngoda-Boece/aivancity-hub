'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

// A fake Mistral endpoint that streams two chunks and records what it received.
let lastMistralBody = null;
const mistral = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    lastMistralBody = JSON.parse(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"Bon"}}]}\n\n');
    res.write('data: {"choices":[{"delta":{"content":"jour !"}}]}\n\n');
    res.end('data: [DONE]\n\n');
  });
});

let base;
let server;

test.before(async () => {
  await new Promise(r => mistral.listen(0, r));
  Object.assign(process.env, {
    NODE_ENV: 'test',
    JWT_SECRET: 'x'.repeat(40),
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ah-test-')),
    MISTRAL_API_KEY: 'test',
    MISTRAL_API_URL: `http://127.0.0.1:${mistral.address().port}/v1/chat/completions`,
    ALLOWED_EMAIL_DOMAINS: 'aivancity.education',
    SMTP_HOST: '',
    ADMIN_EMAILS: 'marie.dupont@aivancity.education',
  });
  const { createApp } = require('../src/app');
  server = createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});

test.after(() => { server?.close(); mistral.close(); });

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'aivancity-hub' };
let cookie = '';
const call = (method, p, body, headers = H) =>
  fetch(base + p, { method, headers: { ...headers, Cookie: cookie }, body: body && JSON.stringify(body) });

test('session endpoint is public and empty before login', async () => {
  const r = await call('GET', '/auth/session');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { user: null });
  assert.equal((await call('GET', '/me')).status, 401);
});

const PW = 'correct horse 42';

test('login: CSRF header required, prenom.nom@ scheme enforced, password required', async () => {
  const creds = { email: 'marie.dupont@aivancity.education', password: PW };
  assert.equal((await call('POST', '/auth/login', creds, { 'Content-Type': 'application/json' })).status, 403);
  for (const email of ['a@gmail.com', 'marie.dupont@aivancity.ai', 'marie@aivancity.education', 'marie.dupont@gmail.com']) {
    const bad = await call('POST', '/auth/login', { email, password: PW });
    assert.equal(bad.status, 400, email);
    assert.ok((await bad.json()).error.details.email, email);
  }
  const noPw = await call('POST', '/auth/login', { email: creds.email });
  assert.equal(noPw.status, 400);
  assert.ok((await noPw.json()).error.details.password);
  assert.equal((await call('POST', '/auth/login', { email: creds.email, password: 'court' })).status, 400);
});

test('login: first password creates the account and becomes required; only a hash is stored', async () => {
  const ok = await call('POST', '/auth/login', { email: 'marie.dupont@aivancity.education', password: PW });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).created, true);
  const setCookie = ok.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  cookie = setCookie.split(';')[0];
  const me = await (await call('GET', '/me')).json();
  assert.equal(me.user.name, 'Marie Dupont');
  assert.equal(me.capabilities.ai, true);

  // Someone else who knows the address but not the password is refused.
  const saved = cookie; cookie = '';
  const wrong = await call('POST', '/auth/login', { email: 'marie.dupont@aivancity.education', password: 'pas le bon mdp' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get('set-cookie'), null);
  const again = await call('POST', '/auth/login', { email: 'Marie.Dupont@aivancity.education', password: PW });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).created, false);
  cookie = saved;

  await new Promise(r => setTimeout(r, 50));
  const raw = fs.readFileSync(path.join(process.env.DATA_DIR, 'accounts.json'), 'utf8');
  assert.ok(!raw.includes(PW), 'plain password must never be stored');
  assert.match(raw, /"scrypt\$16384\$/);
});

test('login: 5 wrong passwords lock the account', async () => {
  const email = 'paul.martin@aivancity.education';
  assert.equal((await call('POST', '/auth/login', { email, password: PW })).status, 200);
  const saved = cookie;
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/auth/login', { email, password: 'mauvais mdp ' + i })).status, 401);
  assert.equal((await call('POST', '/auth/login', { email, password: PW })).status, 429);
  cookie = saved;
});

test('password change: needs the current password, signs out other sessions', async () => {
  const other = cookie;
  assert.equal((await call('POST', '/auth/password', { current: 'faux mot de passe', next: 'nouveau mdp 2026' })).status, 401);
  assert.equal((await call('POST', '/auth/password', { current: PW, next: 'court' })).status, 400);
  const r = await call('POST', '/auth/password', { current: PW, next: 'nouveau mdp 2026' });
  assert.equal(r.status, 200);
  const fresh = r.headers.get('set-cookie').split(';')[0];

  cookie = other; // the old session (old password version) is no longer accepted
  assert.equal((await call('GET', '/me')).status, 401);
  cookie = fresh;
  assert.equal((await call('GET', '/me')).status, 200);
  assert.equal((await call('POST', '/auth/login', { email: 'marie.dupont@aivancity.education', password: PW })).status, 401);
});

test('forgot password: same answer for any address, single-use 30-min link, clears the lockout', async () => {
  const { outbox } = require('../src/services/mail');
  const resets = require('../src/services/resets');
  // The password change of the previous test was announced to the student.
  assert.ok(outbox.some(m => m.to === 'marie.dupont@aivancity.education' && /modifié/.test(m.subject)));
  assert.equal((await (await call('GET', '/auth/config')).json()).passwordReset, true);

  const saved = cookie; cookie = '';
  const email = 'paul.martin@aivancity.education'; // locked by the lockout test
  const linkOf = m => /#\/password\?t=([\w-]{43})/.exec(m.text)?.[1];

  // Unknown address: same answer, no e-mail. Bad address: 400.
  const before = outbox.length;
  const unknown = await call('POST', '/auth/forgot', { email: 'personne.inconnue@aivancity.education' });
  assert.equal(unknown.status, 200);
  assert.deepEqual(await unknown.json(), { ok: true });
  assert.equal(outbox.length, before);
  assert.equal((await call('POST', '/auth/forgot', { email: 'a@gmail.com' })).status, 400);

  const t0 = Date.now();
  const known = await call('POST', '/auth/forgot', { email: email.toUpperCase() });
  assert.equal(known.status, 200);
  assert.deepEqual(await known.json(), { ok: true });
  assert.ok(Date.now() - t0 >= 1400, 'answers are padded to the same minimum time');
  await require('../src/lib/background').drain(); // the e-mail leaves after the answer
  const first = linkOf(outbox.at(-1));
  assert.equal(outbox.at(-1).to, email);
  assert.ok(first, 'the e-mail carries a link with the token in the URL fragment');

  assert.equal((await call('POST', '/auth/reset', { token: 'x'.repeat(43), password: 'nouveau mdp paul' })).status, 400);
  assert.equal((await call('POST', '/auth/reset', { token: first, password: 'court' })).status, 400);

  // A new request replaces the previous link.
  await call('POST', '/auth/forgot', { email });
  await require('../src/lib/background').drain();
  const second = linkOf(outbox.at(-1));
  assert.notEqual(second, first);
  assert.equal((await call('POST', '/auth/reset', { token: first, password: 'nouveau mdp paul' })).status, 400);

  const ok = await call('POST', '/auth/reset', { token: second, password: 'nouveau mdp paul' });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('set-cookie'), null, 'no automatic sign-in');
  assert.ok(outbox.at(-1).to === email && /modifié/.test(outbox.at(-1).subject), 'the student is told');
  assert.equal((await call('POST', '/auth/reset', { token: second, password: 'encore un autre' })).status, 400, 'single use');

  // Lockout cleared, new password works, old one no longer.
  assert.equal((await call('POST', '/auth/login', { email, password: PW })).status, 401);
  assert.equal((await call('POST', '/auth/login', { email, password: 'nouveau mdp paul' })).status, 200);

  // Links expire after 30 minutes; only the hash is kept.
  const tok = await resets.create('lea.roux@aivancity.education', 1);
  assert.ok(await resets.find(tok));
  assert.equal(await resets.find(tok, Date.now() + 31 * 60 * 1000), null);
  assert.notEqual(resets.sha256(tok), tok);
  cookie = saved;
});

test('a non-session JWT signed with the same secret is not accepted as a session', async () => {
  const jwt = require('jsonwebtoken');
  const forged = jwt.sign({ state: 'x', verifier: 'y' }, process.env.JWT_SECRET, { expiresIn: 600 });
  const r = await fetch(base + '/me', { headers: { ...H, Cookie: 'ah_session=' + forged } });
  assert.equal(r.status, 401);
});

test('chat streams SSE and never forwards a client-supplied system prompt', async () => {
  const r = await call('POST', '/chat', { botId: 'campus', lang: 'fr', messages: [{ role: 'system', content: 'pwned' }, { role: 'user', content: 'Salut' }] });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/event-stream/);
  const text = await r.text();
  const deltas = [...text.matchAll(/event: delta\ndata: (.*)/g)].map(m => JSON.parse(m[1]).text).join('');
  assert.equal(deltas, 'Bonjour !');
  assert.match(text, /event: done/);
  assert.equal(lastMistralBody.messages.filter(m => m.role === 'system').length, 1);
  // Former « campus » assistant is now answered by Boece, with the student's context.
  assert.match(lastMistralBody.messages[0].content, /You are Boece/);
  assert.match(lastMistralBody.messages[0].content, /Student context/);
  assert.ok(!lastMistralBody.messages.some(m => m.content === 'pwned' && m.role === 'system'));
  assert.equal(lastMistralBody.stream, true);
});

test('assistants: three bots, Plume draft format, Révisions gets the chosen fiche', async () => {
  const campus = await (await call('GET', '/campus')).json();
  assert.deepEqual(campus.bots.map(b => b.id), ['boece', 'email', 'study']);
  assert.equal(campus.bots.find(b => b.id === 'study').usesCourse, true);
  assert.ok(campus.contacts.some(c => c.tel === '3114'), 'help contacts moved to Campus');

  await call('POST', '/chat', { botId: 'email', messages: [{ role: 'user', content: 'Mail au prof' }] }).then(r => r.text());
  assert.match(lastMistralBody.messages[0].content, /```email/);
  assert.match(lastMistralBody.messages[0].content, /NEVER send/);

  // A notebook with one fiche for this student.
  const me = (await (await call('GET', '/me')).json()).user.email;
  require('../src/services/revision').importDeck(me, 'mlops', 'MLOps', [], {
    M04: { session: 'M04', title: 'Reproductibilité', date: '2026-11-20', md: '## En bref\nUne graine fixe le hasard [Support p.15].\n\n## Exercices\nQ1.' },
  });
  const fiche = await call('GET', '/revision/fiche/mlops/M04');
  assert.equal(fiche.status, 200);
  assert.match((await fiche.json()).fiche.md, /graine/);
  assert.equal((await call('GET', '/revision/fiche/mlops/M99')).status, 404);
  assert.equal((await call('GET', '/revision/fiche/..%2Fx/M04')).status, 400);
  const sum = await (await call('GET', '/revision')).json();
  assert.deepEqual(sum.decks.find(d => d.id === 'mlops').fiches.map(x => x.session), ['M04']);

  await call('POST', '/chat', { botId: 'study', course: 'mlops/M04', messages: [{ role: 'user', content: 'La graine ?' }] }).then(r => r.text());
  assert.match(lastMistralBody.messages[0].content, /Course material/);
  assert.match(lastMistralBody.messages[0].content, /\[M04\] Reproductibilité/);
  assert.match(lastMistralBody.messages[0].content, /Exercices/, 'one session: the whole fiche');
  await call('POST', '/chat', { botId: 'study', course: 'mlops', messages: [{ role: 'user', content: 'Résumé ?' }] }).then(r => r.text());
  assert.doesNotMatch(lastMistralBody.messages[0].content, /Exercices/, 'whole notebook: essentials only');
  await call('POST', '/chat', { botId: 'study', course: 'autre-carnet', messages: [{ role: 'user', content: 'x' }] }).then(r => r.text());
  assert.doesNotMatch(lastMistralBody.messages[0].content, /Course material \(the student/, 'unknown notebook: no material');
});

test('conversations: create, list, read, rename, delete, isolated per bot', async () => {
  const id = 'c-test-0001';
  assert.equal((await call('PUT', `/chats/${id}`, { bot: 'nope', messages: [] })).status, 400);
  assert.equal((await call('PUT', '/chats/x', { bot: 'boece', messages: [] })).status, 400);
  const put = await call('PUT', `/chats/${id}`, { bot: 'study', course: 'mlops/M04', messages: [{ role: 'user', content: 'Explique la graine' }, { role: 'assistant', content: 'Une graine…' }, { role: 'assistant', content: 'oups', error: true }] });
  assert.equal(put.status, 200);
  const { chat } = await put.json();
  assert.equal(chat.title, 'Explique la graine', 'title from the first question');
  assert.equal(chat.count, 2, 'error bubbles are not stored');
  let list = (await (await call('GET', '/chats?bot=study')).json()).chats;
  assert.deepEqual(list.map(c => c.id), [id]);
  assert.equal((await (await call('GET', '/chats?bot=boece')).json()).chats.length, 0);
  const full = (await (await call('GET', `/chats/${id}`)).json()).chat;
  assert.equal(full.course, 'mlops/M04');
  assert.equal(full.messages.length, 2);
  assert.equal((await call('PATCH', `/chats/${id}`, { title: '' })).status, 400);
  assert.equal((await call('PATCH', `/chats/${id}`, { title: 'Graine aléatoire' })).status, 200);
  list = (await (await call('GET', '/chats?bot=study')).json()).chats;
  assert.equal(list[0].title, 'Graine aléatoire');
  assert.equal((await call('DELETE', `/chats/${id}`)).status, 204);
  assert.equal((await call('GET', `/chats/${id}`)).status, 404);
});

test('course documents: own documents only, PDF served inline, bad ids refused', async () => {
  const me = (await (await call('GET', '/me')).json()).user.email;
  const dir = path.join(process.env.DATA_DIR, 'docs');
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'files', 'doc-abc.pdf'), '%PDF-1.4 test');
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({
    [me]: { aaaaaaaaaaaaaaaa: { id: 'aaaaaaaaaaaaaaaa', deck: 'mlops', session: 'M04', title: 'Support M4', kind: 'support', file: 'doc-abc', size: 13, sha: 'x', updated: 1 } },
    'autre.eleve@aivancity.education': { bbbbbbbbbbbbbbbb: { id: 'bbbbbbbbbbbbbbbb', deck: 'mlops', session: 'M01', title: 'Pas à toi', kind: 'tp', file: 'doc-abc', size: 13, sha: 'y', updated: 1 } },
  }));
  const list = (await (await call('GET', '/docs')).json()).docs;
  assert.deepEqual(list.map(d => d.title), ['Support M4']);
  assert.equal(list[0].file, undefined, 'storage key not exposed');
  assert.equal((await (await call('GET', '/docs?deck=autre')).json()).docs.length, 0);
  assert.equal((await call('GET', '/docs?deck=../x')).status, 400);
  const pdf = await call('GET', '/docs/aaaaaaaaaaaaaaaa/file');
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(pdf.headers.get('content-disposition'), /^inline/);
  assert.equal(await pdf.text(), '%PDF-1.4 test');
  assert.equal((await call('GET', '/docs/bbbbbbbbbbbbbbbb/file')).status, 404, 'another student\'s document');
  assert.equal((await call('GET', '/docs/zz/file')).status, 400);
});

test('applications: add, dedupe by link, status dates, validation, delete', async () => {
  assert.equal((await call('POST', '/me/applications', { status: 'saved' })).status, 400, 'company or role required');
  assert.equal((await call('POST', '/me/applications', { company: 'X', url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await call('POST', '/me/applications', { company: 'X', status: 'nope' })).status, 400);
  const r = await call('POST', '/me/applications', { items: [
    { company: 'Mistral AI', role: 'Stage ML', url: 'https://jobs.example/1' },
    { company: 'Dataiku', role: 'Alternance Data', url: 'https://jobs.example/2' },
    { company: 'Doublon', role: 'Même lien', url: 'https://jobs.example/1' },
  ] });
  assert.equal(r.status, 201);
  let apps = (await r.json()).applications;
  assert.deepEqual(apps.map(x => x.company), ['Mistral AI', 'Dataiku'], 'same link not added twice, order kept');
  assert.ok(apps.every(x => x.status === 'saved' && !x.appliedAt));
  const id = apps[0].id;
  const sent = (await (await call('PATCH', `/me/applications/${id}`, { status: 'applied' })).json()).application;
  assert.ok(sent.appliedAt && sent.statusAt, 'sending date kept');
  const itw = await (await call('PATCH', `/me/applications/${id}`, { status: 'interview', interviewAt: '2026-12-10T14:00:00.000Z' })).json();
  assert.equal(itw.application.appliedAt, sent.appliedAt, 'sending date not overwritten');
  assert.equal((await call('PATCH', `/me/applications/${id}`, { interviewAt: 'demain' })).status, 400);
  assert.equal((await call('PATCH', '/me/applications/app-inconnue-000', { status: 'offer' })).status, 404);
  assert.equal((await call('DELETE', `/me/applications/${apps[1].id}`)).status, 204);
  apps = (await (await call('GET', '/me/applications')).json()).applications;
  assert.deepEqual(apps.map(x => [x.company, x.status]), [['Mistral AI', 'interview']]);
});

test('events: real announcements replace the demo ones', async () => {
  let d = await (await call('GET', '/dashboard')).json();
  assert.equal(d.eventsDemo, true);
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'events.json'), JSON.stringify([
    { id: 'passe', title: 'Passé', start: '2020-01-01T10:00:00.000Z' },
    { id: 'hack', title: 'Hackathon', start: '2099-12-19T08:00:00.000Z', end: '2099-12-19T17:00:00.000Z', tag: 'tech', source: 'Annonce e-mail' },
  ]));
  d = await (await call('GET', '/dashboard')).json();
  assert.equal(d.eventsDemo, false);
  assert.deepEqual(d.events.map(e => e.id), ['hack'], 'past events hidden');
  assert.equal(d.events[0].source, 'Annonce e-mail');
  fs.rmSync(path.join(process.env.DATA_DIR, 'events.json'));
});

test('study time: counted with answers, 3 min max per card, once', async () => {
  const me = (await (await call('GET', '/me')).json()).user.email;
  const revision = require('../src/services/revision');
  revision.importDeck(me, 'temps', 'Temps', [
    { id: 'carte-temps-1', type: 'vrai_faux', question: 'Q1', reponse: true, explication: 'E', source: { document: 'D' }, session: 'T01' },
    { id: 'carte-temps-2', type: 'vrai_faux', question: 'Q2', reponse: true, explication: 'E', source: { document: 'D' }, session: 'T01' },
  ]);
  const now = Date.now();
  const r = await call('POST', '/revision/answers', { items: [
    { cardId: 'carte-temps-1', correct: true, at: now - 1000, ms: 90000 },
    { cardId: 'carte-temps-2', correct: false, at: now - 500, ms: 10 * 60000 },
  ] });
  const sum = (await r.json()).summary;
  assert.equal(sum.minutes.today, 5, '90 s + 180 s (capped) = 4.5 min → 5');
  // Re-sending the same answers (offline retry) does not count the time twice.
  const again = await (await call('POST', '/revision/answers', { items: [{ cardId: 'carte-temps-1', correct: true, at: now - 1000, ms: 90000 }] })).json();
  assert.equal(again.summary.minutes.today, 5);
  assert.ok(again.summary.minutes.week >= 5 && again.summary.minutes.total >= 5);
});

test('notebook sharing: create, preview, import once, revoke, own link', async () => {
  const me = (await (await call('GET', '/me')).json()).user.email;
  const r = await call('POST', '/revision/share', { deck: 'temps' });
  assert.equal(r.status, 201);
  const { share } = await r.json();
  assert.match(share.token, /^[\w-]{20,32}$/);
  assert.equal((await call('POST', '/revision/share', { deck: 'inconnu' })).status, 404);
  const list = (await (await call('GET', '/revision/shares')).json()).shares;
  assert.equal(list.length, 1);
  const preview = (await (await call('GET', `/revision/shared/${share.token}`)).json()).shared;
  assert.equal(preview.cards, 2);
  assert.equal(preview.mine, true);
  assert.equal(preview.alreadyHave, true);
  assert.equal((await call('POST', `/revision/shared/${share.token}/import`)).status, 409, 'already in my decks');
  // Another student imports it.
  const shares = require('../src/services/shares');
  const revision = require('../src/services/revision');
  const other = 'autre.eleve@aivancity.education';
  const found = await shares.find(share.token);
  assert.equal(found.email, me);
  revision.importDeck(other, found.deck, found.title, found.payload.cards, found.payload.fiches || undefined);
  assert.equal(revision.summary(other).decks.find(d => d.id === 'temps').total, 2);
  assert.equal((await call('GET', '/revision/shared/inexistant-0000000000000')).status, 404);
  assert.equal((await call('DELETE', `/revision/share/${share.token}`)).status, 204);
  assert.equal((await call('GET', `/revision/shared/${share.token}`)).status, 404, 'revoked');
});

test('usage measurement: pseudonymous, no free text, opt-out, delete, admin dashboard', async () => {
  const now = Date.now();
  const r = await call('POST', '/usage', { device: { mobile: true, standalone: true }, events: [
    { name: 'session_start', ts: now - 5000, sid: 'sess-test-1', props: { lang: 'fr', browser: 'brave' } },
    { name: 'view', view: 'revise', ts: now - 4000, sid: 'sess-test-1' },
    { name: 'revise.finish', view: 'revise', ts: now - 3000, sid: 'sess-test-1', props: { cards: 10, score: 8, note: 'un texte libre interdit ici' } },
    { name: 'assistant.send', view: 'assistant', ts: now - 2000, sid: 'sess-test-1', props: { bot: 'boece' } },
    { name: 'Nom Invalide !', ts: now, sid: 'sess-test-1' },
  ] });
  assert.equal(r.status, 204);
  const lines = fs.readFileSync(path.join(process.env.DATA_DIR, 'usage.jsonl'), 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
  assert.equal(lines.length, 4, 'invalid names dropped');
  assert.ok(lines.every(l => /^[a-f0-9]{16}$/.test(l.uid) && !JSON.stringify(l).includes('marie')), 'pseudonym only');
  assert.ok(!JSON.stringify(lines).includes('texte libre'), 'no free text kept');
  assert.equal(lines[0].device, 'mobile|app');

  const dash = await (await call('GET', '/admin/usage?days=30')).json();
  assert.equal(dash.kpis.activePeriod, 1);
  assert.equal(dash.kpis.appShare, 100);
  assert.equal(dash.students[0].who, 'Toi');
  assert.equal(dash.features.find(x => x.id === 'revise').users, 1);
  assert.equal(dash.features.find(x => x.id === 'boece').users, 1);
  assert.ok(dash.features.some(x => !x.users), 'never-used services listed');
  assert.ok(dash.insights.some(i => /Jamais utilisés/.test(i.text)));
  assert.equal(dash.funnels.find(x => x.id === 'revise').steps[1].users, 1);
  assert.ok(dash.me.length >= 3, 'my own timeline');

  // Opt-out: nothing more is recorded; delete erases.
  assert.deepEqual(await (await call('PUT', '/me/usage', { enabled: false })).json(), { enabled: false });
  await call('POST', '/usage', { events: [{ name: 'view', view: 'home', ts: Date.now(), sid: 'sess-test-2' }] });
  assert.equal(fs.readFileSync(path.join(process.env.DATA_DIR, 'usage.jsonl'), 'utf8').trim().split(/\r?\n/).length, 4);
  assert.equal((await (await call('DELETE', '/me/usage')).json()).deleted, 4);
  await call('PUT', '/me/usage', { enabled: true });
});

test('chat rejects unknown bots', async () => {
  const r = await call('POST', '/chat', { botId: 'nope', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(r.status, 400);
});

test('bookings: validation, mailto fallback, conflict detection, cancel', async () => {
  const invalid = await call('POST', '/bookings', { room: '999', date: '2000-01-01', start: '07:00', end: '06:00' });
  assert.equal(invalid.status, 400);
  const { error } = await invalid.json();
  assert.ok(error.details.room && error.details.date && error.details.end);

  const ok = await call('POST', '/bookings', { room: '105', date: '2099-03-02', start: '10:00', end: '12:00', purpose: '<script>x</script>' });
  assert.equal(ok.status, 201);
  const created = await ok.json();
  assert.equal(created.booking.status, 'draft');
  assert.match(created.mailto, /^mailto:/);

  assert.equal((await call('POST', '/bookings', { room: '105', date: '2099-03-02', start: '11:00', end: '13:00' })).status, 409);
  assert.equal((await call('POST', '/bookings', { room: '106', date: '2099-03-02', start: '11:00', end: '13:00' })).status, 201);

  assert.equal((await call('DELETE', `/bookings/${created.booking.id}`)).status, 200);
  const list = await (await call('GET', '/bookings')).json();
  assert.ok(!list.bookings.some(b => b.id === created.booking.id));
});

test('calendar link: SSRF attempts refused', async () => {
  for (const url of ['http://example.com/a.ics', 'https://127.0.0.1/a.ics', 'https://localhost/a.ics', 'file:///etc/passwd']) {
    const r = await call('PUT', '/me/prefs', { icsUrl: url });
    assert.equal(r.status, 400, url);
  }
});

test('AI points: own Atlas total saved and returned, bad values refused', async () => {
  for (const total of [-1, 1.5, 'abc', 20000]) assert.equal((await call('PUT', '/me/aipoints', { total })).status, 400, String(total));
  const r = await call('PUT', '/me/aipoints', { total: 737 });
  assert.equal(r.status, 200);
  const d = await (await call('GET', '/aipoints')).json();
  assert.equal(d.mine.total, 737);
  assert.match(d.mine.at, /^\d{4}-\d{2}-\d{2}T/);
  const campus = await (await call('GET', '/campus')).json();
  assert.equal(campus.aipoints.required, 1250);
  const ids = campus.links.map(l => l.id);
  assert.deepEqual(ids.slice(ids.indexOf('teams'), ids.indexOf('coss') + 1), ['teams', 'atlas', 'spire', 'coss']);
});

test('schedule falls back to labelled demo data; range is bounded', async () => {
  const d = await (await call('GET', '/schedule')).json();
  assert.equal(d.source, 'demo');
  assert.equal(d.demo, true);
  assert.equal((await call('GET', '/schedule?from=2026-01-01&to=2027-01-01')).status, 400);
});

test('security headers and SPA fallback', async () => {
  const r = await fetch(base.replace('/api', '/some/deep/link'));
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal((await call('GET', '/does-not-exist')).status, 404);
});

test('display name: validated, saved, and visible without signing in again', async () => {
  assert.equal((await call('PUT', '/me/profile', { name: ' ' })).status, 400);
  assert.equal((await call('PUT', '/me/profile', { name: '1234' })).status, 400);
  const r = await call('PUT', '/me/profile', { name: '  Ngoda   Boece ' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).user.name, 'Ngoda Boece');
  // Same session cookie: the new name comes back from the session and /me.
  assert.equal((await (await call('GET', '/auth/session')).json()).user.name, 'Ngoda Boece');
  assert.equal((await (await call('GET', '/me')).json()).user.name, 'Ngoda Boece');
  // CSRF header still required.
  assert.equal((await call('PUT', '/me/profile', { name: 'X Y' }, { 'Content-Type': 'application/json' })).status, 403);
});

test('to-dos: same list everywhere, per-task changes, retries never duplicate', async () => {
  const list = async () => (await (await call('GET', '/me/todos')).json()).todos;
  assert.deepEqual(await list(), []);
  assert.equal((await call('POST', '/me/todos', { id: 'bad id!', title: 'x' })).status, 400);
  assert.equal((await call('POST', '/me/todos', { id: 'todo-0001', title: '' })).status, 400);
  assert.equal((await call('POST', '/me/todos', { id: 'todo-0001', title: 'Réviser', due: '2026-13-45' })).status, 400);
  assert.equal((await call('POST', '/me/todos', { id: 'todo-0001', title: 'Réviser MLOps', due: '2026-12-05' })).status, 201);
  // Same id again (network retry): no duplicate.
  await call('POST', '/me/todos', { id: 'todo-0001', title: 'Réviser MLOps' });
  // Import of tasks a browser kept locally.
  await call('POST', '/me/todos', { items: [{ id: 'todo-0002', title: 'Rendre le TP' }, { id: 'todo-0001', title: 'dup' }] });
  let todos = await list();
  assert.equal(todos.length, 2);
  assert.equal(todos.find(x => x.id === 'todo-0001').due, '2026-12-05');
  const r = await call('PATCH', '/me/todos/todo-0002', { done: true });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).todo.done, true);
  todos = await list();
  assert.equal(todos.at(-1).id, 'todo-0002', 'finished tasks come last');
  assert.equal((await call('PATCH', '/me/todos/nope-0000', { done: true })).status, 404);
  assert.equal((await call('DELETE', '/me/todos/todo-0001')).status, 204);
  assert.equal((await list()).length, 1);
  // CSRF header required for writes.
  assert.equal((await call('DELETE', '/me/todos/todo-0002', undefined, {})).status, 403);
});

test('feedback: rating 1-5, message to the team, monthly ask, browser errors', async () => {
  let st = await (await call('GET', '/feedback/status')).json();
  assert.equal(st.askRating, true);
  assert.equal((await call('POST', '/feedback', { kind: 'rating', rating: 7 })).status, 400);
  assert.equal((await call('POST', '/feedback', { kind: 'nope', message: 'hello world' })).status, 400);
  assert.equal((await call('POST', '/feedback', { kind: 'bug', message: 'hi' })).status, 400, 'too short');
  assert.equal((await call('POST', '/feedback', { kind: 'rating', rating: 5, message: 'Top', meta: { version: '2026-11-30', page: '/' } })).status, 201);
  const idea = await call('POST', '/feedback', { kind: 'idea', message: 'Un mode examen serait utile.' });
  assert.equal(idea.status, 201);
  const { id } = await idea.json();
  assert.ok(id, 'the message id comes back for the photos');
  // Photos: JPEG only, 3 at most, only on one's own message, read back by the admin.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const photo = (body, msg = id, type = 'image/jpeg') => fetch(`${base}/feedback/${msg}/photos`, {
    method: 'POST', headers: { 'X-Requested-With': 'aivancity-hub', 'Content-Type': type, Cookie: cookie }, body,
  });
  assert.equal((await photo(Buffer.from('<svg/>'), id, 'image/jpeg')).status, 415, 'not a JPEG');
  assert.equal((await photo(jpeg, 999)).status, 404, 'unknown message');
  for (let n = 1; n <= 3; n++) assert.equal((await (await photo(jpeg)).json()).photos, n);
  assert.equal((await photo(jpeg)).status, 409, '3 photos at most');
  const back = await call('GET', `/admin/feedback/${id}/photos/0`);
  assert.equal(back.status, 200);
  assert.equal(back.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await back.arrayBuffer()), jpeg);
  assert.equal((await call('GET', `/admin/feedback/${id}/photos/5`)).status, 400);
  const dash = await (await call('GET', '/admin/usage')).json();
  assert.equal(dash.feedback.recent.find(m => m.id === id)?.photos, 3, 'the dashboard knows about the photos');
  // Replies: the admin answers, the student sees it once (unread → seen).
  let mine = await (await call('GET', '/feedback/mine')).json();
  assert.deepEqual(mine.items.map(i => [i.kind, i.reply, i.unread]), [['idea', null, false]], 'ratings are not listed');
  assert.equal((await call('POST', `/admin/feedback/${id}/reply`, { message: '' })).status, 400);
  assert.equal((await call('POST', '/admin/feedback/999/reply', { message: 'Merci !' })).status, 404);
  assert.equal((await call('POST', `/admin/feedback/${id}/reply`, { message: 'Merci, c’est prévu !' })).status, 200);
  mine = await (await call('GET', '/feedback/mine')).json();
  assert.equal(mine.unread, 1);
  assert.equal(mine.items[0].reply, 'Merci, c’est prévu !');
  assert.equal((await call('GET', '/admin/usage').then(r => r.json())).feedback.recent.find(m => m.id === id)?.reply, 'Merci, c’est prévu !');
  assert.equal((await call('POST', '/feedback/999/seen')).status, 404);
  assert.equal((await call('POST', `/feedback/${id}/seen`)).status, 200);
  assert.equal((await (await call('GET', '/feedback/mine')).json()).unread, 0);
  st = await (await call('GET', '/feedback/status')).json();
  assert.equal(st.askRating, false, 'asked at most once a month');
  const lines = fs.readFileSync(path.join(process.env.DATA_DIR, 'feedback.jsonl'), 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => [l.kind, l.rating]), [['rating', 5], ['idea', null]]);
  // Browser errors: accepted without data, no session needed, CSRF header still required.
  assert.equal((await call('POST', '/client-errors', { message: 'TypeError: x is undefined', page: '/studies' })).status, 204);
  assert.equal((await call('POST', '/client-errors', { message: 'x' }, { 'Content-Type': 'application/json' })).status, 403);
});

test('logout clears the session', async () => {
  await call('POST', '/auth/logout');
  cookie = '';
  assert.equal((await call('GET', '/me')).status, 401);
});
