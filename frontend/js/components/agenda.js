import { html, mount, $, setBusy, showFieldErrors } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { state } from '../core/state.js';
import { api } from '../core/api.js';
import { openModal } from './modal.js';
import { toast } from './toast.js';
import { track } from '../core/analytics.js';

/**
 * « Connecter ton agenda » in two short screens, for a student who has never
 * heard of iCal: 1. where is your timetable (intranet, Outlook, Google),
 * 2. the exact steps for that place, a « Coller » button and one « Connecter ».
 * The link is tested by the server before it is saved, as before.
 */
const SOURCES = [
  { id: 'aimara', icon: 'cap' },
  { id: 'outlook', icon: 'mail' },
  { id: 'google', icon: 'calendar' },
];

export async function saveAgendaUrl(url) {
  const { prefs } = await api.put('/me/prefs', { icsUrl: url });
  state.prefs = prefs;
  return prefs;
}

/** Opens the guided setup. `onDone()` runs after a successful connection. */
export function openAgendaSetup({ onDone } = {}) {
  let source = null;
  let connected = false;
  let modal;

  const paint = () => {
    const foot = modal.el.querySelector('.modal-foot');
    if (connected) {
      mount(modal.body, html`<div class="agenda-done">
        <span class="agenda-done-icon" aria-hidden="true">${icon('check')}</span>
        <h3 tabindex="-1">${t('agenda.doneTitle')}</h3>
        <p class="muted">${t('agenda.doneBody')}</p></div>`);
      mount(foot, html`<a class="btn" href="#/schedule" data-close>${t('agenda.seeSchedule')}</a><button class="btn btn-primary" data-close>${t('agenda.finish')}</button>`);
      modal.body.querySelector('h3')?.focus();
      return;
    }
    if (!source) {
      mount(modal.body, html`
        <p class="muted agenda-lede">${t('agenda.lede')}</p>
        <p class="agenda-q" tabindex="-1">${t('agenda.where')}</p>
        <div class="agenda-sources">${SOURCES.map(s => html`
          <button class="agenda-source" type="button" data-source="${s.id}">
            <span class="tile-icon" aria-hidden="true">${icon(s.icon)}</span>
            <span class="agenda-source-text"><b>${t(`agenda.src.${s.id}.name`)}</b><small>${t(`agenda.src.${s.id}.sub`)}</small></span>
            ${icon('chevronRight')}
          </button>`)}</div>
        <p class="faint agenda-tip">${icon('info')}<span>${t('agenda.pcTip')}</span></p>`);
      mount(foot, html`<button class="btn" data-close>${t('agenda.later')}</button>`);
      modal.body.querySelector('.agenda-q')?.focus();
      return;
    }
    const steps = t(`agenda.src.${source}.steps`);
    const canPaste = Boolean(navigator.clipboard?.readText);
    mount(modal.body, html`
      <p class="eyebrow">${t(`agenda.src.${source}.name`)}</p>
      <ol class="install-steps agenda-steps">${steps.map((s, i) => html`<li><span class="install-num" aria-hidden="true">${i + 1}</span><span>${s}</span></li>`)}</ol>
      <form data-agenda-form novalidate>
        <div class="field">
          <label for="agenda-url">${t('agenda.pasteLabel')}</label>
          <div class="agenda-paste">
            <input class="input mono" id="agenda-url" name="icsUrl" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://…">
            ${canPaste ? html`<button class="btn" type="button" data-paste>${icon('copy')}${t('agenda.paste')}</button>` : ''}
          </div>
          <span class="hint">${t('agenda.pasteHint')}</span>
        </div>
      </form>`);
    mount(foot, html`<button class="btn" data-back>${t('common.back')}</button><button class="btn btn-primary" data-connect>${icon('link')}${t('agenda.connect')}</button>`);
  };

  const connect = async btn => {
    const form = $('[data-agenda-form]', modal.body);
    const value = form.icsUrl.value.trim();
    if (!value) return showFieldErrors(form, { icsUrl: t('agenda.empty') });
    setBusy(btn, true);
    try {
      await saveAgendaUrl(value);
      track('agenda.connect', { source });
      connected = true;
      toast(t('settings.icsSaved'), { type: 'ok' });
      paint();
      onDone?.();
    } catch (err) {
      showFieldErrors(form, { icsUrl: err.message });
    } finally {
      if (btn.isConnected) setBusy(btn, false);
    }
  };

  modal = openModal({
    title: t('agenda.title'),
    body: '',
    footer: html`<span></span>`,
    onMount: dialog => {
      dialog.classList.add('agenda-modal');
      dialog.addEventListener('click', async e => {
        const pick = e.target.closest('[data-source]');
        if (pick) { source = pick.dataset.source; return paint(); }
        if (e.target.closest('[data-back]')) { source = null; return paint(); }
        const go = e.target.closest('[data-connect]');
        if (go) return connect(go);
        if (e.target.closest('[data-paste]')) {
          try { $('#agenda-url', dialog).value = (await navigator.clipboard.readText()).trim(); } catch { toast(t('errors.clipboard'), { type: 'error' }); }
        }
      });
      dialog.addEventListener('submit', e => { e.preventDefault(); const go = $('[data-connect]', dialog); if (go) connect(go); });
    },
  });
  paint();
  return modal;
}
