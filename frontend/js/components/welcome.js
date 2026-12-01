import { html, mount, $ } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { state, storage, userKey } from '../core/state.js';
import { api } from '../core/api.js';
import { openModal } from './modal.js';
import { installSteps } from './install.js';
import { markReleaseSeen } from './whatsnew.js';
import { isStandalone, isIos, canPromptInstall, promptInstall, pushSupported, currentSubscription, enablePush } from '../core/pwa.js';

/**
 * First launch on a device (same pattern as the O Cœur de la Rue app):
 * 1. what the Hub does, 2. install it, 3. turn on notifications.
 * Shown once per student and per device, always skippable; the install step
 * disappears inside the installed app, and notification permission is only
 * asked when the student presses the button, after the reason is explained.
 */
const DONE_KEY = () => userKey('welcome-v1');

export const shouldWelcome = () => Boolean(state.user) && !storage.get(DONE_KEY());

async function pushStatus() {
  if (!pushSupported()) return isIos() && !isStandalone() ? 'ios' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const server = await api.get('/push').catch(() => null);
  if (!server?.enabled) return 'server-off';
  if (await currentSubscription()) return 'on';
  return { key: server.publicKey };
}

export function openWelcome() {
  const steps = ['hello', ...(isStandalone() ? [] : ['install']), 'notifs'];
  let index = 0;
  let modal;

  const finish = () => { storage.set(DONE_KEY(), true); markReleaseSeen(); modal?.close(); };

  async function paint() {
    const step = steps[index];
    const last = index === steps.length - 1;
    const first = (state.user.name || '').split(' ')[0];
    let body;
    if (step === 'hello') {
      body = html`<h2 class="welcome-title" tabindex="-1">${t('welcome.hello', { name: first })}</h2>
        <p class="muted">${t('welcome.helloLede')}</p>
        <ul class="welcome-list">${[['calendar', 'welcome.f1'], ['cap', 'welcome.f2'], ['sparkles', 'welcome.f3']].map(([ic, key]) => html`<li>${icon(ic)}<span>${t(key)}</span></li>`)}</ul>
        <p class="muted welcome-next">${t('welcome.next4')}</p>`;
    } else if (step === 'install') {
      body = html`<h2 class="welcome-title" tabindex="-1">${t('welcome.installTitle')}</h2>
        <p class="muted">${t('welcome.installLede')}</p>
        ${canPromptInstall() ? html`<button class="btn btn-primary btn-block" data-w="install">${icon('download')}${t('settings.installBtn')}</button>` : installSteps()}`;
    } else {
      body = html`<h2 class="welcome-title" tabindex="-1">${t('welcome.notifTitle')}</h2><p class="muted">${t('welcome.notifLede')}</p><div data-w-push class="welcome-push"><span class="skeleton" style="display:block;height:40px"></span></div>`;
    }
    mount(modal.body, html`
      <div class="welcome-dots" role="progressbar" aria-valuemin="1" aria-valuemax="${steps.length}" aria-valuenow="${index + 1}" aria-label="${t('welcome.progress', { n: index + 1, total: steps.length })}">
        ${steps.map((_, i) => html`<i class="${i <= index ? 'on' : ''}"></i>`)}
      </div>
      <div class="welcome-step">${body}</div>`);
    mount(modal.el.querySelector('.modal-foot'), html`
      ${last ? '' : html`<button class="btn btn-ghost welcome-skip" data-w="done">${t('welcome.skip')}</button>`}
      ${index > 0 ? html`<button class="btn" data-w="back">${t('common.back')}</button>` : ''}
      <button class="btn btn-primary" data-w="${last ? 'done' : 'next'}">${last ? t('welcome.start') : t('welcome.next')}</button>`);
    modal.el.querySelector('.welcome-step h2')?.focus();

    if (step === 'notifs') {
      const el = $('[data-w-push]', modal.body);
      const status = await pushStatus();
      const paintPush = s => {
        if (s === 'on') return mount(el, html`<p class="welcome-ok">${icon('check')}${t('welcome.notifOn')}</p>`);
        if (s === 'denied') return mount(el, html`<p class="muted">${t('settings.notifDenied')}</p>`);
        if (s === 'ios') return mount(el, html`<p class="muted">${t('welcome.notifIos')}</p>`);
        if (s === 'server-off' || s === 'unsupported') return mount(el, html`<p class="muted">${t('welcome.notifLater')}</p>`);
        mount(el, html`<button class="btn btn-primary btn-block" data-w="push">${icon('bell')}${t('settings.notifEnable')}</button>`);
        $('[data-w="push"]', el).addEventListener('click', async e => {
          e.currentTarget.disabled = true;
          try { await enablePush(s.key); paintPush('on'); navigator.vibrate?.(10); }
          catch (err) { paintPush(err.code === 'denied' ? 'denied' : 'unsupported'); }
        });
      };
      paintPush(status);
    }
  }

  modal = openModal({
    title: t('welcome.title'),
    body: '',
    footer: html`<span></span>`,
    onClose: () => { storage.set(DONE_KEY(), true); markReleaseSeen(); },
    onMount: dialog => {
      dialog.classList.add('welcome');
      dialog.addEventListener('click', async e => {
        const b = e.target.closest('[data-w]');
        if (!b) return;
        const a = b.dataset.w;
        if (a === 'next') { index++; return paint(); }
        if (a === 'back') { index = Math.max(0, index - 1); return paint(); }
        if (a === 'done') return finish();
        if (a === 'install') {
          await promptInstall();
          index++;
          return paint();
        }
      });
    },
  });
  paint();
}

/** Called after each navigation: opens the guide once, on the first signed-in screen. */
export function maybeWelcome(route) {
  if (route?.public || !shouldWelcome() || document.querySelector('dialog[open]')) return;
  setTimeout(() => { if (shouldWelcome() && !document.querySelector('dialog[open]')) openWelcome(); }, 600);
}
