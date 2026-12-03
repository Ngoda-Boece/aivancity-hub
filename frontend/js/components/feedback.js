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
import { openModal } from './modal.js';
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

/* ------------------------------------------------------------ photos */

const MAX_PHOTOS = 3;
const MAX_SIDE = 1600;

/** Any image the browser can read → a JPEG Blob (max 1600 px, EXIF dropped) + a small preview. */
async function toJpeg(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  let blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.82));
  if (blob && blob.size > 1400 * 1024) blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.6));
  if (!blob) throw new Error('encode');
  const thumb = document.createElement('canvas');
  const ts = 160 / Math.max(canvas.width, canvas.height);
  thumb.width = Math.round(canvas.width * ts);
  thumb.height = Math.round(canvas.height * ts);
  thumb.getContext('2d').drawImage(canvas, 0, 0, thumb.width, thumb.height);
  return { blob, preview: thumb.toDataURL('image/jpeg', 0.7) };
}

async function uploadPhoto(id, blob) {
  const res = await fetch(`/api/feedback/${encodeURIComponent(id)}/photos`, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'X-Requested-With': 'aivancity-hub', 'Content-Type': 'image/jpeg' },
    body: blob,
  });
  if (!res.ok) throw new Error(`photo ${res.status}`);
}

function wirePhotos(form) {
  const photos = [];
  const box = $('[data-photos]', form);
  const add = $('[data-photo-add]', form);
  const paint = () => {
    mount(box, html`${photos.map((p, i) => html`<figure class="fb-photo">
      <img src="${p.preview}" alt="${t('feedback.photoAlt', { n: i + 1 })}">
      <button type="button" class="btn btn-ghost icon-btn btn-sm" data-photo-remove="${i}" aria-label="${t('feedback.photoRemove', { n: i + 1 })}">${icon('x')}</button>
    </figure>`)}`);
    add.hidden = photos.length >= MAX_PHOTOS;
  };
  on(form, 'click', '[data-photo-remove]', (_e, b) => { photos.splice(Number(b.dataset.photoRemove), 1); paint(); });
  $('[data-photo-input]', form).addEventListener('change', async e => {
    const input = e.target;
    const files = [...input.files].slice(0, MAX_PHOTOS - photos.length);
    if (input.files.length > files.length) toast(t('feedback.photoMax', { n: MAX_PHOTOS }), { type: 'error' });
    input.value = '';
    for (const f of files) {
      try { photos.push(await toJpeg(f)); } catch { toast(t('feedback.photoBad'), { type: 'error' }); }
    }
    paint();
  });
  return { list: () => photos, clear: () => { photos.length = 0; paint(); } };
}

async function send(form, body, done) {
  const btn = $('button[type=submit]', form);
  setBusy(btn, true);
  try {
    const res = await api.post('/feedback', { ...body, meta: meta() });
    await done(res);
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
        <div class="field fb-photos-field">
          <span class="label">${t('feedback.photos')}</span>
          <div class="fb-photos" data-photos></div>
          <label class="btn btn-sm fb-photo-add" data-photo-add>${icon('camera')}${t('feedback.photoAdd')}
            <input type="file" accept="image/*" multiple class="sr-only" data-photo-input></label>
          <p class="faint fb-photo-hint">${t('feedback.photoHint', { n: MAX_PHOTOS })}</p>
        </div>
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
  const teamPhotos = wirePhotos(team);
  team.addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(team);
    const message = String(fd.get('message') || '').trim();
    if (message.length < 5) { showFieldErrors(team, { message: t('feedback.tooShort') }); return; }
    send(team, { kind: fd.get('kind'), message }, async res => {
      let failed = 0;
      for (const p of teamPhotos.list()) {
        if (res?.id == null) { failed++; continue; }
        try { await uploadPhoto(res.id, p.blob); } catch { failed++; }
      }
      if (failed) toast(t('feedback.photoFailed', { n: failed }), { type: 'error', timeout: 8000 });
      else toast(t('feedback.thanksTeam'), { type: 'ok', timeout: 6000 });
      team.reset();
      document.dispatchEvent(new CustomEvent('hub:feedback-sent'));
      teamPhotos.clear();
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

/* ---------------------------------------------------- the team's answers */

const fmtDay = ts => new Date(ts).toLocaleDateString(getLang() === 'en' ? 'en-GB' : 'fr-FR', { day: 'numeric', month: 'short' });
const KIND_ICON = { bug: 'alert', idea: 'sparkles', other: 'mail' };

async function markSeen(items) {
  for (const it of items) await api.post(`/feedback/${encodeURIComponent(it.id)}/seen`).catch(() => {});
}

/** Settings › « Mes messages » : what the student wrote and what the team answered. */
export async function paintMyMessages(el, badgeEl) {
  if (!el) return;
  let data;
  try { data = await api.get('/feedback/mine'); } catch { mount(el, ''); return; }
  if (badgeEl) mount(badgeEl, data.unread ? html`<span class="badge badge-ok">${t('feedback.replyNew', { n: data.unread })}</span>` : '');
  mount(el, html`
    <div class="card-head"><h2>${t('feedback.mineTitle')}</h2></div>
    ${data.items.length ? html`<ul class="my-msgs">${data.items.map(it => html`
      <li class="${it.unread ? 'is-unread' : ''}">
        <div class="my-msg">${icon(KIND_ICON[it.kind] || 'mail')}<div><small>${fmtDay(it.created)} · ${t(`feedback.kinds.${it.kind}`)}</small><p>${it.message}</p></div></div>
        ${it.reply ? html`<div class="my-reply"><small>${t('feedback.replyFrom')} · ${fmtDay(it.replied)}</small><p>${it.reply}</p></div>`
          : html`<p class="faint my-wait">${t('feedback.replyWaiting')}</p>`}
      </li>`)}</ul>`
      : html`<p class="muted">${t('feedback.mineEmpty')}</p>`}`);
  const unread = data.items.filter(i => i.unread);
  // Opening the list counts as reading only when the section is visible.
  const group = el.closest('details');
  const read = () => { if (unread.length) markSeen(unread.splice(0)).then(() => badgeEl && mount(badgeEl, '')); };
  if (!group || group.open) read();
  else group.addEventListener('toggle', () => group.open && read(), { once: true });
}

let repliesChecked = false;
/** Once per app launch: shows the team's new answers in a window (after « Quoi de neuf » if both). */
export function maybeShowReplies(route) {
  if (repliesChecked || route?.public || route?.view === 'settings') return;
  repliesChecked = true;
  setTimeout(async () => {
    let data;
    try { data = await api.get('/feedback/mine'); } catch { return; }
    const unread = data.items.filter(i => i.unread);
    if (!unread.length) return;
    const show = () => openModal({
      title: t('feedback.replyTitle'),
      body: html`<ul class="my-msgs">${unread.map(it => html`<li>
        <div class="my-msg">${icon(KIND_ICON[it.kind] || 'mail')}<div><small>${t('feedback.replyYou')} · ${fmtDay(it.created)}</small><p>${it.message}</p></div></div>
        <div class="my-reply"><small>${t('feedback.replyFrom')} · ${fmtDay(it.replied)}</small><p>${it.reply}</p></div></li>`)}</ul>`,
      footer: html`<button class="btn btn-primary" data-close>${t('feedback.replyOk')}</button>`,
      onClose: () => markSeen(unread),
    });
    // Never on top of another window: wait for it to close.
    const open = document.querySelector('dialog[open]');
    if (open) open.addEventListener('close', () => setTimeout(show, 400), { once: true });
    else show();
  }, 1500);
}
