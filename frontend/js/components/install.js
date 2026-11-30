import { html, mount, $ } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { storage, userKey } from '../core/state.js';
import { openModal } from './modal.js';
import { isStandalone, isIos, canPromptInstall, promptInstall, onInstallChange } from '../core/pwa.js';

/**
 * Install guidance that matches the student's phone and browser. Chrome and
 * Edge on Android/desktop fire `beforeinstallprompt` (one-tap install); Brave,
 * Samsung Internet, Firefox and every iOS browser need a manual path, so we
 * show the exact menu entries for that browser instead of a generic sentence.
 */
export function installTarget() {
  const ua = navigator.userAgent;
  const os = isIos() ? 'ios' : /android/i.test(ua) ? 'android' : 'desktop';
  let browser = 'other';
  if (navigator.brave) browser = 'brave';
  else if (/SamsungBrowser/i.test(ua)) browser = 'samsung';
  else if (/firefox|fxios/i.test(ua)) browser = 'firefox';
  else if (/edg/i.test(ua)) browser = 'edge';
  else if (/crios|chrome|chromium/i.test(ua)) browser = 'chrome';
  else if (/safari/i.test(ua)) browser = 'safari';
  return { os, browser };
}

/** i18n key of the step list for this device. */
function stepsKey({ os, browser }) {
  if (os === 'ios') return 'install.steps.ios';
  if (os === 'android') {
    if (browser === 'brave') return 'install.steps.androidBrave';
    if (browser === 'samsung') return 'install.steps.androidSamsung';
    if (browser === 'firefox') return 'install.steps.androidFirefox';
    return 'install.steps.androidChrome';
  }
  if (browser === 'safari') return 'install.steps.macSafari';
  if (browser === 'firefox') return 'install.steps.desktopFirefox';
  return 'install.steps.desktopChromium';
}

const BROWSER_NAMES = { brave: 'Brave', samsung: 'Samsung Internet', firefox: 'Firefox', edge: 'Edge', chrome: 'Chrome', safari: 'Safari', other: '' };
const OS_NAMES = { ios: 'iPhone', android: 'Android', desktop: '' };

export function deviceLabel(target = installTarget()) {
  return [BROWSER_NAMES[target.browser], OS_NAMES[target.os]].filter(Boolean).join(' · ');
}

function stepsList(target) {
  const steps = t(stepsKey(target));
  return html`<ol class="install-steps">${steps.map((s, i) => html`<li><span class="install-num" aria-hidden="true">${i + 1}</span><span>${s}</span></li>`)}</ol>`;
}

/** Device label + numbered steps, reused by the first-launch guide. */
export function installSteps(target = installTarget()) {
  return html`<p class="eyebrow install-device">${t('install.forDevice', { device: deviceLabel(target) || t('install.thisBrowser') })}</p>${stepsList(target)}`;
}

/** Card body used in Paramètres: installed, one-tap button, or the right manual steps. */
export function paintInstallCard(el) {
  if (!el) return () => {};
  const paint = () => {
    if (isStandalone()) return mount(el, html`<div class="notice notice-ok">${icon('check')}<div>${t('settings.installed')}</div></div>`);
    const target = installTarget();
    mount(el, html`<p class="muted" style="margin-bottom:12px">${t('settings.installLede')}</p>
      ${canPromptInstall()
        ? html`<button class="btn btn-primary" data-install-now>${icon('download')}${t('settings.installBtn')}</button>`
        : html`<p class="eyebrow install-device">${t('install.forDevice', { device: deviceLabel(target) || t('install.thisBrowser') })}</p>${stepsList(target)}`}`);
    $('[data-install-now]', el)?.addEventListener('click', async () => { await promptInstall(); paint(); });
  };
  paint();
  return onInstallChange(paint);
}

/** Sheet opened from the home banner and the "Plus" menu. */
export function openInstallGuide() {
  const target = installTarget();
  openModal({
    title: t('install.title'),
    body: html`<div class="install-sheet">
      <p class="muted">${t('install.lede')}</p>
      ${canPromptInstall() ? '' : html`<p class="eyebrow install-device">${t('install.forDevice', { device: deviceLabel(target) || t('install.thisBrowser') })}</p>${stepsList(target)}`}
    </div>`,
    footer: canPromptInstall()
      ? html`<button class="btn btn-primary" data-install-now>${icon('download')}${t('settings.installBtn')}</button>`
      : html`<button class="btn" data-close>${t('install.done')}</button>`,
    onMount: (dialog, close) => {
      $('[data-install-now]', dialog)?.addEventListener('click', async () => { await promptInstall(); close(); });
    },
  });
}

const SNOOZE_KEY = 'install-banner-until';
const SNOOZE_DAYS = 7;

/** Discreet invitation at the top of "Aujourd'hui", phones only, until installed or dismissed. */
export function mountInstallBanner(container) {
  const phone = installTarget().os !== 'desktop';
  // Not during the first-launch guide (it already covers installing), and "Plus tard" means 7 days.
  if (!phone || isStandalone() || !storage.get(userKey('welcome-v1')) || Number(storage.get(userKey(SNOOZE_KEY), 0)) > Date.now()) return;
  const el = document.createElement('div');
  el.className = 'notice notice-info install-banner';
  el.setAttribute('role', 'region');
  el.setAttribute('aria-label', t('install.title'));
  mount(el, html`${icon('download')}<div><strong>${t('install.bannerTitle')}</strong>${t('install.bannerBody')}</div>
    <div class="actions"><button class="btn btn-sm btn-primary" data-install-open>${t('install.bannerCta')}</button><button class="btn btn-ghost btn-sm" data-dismiss>${t('install.later')}</button></div>`);
  container.prepend(el);
  $('[data-install-open]', el).addEventListener('click', () => (canPromptInstall() ? promptInstall() : openInstallGuide()));
  $('[data-dismiss]', el).addEventListener('click', () => {
    storage.set(userKey(SNOOZE_KEY), Date.now() + SNOOZE_DAYS * 864e5);
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 200);
  });
  onInstallChange(() => { if (isStandalone()) el.remove(); });
}
