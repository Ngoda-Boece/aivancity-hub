import { html } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { state, storage, userKey } from '../core/state.js';
import { openModal } from './modal.js';

/**
 * « Quoi de neuf » : shown once per release to a returning student, when he
 * comes back to the app. New students get the first-launch guide instead
 * (it marks the release as seen). Bump RELEASE and the list in i18n to announce
 * the next update.
 */
export const RELEASE = '2026-12-06-rappels-taches';
const KEY = () => userKey('release-seen');

export const markReleaseSeen = () => storage.set(KEY(), RELEASE);

/**
 * Only the items the student has not seen yet: each item carries the release
 * that brought it (`since`: the RELEASE string, or just its YYYY-MM-DD), compared
 * with the last release he closed (string order; same-day suffixes must sort
 * in release order). Unknown last release (other device, cleared storage):
 * only the latest day. At most MAX_ITEMS, newest first, so old news never
 * come back on every update.
 */
const MAX_ITEMS = 5;
export function unseenItems(seen, items = t('whatsnew.items'), release = RELEASE) {
  const from = typeof seen === 'string' ? seen : null;
  const latest = release.slice(0, 10);
  const fresh = items.filter(it => (from ? it.since > from : String(it.since).startsWith(latest)));
  return fresh.slice(0, MAX_ITEMS);
}

export function maybeWhatsNew(route) {
  if (route?.public || !state.user) return;
  if (!storage.get(userKey('welcome-v1'))) return; // new student: the welcome guide comes first
  if (storage.get(KEY()) === RELEASE || document.querySelector('dialog[open]')) return;
  setTimeout(() => {
    if (document.querySelector('dialog[open]') || storage.get(KEY()) === RELEASE) return;
    const items = unseenItems(storage.get(KEY()));
    if (!items.length) return markReleaseSeen();
    openModal({
      title: t('whatsnew.title'),
      body: html`<p class="muted" style="margin-bottom:14px">${t('whatsnew.lede')}</p>
        <ul class="whatsnew-list">${items.map(it => html`<li>${icon(it.icon)}<div><strong>${it.title}</strong><span>${it.body}</span></div></li>`)}</ul>`,
      footer: html`<a class="btn" href="${t('whatsnew.ctaHref')}" data-close>${t('whatsnew.cta')}</a><button class="btn btn-primary" data-close>${t('whatsnew.ok')}</button>`,
      onClose: markReleaseSeen,
      onMount: dialog => dialog.classList.add('whatsnew'),
    });
  }, 700);
}
