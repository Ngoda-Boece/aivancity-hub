/**
 * « Donner mon avis » (note 1–5 + commentaire) and « Écrire à l'équipe ».
 * Both go to POST /api/feedback with the app version, the device and the page,
 * never with the student's data. The rating is asked at most once a month.
 */
import { html, mount, $, on, setBusy, showFieldErrors } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t, getLang } from '../core/i18n.js';
import { storage, userKey } from '../core/state.js';
import { api, ApiError } from '../core/api.js';
import { toast, toastError } from './toast.js';
import { RELEASE } from './whatsnew.js';

const meta = () => ({
  version: RELEASE,
  device: `${navigator.userAgentData?.platform || ''} ${navigator.userAgent}`.trim().slice(0, 160),
  page: (location.hash || '#/').slice(1, 60),
  lang: getLang(),
});

function stars(name, idPrefix) {
  return html`<div class="stars" role="radiogroup" aria-label="${t('feedback.ratingLabel')}">
    ${[1, 2, 3, 4, 5].map(n => html`<input type="radio" name="${name}" id="${idPrefix}-${n}" value="${n}" class="sr-only">
      <label for="${idPrefix}-${n}" title="${t('feedback.star', { n })}">${icon('star')}<span class="sr-only">${t('feedback.star', { n })}</span></label>`)}
  </div>`;
}

async function send(form, body, done) {
  const btn = $('button[type=submit]', form);
  setBusy(btn, true);
  try {
    await api.post('/feedback', { ...body, meta: meta() });
    done();
  } catch (err) {
    if (err.details) showFieldErrors(form, err.details);
    toastError(err);
  } finally {
    setBusy(btn, false);
  }
}

function wireRating(form, onSent) {
  // Highlight the chosen star and those before it.
  on(form, 'change', 'input[type=radio]', (_e, input) => {
    const v = Number(input.value);
    form.querySelectorAll('.stars label').forEach((l, i) => l.classList.toggle('on', i < v));
  });
  form.addEventListener('submit', e => {
    e.preventDefault();
    const rating = Number(new FormData(form).get('rating'));
    if (!rating) { toast(t('feedback.pickStar'), { type: 'error' }); return; }
    send(form, { kind: 'rating', rating, message: new FormData(form).get('message') || '' }, () => {
      storage.set(userKey('rating-asked'), Date.now());
      onSent(rating);
    });
  });
}

/** Settings: the two cards. */
export function paintFeedbackCards(el) {
  mount(el, html`
    <section class="card" id="avis">
      <div class="card-head"><h2>${t('feedback.rateTitle')}</h2></div>
      <p class="muted" style="margin-bottom:12px">${t('feedback.rateLede')}</p>
      <form data-rate novalidate>
        ${stars('rating', 'set-star')}
        <div class="field"><label for="rate-msg">${t('feedback.comment')}</label>
          <textarea class="textarea" id="rate-msg" name="message" maxlength="2000" placeholder="${t('feedback.commentPh')}"></textarea></div>
        <button class="btn btn-primary" type="submit">${icon('send')}${t('feedback.rateSend')}</button>
      </form>
    </section>
    <section class="card" id="equipe">
      <div class="card-head"><h2>${t('feedback.teamTitle')}</h2></div>
      <p class="muted" style="margin-bottom:12px">${t('feedback.teamLede')}</p>
      <form data-team novalidate>
        <div class="field"><label for="team-kind">${t('feedback.kind')}</label>
          <select class="select" id="team-kind" name="kind">
            <option value="bug">${t('feedback.kinds.bug')}</option>
            <option value="idea">${t('feedback.kinds.idea')}</option>
            <option value="other">${t('feedback.kinds.other')}</option>
          </select></div>
        <div class="field"><label for="team-msg">${t('feedback.message')}</label>
          <textarea class="textarea" id="team-msg" name="message" maxlength="2000" required minlength="5" placeholder="${t('feedback.messagePh')}"></textarea></div>
        <p class="faint" style="font-size:var(--fs-xs);margin:-4px 0 12px">${t('feedback.attached')}</p>
        <button class="btn btn-primary" type="submit">${icon('send')}${t('feedback.teamSend')}</button>
      </form>
    </section>`);
  const rate = $('[data-rate]', el);
  wireRating(rate, () => {
    toast(t('feedback.thanksRating'), { type: 'ok' });
    rate.reset();
    rate.querySelectorAll('.stars label').forEach(l => l.classList.remove('on'));
  });
  const team = $('[data-team]', el);
  team.addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(team);
    const message = String(fd.get('message') || '').trim();
    if (message.length < 5) { showFieldErrors(team, { message: t('feedback.tooShort') }); return; }
    send(team, { kind: fd.get('kind'), message }, () => {
      toast(t('feedback.thanksTeam'), { type: 'ok', timeout: 6000 });
      team.reset();
    });
  });
}

