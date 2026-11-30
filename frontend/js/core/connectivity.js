import { html, mount } from './dom.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import { toast } from '../components/toast.js';
import { isStandalone } from './pwa.js';

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Offline banner: says plainly that what is shown may be out of date, and
 * refreshes the current screen as soon as the network is back (no manual
 * reload, no lost scroll position on other screens).
 */
export function watchConnectivity(refresh) {
  let bar = null;
  const show = () => {
    if (bar) return;
    bar = document.createElement('div');
    bar.className = 'net-banner';
    bar.setAttribute('role', 'status');
    mount(bar, html`${icon('wifiOff')}<span><strong>${t('net.offlineTitle')}</strong> ${t('net.offlineBody')}</span>`);
    document.body.append(bar);
    document.documentElement.classList.add('is-offline');
  };
  const hide = () => {
    if (!bar) return;
    bar.remove();
    bar = null;
    document.documentElement.classList.remove('is-offline');
    toast(t('net.back'), { type: 'ok', timeout: 2500 });
    refresh();
  };
  window.addEventListener('offline', show);
  window.addEventListener('online', hide);
  if (navigator.onLine === false) show();
}

/**
 * Pull-to-refresh, only in the installed app: Android and iOS turn off the
 * browser's own gesture in standalone mode, so without this a student has no
 * way to refresh. Starts only when the page is scrolled to the very top and
 * no dialog is open; vertical intent only, so horizontal swipes stay free.
 */
export function enablePullToRefresh(refresh) {
  if (!isStandalone() || !('ontouchstart' in window)) return;
  const THRESHOLD = 72;
  const MAX = 110;
  const ind = document.createElement('div');
  ind.className = 'ptr';
  ind.setAttribute('aria-hidden', 'true');
  mount(ind, html`<span class="ptr-icon">${icon('refresh')}</span>`);
  document.body.append(ind);

  let startY = null;
  let startX = 0;
  let dy = 0;
  let busy = false;

  const paint = () => {
    const pull = Math.min(dy * 0.5, MAX);
    ind.style.transform = `translate(-50%, ${pull - 48}px)`;
    ind.style.opacity = String(Math.min(pull / THRESHOLD, 1));
    ind.classList.toggle('is-armed', dy * 0.5 >= THRESHOLD);
    if (!reducedMotion()) ind.firstElementChild.style.transform = `rotate(${pull * 3}deg)`;
  };
  const reset = () => {
    startY = null;
    dy = 0;
    ind.classList.remove('is-armed', 'is-loading');
    ind.style.transform = '';
    ind.style.opacity = '0';
  };

  window.addEventListener('touchstart', e => {
    if (busy || e.touches.length !== 1 || window.scrollY > 0 || document.querySelector('dialog[open]')) return;
    if (e.target.closest('input, textarea, select, [data-scroll], .todo-list, .week-grid')) return;
    startY = e.touches[0].clientY;
    startX = e.touches[0].clientX;
  }, { passive: true });

  window.addEventListener('touchmove', e => {
    if (startY == null) return;
    const y = e.touches[0].clientY - startY;
    const x = Math.abs(e.touches[0].clientX - startX);
    if (y <= 0 || x > y || window.scrollY > 0) { if (dy) reset(); else startY = null; return; }
    dy = y;
    paint();
  }, { passive: true });

  window.addEventListener('touchend', async () => {
    if (startY == null) return;
    if (dy * 0.5 < THRESHOLD) return reset();
    busy = true;
    ind.classList.add('is-loading');
    ind.style.transform = `translate(-50%, ${THRESHOLD - 48}px)`;
    navigator.vibrate?.(8);
    try { await refresh(); } finally {
      setTimeout(() => { busy = false; reset(); }, 350);
    }
  }, { passive: true });
}
