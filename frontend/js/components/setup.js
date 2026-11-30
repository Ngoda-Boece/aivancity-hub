import { html, mount, $, on } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { state, storage, userKey } from '../core/state.js';
import { isStandalone, pushSupported, currentSubscription } from '../core/pwa.js';
import { openInstallGuide } from './install.js';

/**
 * « Bien démarrer » : the four things a student can connect by himself, with
 * their real state and one action each. Services that only the school can turn
 * on are listed apart, so an « Off » never looks like the student's fault.
 */
export async function setupSteps() {
  const sub = pushSupported() ? await currentSubscription().catch(() => null) : null;
  let decks = 0;
  try { decks = (storage.get(userKey('revision-summary'), null)?.decks || []).length; } catch { /* none */ }
  return [
    { id: 'install', icon: 'download', done: isStandalone(), action: 'install' },
    { id: 'notifs', icon: 'bell', done: Boolean(sub), href: '#/settings#notifications' },
    { id: 'agenda', icon: 'calendar', done: Boolean(state.prefs?.icsUrl || state.capabilities?.outlook), href: '#/settings#calendar' },
    { id: 'revise', icon: 'target', done: decks > 0 && Boolean(storage.get(userKey('revision-started'), false)), href: '#/revise' },
  ];
}

export const SCHOOL_SERVICES = [['outlook', 'calendar'], ['emailDelivery', 'mail'], ['aipoints', 'trophy'], ['schoolCalendar', 'link'], ['scraping', 'refresh']];

function stepRow(s) {
  const label = t(`setup.steps.${s.id}.title`);
  const hint = s.done ? t(`setup.steps.${s.id}.done`) : t(`setup.steps.${s.id}.hint`);
  const action = s.done ? html`<span class="badge badge-ok">${icon('check')}${t('setup.doneBadge')}</span>`
    : s.action === 'install' ? html`<button class="btn btn-sm btn-primary" data-setup-install>${t(`setup.steps.${s.id}.cta`)}</button>`
      : html`<a class="btn btn-sm btn-primary" href="${s.href}">${t(`setup.steps.${s.id}.cta`)}</a>`;
  return html`<li class="setup-step ${s.done ? 'is-done' : ''}">
    <span class="setup-check" aria-hidden="true">${icon(s.done ? 'check' : s.icon)}</span>
    <div class="row-main"><div class="row-title">${label}</div><div class="row-sub">${hint}</div></div>
    ${action}</li>`;
}

/** Checklist body (used in Paramètres and on the home card). */
export async function paintSetup(el, { compact = false } = {}) {
  const steps = await setupSteps();
  const done = steps.filter(s => s.done).length;
  mount(el, html`
    ${compact ? '' : html`<p class="muted" style="margin-bottom:12px">${t('setup.lede')}</p>`}
    <div class="setup-progress"><div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${steps.length}" aria-valuenow="${done}" aria-label="${t('setup.progressAria', { n: done, total: steps.length })}"><span style="width:${Math.round(done / steps.length * 100)}%"></span></div><span>${done}/${steps.length}</span></div>
    <ol class="setup-steps">${steps.map(stepRow)}</ol>`);
  $('[data-setup-install]', el)?.addEventListener('click', openInstallGuide);
  return { done, total: steps.length };
}

/** Home card: shown until the four steps are done, or hidden on request. */
export async function mountSetupCard(slot) {
  if (!slot || storage.get(userKey('setup-hidden'), false)) return;
  const steps = await setupSteps();
  const done = steps.filter(s => s.done).length;
  if (done === steps.length) return;
  slot.hidden = false;
  mount(slot, html`<div class="card-head"><h2>${t('setup.title')}</h2><button class="btn btn-ghost btn-sm" data-setup-hide>${t('setup.hide')}</button></div><div data-setup-body></div>`);
  await paintSetup($('[data-setup-body]', slot), { compact: true });
  on(slot, 'click', '[data-setup-hide]', () => { storage.set(userKey('setup-hidden'), true); slot.hidden = true; });
}