/**
 * Home: a small card asking for a rating, at most once a month, and only once
 * the student has used the Hub on 3 different days (no rating on day one).
 */
export async function maybeAskRating(slot) {
  if (!slot) return;
  const today = new Date().toISOString().slice(0, 10);
  const days = new Set(storage.get(userKey('days-used')) || []);
  days.add(today);
  storage.set(userKey('days-used'), [...days].slice(-10));
  const asked = storage.get(userKey('rating-asked'));
  if (days.size < 3 || (asked && Date.now() - asked < 30 * 864e5)) return;
  let status;
  try { status = await api.get('/feedback/status'); } catch { return; }
  if (!status.askRating || !slot.isConnected) return;
  mount(slot, html`
    <section class="card b-12 rate-ask" aria-labelledby="rate-ask-title">
      <div class="card-head"><h2 id="rate-ask-title">${t('feedback.askTitle')}</h2>
        <button class="btn btn-ghost icon-btn btn-sm" data-later aria-label="${t('feedback.later')}">${icon('x')}</button></div>
      <form data-rate novalidate>
        ${stars('rating', 'home-star')}
        <div class="rate-more" hidden>
          <div class="field"><label for="home-rate-msg">${t('feedback.comment')}</label>
            <textarea class="textarea" id="home-rate-msg" name="message" maxlength="2000" placeholder="${t('feedback.commentPh')}"></textarea></div>
          <button class="btn btn-primary" type="submit">${icon('send')}${t('feedback.rateSend')}</button>
        </div>
      </form>
    </section>`);
  const form = $('[data-rate]', slot);
  // The comment box appears once a star is chosen.
  on(form, 'change', 'input[type=radio]', () => { $('.rate-more', form).hidden = false; });
  wireRating(form, () => mount(slot, html`<section class="card b-12 rate-ask"><p class="rate-done">${icon('check')}${t('feedback.thanksRating')}</p></section>`));
  on(slot, 'click', '[data-later]', () => { storage.set(userKey('rating-asked'), Date.now()); mount(slot, ''); });
}

/** Browser errors → the Worker log (at most 5 per page load, no student data). */
export function reportClientErrors() {
  let left = 5;
  const seen = new Set();
  const post = (message, source, stack) => {
    const key = `${message}|${source}`;
    if (!left || seen.has(key)) return;
    seen.add(key); left--;
    fetch('/api/client-errors', {
      method: 'POST', keepalive: true, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'aivancity-hub' },
      body: JSON.stringify({ message: String(message).slice(0, 300), source: String(source || '').slice(0, 200), stack: String(stack || '').slice(0, 800), page: (location.hash || '#/').slice(1, 60), version: RELEASE }),
    }).catch(() => {});
  };
  addEventListener('error', e => { if (e.message) post(e.message, `${e.filename || ''}:${e.lineno || ''}`, e.error?.stack); });
  addEventListener('unhandledrejection', e => {
    const r = e.reason;
    if (r?.name === 'AbortError' || r instanceof ApiError) return; // expected (offline, cancelled, shown to the student)
    post(r?.message || String(r), 'promise', r?.stack);
  });
}
