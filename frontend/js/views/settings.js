import { html, mount, $, on, setBusy, initials, showFieldErrors, formData } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t, getLang } from '../core/i18n.js';
import { state, storage, emit } from '../core/state.js';
import { api } from '../core/api.js';
import { getThemePref, setTheme } from '../core/theme.js';
import { logout } from '../core/session.js';
import { rerender } from '../core/router.js';
import { toast, toastError } from '../components/toast.js';
import { confirmDialog } from '../components/modal.js';
import { paintInstallCard } from '../components/install.js';
import { paintSetup, SCHOOL_SERVICES } from '../components/setup.js';
import { openAgendaSetup, saveAgendaUrl } from '../components/agenda.js';
import { paintFeedbackCards, paintMyMessages } from '../components/feedback.js';
import { paintUsageCard } from '../components/usagecard.js';
import { track } from '../core/analytics.js';
import {
  isStandalone, isIos,
  pushSupported, currentSubscription, enablePush, disablePush,
} from '../core/pwa.js';

/**
 * One foldable section of the settings page (retour du 01/12 : « page trop longue »).
 * Closed by default; a deep link (#/settings#calendar) opens the section that holds it.
 */
const group = (id, ic, body, badge = '') => html`
  <details class="settings-group" id="g-${id}" data-group="${id}">
    <summary>
      <span class="tile-icon">${icon(ic)}</span>
      <span class="settings-group-text"><b>${t(`settings.groups.${id}.title`)}</b><small>${t(`settings.groups.${id}.hint`)}</small></span>
      ${badge}${icon('chevronRight')}
    </summary>
    <div class="settings-group-body">${body}</div>
  </details>`;

export default function settingsView({ container, anchor }) {
  const u = state.user;
  const caps = state.capabilities;
  let pollTimer = null;


  mount(container, html`
    <header class="page-head">
      <div><span class="eyebrow"><span class="dot"></span>${t('settings.eyebrow')}</span><h1>${t('nav.settings')}</h1></div>
    </header>

    <div class="settings">
      <section class="card profile-card">
        <span class="avatar avatar-lg" data-profile-avatar>${initials(u.name)}</span>
        <div class="row-main">
          <h2 data-profile-name>${u.name}</h2>
          <p class="muted truncate profile-email" title="${u.email}">${u.email}</p>
          <span class="badge ${u.provider === 'microsoft' ? 'badge-ok' : 'badge-warn'}" style="margin-top:8px">${u.provider === 'microsoft' ? t('settings.providerMs') : t('settings.providerLocal')}</span>
        </div>
        <button class="btn" data-logout>${icon('logout')}${t('settings.logout')}</button>
      </section>

      ${group('account', 'user', html`
      <section class="card">
        <form data-name novalidate>
          <div class="field" style="margin-bottom:0">
            <label for="display-name">${t('settings.nameLabel')}</label>
            <div class="name-row">
              <input class="input" id="display-name" name="name" value="${u.name}" minlength="2" maxlength="60" autocomplete="name" enterkeyhint="done" required>
              <span class="save-state" data-name-state aria-live="polite"></span>
            </div>
            <span class="hint">${t('settings.nameHint')}</span>
          </div>
        </form>
      </section>

      ${u.provider === 'local' ? html`
      <section class="card">
        <div class="card-head"><h2>${t('settings.password')}</h2></div>
        <p class="muted" style="margin-bottom:16px">${t('settings.passwordLede')}</p>
        <form data-password novalidate>
          <input type="email" name="username" value="${u.email}" autocomplete="username" hidden>
          <div class="field">
            <label for="pw-current">${t('settings.passwordCurrent')}</label>
            <input class="input" id="pw-current" name="current" type="password" autocomplete="current-password" required>
          </div>
          <div class="field">
            <label for="pw-next">${t('settings.passwordNext')}</label>
            <input class="input" id="pw-next" name="next" type="password" autocomplete="new-password" minlength="8" maxlength="128" required>
          </div>
          <button class="btn btn-primary" type="submit">${t('settings.passwordSave')}</button>
        </form>
      </section>` : ''}`)}

      ${group('agenda', 'calendar', html`
      <section class="card" id="calendar">
        <div class="card-head"><h2>${t('settings.calendar')}</h2>${state.prefs.icsUrl || caps.outlook ? html`<span class="badge badge-ok">${icon('check')}${caps.outlook && !state.prefs.icsUrl ? 'Outlook' : t('agenda.connectedAs')}</span>` : html`<span class="badge">${t('agenda.notConnected')}</span>`}</div>
        ${caps.outlook ? html`<div class="notice notice-ok" style="margin-bottom:16px">${icon('check')}<div>${t('settings.outlookOn')}</div></div>` : ''}
        <p class="muted" style="margin-bottom:16px">${t('agenda.lede')}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${state.prefs.icsUrl
            ? html`<button class="btn" type="button" data-agenda-open>${icon('link')}${t('agenda.change')}</button><button class="btn btn-danger" type="button" data-ics-remove>${t('settings.icsRemove')}</button>`
            : html`<button class="btn btn-primary" type="button" data-agenda-open>${icon('calendar')}${t('agenda.start')}</button>`}
        </div>
      </section>`, state.prefs.icsUrl || caps.outlook ? '' : html`<span class="badge">${t('agenda.notConnected')}</span>`)}

      ${group('display', 'sun', html`
      <section class="card">
        <div class="card-head"><h2>${t('settings.prefs')}</h2></div>
        <p class="muted" style="margin-bottom:8px">${t('settings.prefsLede')}</p>
        <div class="setting-row">
          <div><b>${t('settings.language')}</b><small>${t('settings.languageHint')}</small></div>
          <div class="segmented">
            <button data-lang="fr" aria-pressed="${getLang() === 'fr'}">Français</button>
            <button data-lang="en" aria-pressed="${getLang() === 'en'}">English</button>
          </div>
        </div>
        <div class="setting-row">
          <div><b>${t('settings.theme')}</b><small>${t('settings.themeHint')}</small></div>
          <div class="segmented" data-themes>
            ${['system', 'light', 'dark'].map(m => html`<button data-theme-mode="${m}" aria-pressed="${getThemePref() === m}">${t(`settings.themes.${m}`)}</button>`)}
          </div>
        </div>
      </section>`)}

      ${group('notif', 'bell', html`
      <section class="card" id="notifications">
        <div class="card-head"><h2>${t('settings.notif')}</h2><span data-push-badge></span></div>
        <p class="muted" style="margin-bottom:16px">${t('settings.notifLede')}</p>
        <div data-push></div>
      </section>`)}

      ${group('app', 'download', html`
      <section class="card" id="install">
        <div class="card-head"><h2>${t('settings.install')}</h2></div>
        <div data-install></div>
      </section>

      ${caps.scraping ? html`
      <section class="card">
        <div class="card-head"><h2>${t('settings.sync')}</h2><span data-sync-status></span></div>
        <p class="muted" style="margin-bottom:16px">${t('settings.syncLede')}</p>
        <button class="btn" data-sync>${icon('refresh')}${t('settings.syncNow')}</button>
      </section>` : ''}

      <section class="card" id="setup">
        <div class="card-head"><h2>${t('setup.title')}</h2></div>
        <div data-setup></div>
      </section>

      <section class="card">
        <div class="card-head"><h2>${t('setup.schoolTitle')}</h2></div>
        <p class="muted" style="margin-bottom:12px">${t('setup.schoolLede')}</p>
        <div class="rows">${SCHOOL_SERVICES.map(([k, ic]) => html`
          <div class="row"><div class="tile-icon">${icon(ic)}</div>
            <div class="row-main"><div class="row-title">${t(`settings.cap.${k}`)}</div><div class="row-sub">${t(`settings.capHint.${k}`)}</div></div>
            <span class="badge ${caps[k] ? 'badge-ok' : ''}">${caps[k] ? t('settings.on') : t(k === 'scraping' ? 'setup.localOnly' : 'setup.notYet')}</span></div>`)}</div>
      </section>`)}

      ${group('help', 'mail', html`
      <section class="card" id="mes-messages"><div data-my-messages></div></section>
      <div data-feedback style="display:contents"></div>`, html`<span data-unread-badge></span>`)}

      ${group('privacy', 'info', html`
      <div data-usage style="display:contents"></div>
      <section class="card">
        <div class="card-head"><h2>${t('settings.data')}</h2></div>
        <p class="muted" style="margin-bottom:8px">${t('settings.dataLede')}</p>
        <div class="setting-row">
          <div><b>${t('settings.clear')}</b><small>${t('settings.clearHint')}</small></div>
          <button class="btn btn-danger" data-clear>${icon('trash')}${t('settings.clearBtn')}</button>
        </div>
      </section>
      <section class="card" id="confidentialite">
        <div class="card-head"><h2>${t('settings.privacyTitle')}</h2></div>
        <ul class="usage-facts">
          ${['server', 'ai', 'others', 'team', 'copies', 'browser', 'erase'].map(k => html`<li>${icon('info')}<span><b>${t(`settings.privacy.${k}.title`)}</b> ${t(`settings.privacy.${k}.body`)}</span></li>`)}
        </ul>
      </section>`)}

      <details class="card advanced" id="synchro-pc">
        <summary><span><b>${t('advanced.title')} · ${t('pcsync.title')}</b><small>${t('advanced.lede')}</small></span>${icon('chevronRight')}</summary>
        <div class="advanced-body">
        <p class="muted" style="margin-bottom:12px">${t('pcsync.lede')}</p>
        <ol class="pcsync-steps">
          <li>${t('pcsync.step1')}</li>
          <li>${t('pcsync.step2')}</li>
          <li>${t('pcsync.step3')}</li>
        </ol>
        <form data-pcsync novalidate>
          <div class="field"><label for="pcsync-dir">${t('pcsync.dir')}</label>
            <input class="input mono" id="pcsync-dir" name="dir" placeholder="C:\\Users\\toi\\OneDrive\\Documents\\Aivancity\\PGE3\\MLops\\_Blackboard" autocomplete="off" spellcheck="false">
            <small class="faint">${t('pcsync.dirHint')}</small></div>
          <div class="field"><label for="pcsync-deck">${t('pcsync.deck')}</label>
            <input class="input mono" id="pcsync-deck" name="deck" placeholder="mlops" pattern="[a-z0-9-]{2,64}" autocomplete="off" spellcheck="false">
            <small class="faint">${t('pcsync.deckHint')}</small></div>
        </form>
        <div class="pcsync-cmd" data-pcsync-cmd hidden>
          <p><b>${t('pcsync.cmdTitle')}</b></p>
          <pre class="mono" data-cmd></pre>
          <button class="btn btn-sm" data-copy-cmd>${icon('copy')}${t('common.copy')}</button>
          <p class="faint" style="margin-top:12px">${t('pcsync.auto')}</p>
          <pre class="mono">npm run sync:docs -- --task</pre>
        </div>
        <p class="faint" style="font-size:var(--fs-xs);margin-top:12px">${t('pcsync.privacy')}</p>
        </div>
      </details>
    </div>`);

  on(container, 'click', '[data-lang]', (_e, b) => { if (b.dataset.lang !== getLang()) emit('lang', b.dataset.lang); });
  on(container, 'click', '[data-theme-mode]', (_e, b) => {
    setTheme(b.dataset.themeMode);
    container.querySelectorAll('[data-theme-mode]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  });
  on(container, 'click', '[data-logout]', async (_e, b) => {
    setBusy(b, true);
    try { await logout(); } catch (err) { toastError(err); setBusy(b, false); }
  });
  on(container, 'click', '[data-clear]', async () => {
    if (!(await confirmDialog({ title: t('settings.clear'), message: t('settings.clearConfirm'), confirmLabel: t('settings.clearBtn'), danger: true }))) return;
    storage.clearUserData();
    toast(t('settings.cleared'), { type: 'ok' });
  });

  const pwForm = $('[data-password]', container);
  pwForm?.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('button[type=submit]', pwForm);
    setBusy(btn, true);
    try {
      const { current, next } = formData(pwForm);
      await api.post('/auth/password', { current, next });
      pwForm.reset();
      showFieldErrors(pwForm, {});
      toast(t('settings.passwordSaved'), { type: 'ok' });
    } catch (err) {
      showFieldErrors(pwForm, err.details || { current: err.message });
    } finally {
      setBusy(btn, false);
    }
  });

  /* Agenda: guided setup (where is your timetable → steps → paste → connect). */
  on(container, 'click', '[data-agenda-open]', () => openAgendaSetup({ onDone: () => rerender() }));
  $('[data-ics-remove]', container)?.addEventListener('click', async e => {
    setBusy(e.currentTarget, true);
    try { await saveAgendaUrl(''); toast(t('settings.icsRemoved'), { type: 'ok' }); rerender(); } catch (err) { toastError(err); setBusy(e.currentTarget, false); }
  });

  /* Local sync */
  const syncBtn = $('[data-sync]', container);
  const paintSync = s => {
    const el = $('[data-sync-status]', container);
    if (!el) return;
    const cls = { running: 'badge-warn', done: 'badge-ok', failed: 'badge-danger', empty: 'badge-warn' }[s.status] || '';
    mount(el, html`<span class="badge ${cls}">${t(`settings.syncStatus.${s.status}`)}</span>`);
    setBusy(syncBtn, s.status === 'running');
  };
  const poll = async () => {
    try {
      const s = await api.get('/sync');
      paintSync(s);
      if (s.status === 'running') pollTimer = setTimeout(poll, 3000);
      else if (s.status === 'done' && s.finishedAt > Date.now() - 10000) toast(t('settings.syncDone'), { type: 'ok' });
    } catch { /* ignore */ }
  };
  if (syncBtn) {
    poll();
    syncBtn.addEventListener('click', async () => {
      try {
        await api.post('/sync');
        toast(t('settings.syncStarted'));
        poll();
      } catch (err) { toastError(err); }
    });
  }

  /* Display name: saved automatically (pause in typing, leaving the field or Enter). */
  const nameForm = $('[data-name]', container);
  const nameInput = nameForm.elements.name;
  const nameState = $('[data-name-state]', container);
  let nameTimer = null;
  let savedName = u.name;
  const saveName = async () => {
    clearTimeout(nameTimer);
    const name = nameInput.value.replace(/\s+/g, ' ').trim();
    if (name === savedName) return;
    if (name.length < 2) return showFieldErrors(nameForm, { name: t('settings.nameHint') });
    nameState.className = 'save-state is-saving';
    nameState.textContent = '';
    try {
      const res = await api.put('/me/profile', { name });
      savedName = res.user.name;
      state.user.name = savedName;
      showFieldErrors(nameForm, {});
      // Same name everywhere at once: profile card, sidebar chip, greeting on next visit.
      $('[data-profile-name]', container).textContent = savedName;
      $('[data-profile-avatar]', container).textContent = initials(savedName);
      const chip = document.querySelector('.user-chip');
      if (chip) { chip.querySelector('.avatar').textContent = initials(savedName); chip.querySelector('.who strong').textContent = savedName; }
      nameState.className = 'save-state is-saved';
      mount(nameState, html`${icon('check')}<span>${t('settings.nameSaved')}</span>`);
      navigator.vibrate?.(10);
    } catch (err) {
      nameState.className = 'save-state';
      nameState.textContent = '';
      showFieldErrors(nameForm, err.details || { name: err.message });
    }
  };
  nameInput.addEventListener('input', () => {
    nameState.className = 'save-state';
    nameState.textContent = '';
    clearTimeout(nameTimer);
    nameTimer = setTimeout(saveName, 900);
  });
  nameInput.addEventListener('blur', saveName);
  nameForm.addEventListener('submit', e => { e.preventDefault(); saveName(); nameInput.blur(); });

  /* Install (PWA): one-tap when the browser allows it, exact steps otherwise. */
  /* « Bien démarrer » : what the student connects himself, with one action per step. */
  paintSetup($('[data-setup]', container));
  paintFeedbackCards($('[data-feedback]', container));
  const paintMine = () => paintMyMessages($('[data-my-messages]', container), $('[data-unread-badge]', container));
  paintMine();
  document.addEventListener('hub:feedback-sent', paintMine);
  paintUsageCard($('[data-usage]', container));

  /* Synchro from the PC: builds the exact command from the folder typed in (the Hub never reads the PC itself). */
  const pcForm = $('[data-pcsync]', container);
  const pcOut = $('[data-pcsync-cmd]', container);
  const paintCmd = () => {
    const dir = pcForm.dir.value.trim().replace(/"/g, '');
    const deck = pcForm.deck.value.trim().toLowerCase();
    const ok = dir.length > 3 && /^[a-z0-9-]{2,64}$/.test(deck);
    pcOut.hidden = !ok;
    if (ok) $('[data-cmd]', pcOut).textContent = `npm run sync:docs -- --email ${u.email} --deck ${deck} --dir "${dir}"`;
  };
  pcForm.addEventListener('input', paintCmd);
  pcForm.addEventListener('submit', e => e.preventDefault());
  $('[data-copy-cmd]', container).addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('[data-cmd]', pcOut).textContent); toast(t('common.copied'), { type: 'ok', timeout: 1800 }); } catch { toast(t('errors.clipboard'), { type: 'error' }); }
  });
  // Deep links such as #/settings#calendar land on the right card.
  if (anchor === 'synchro-pc') $('#synchro-pc', container).open = true;
  const target = anchor ? container.querySelector(`#${CSS.escape(anchor)}`) : null;
  const holder = target?.closest('details.settings-group');
  if (holder) holder.open = true;
  if (anchor) requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));

  const offInstall = paintInstallCard($('[data-install]', container));

  /* Push notifications */
  let push = null;
  const pushEl = $('[data-push]', container);
  async function paintPush() {
    if (!pushSupported()) {
      return mount(pushEl, html`<div class="notice notice-warn">${icon('info')}<div>${isIos() && !isStandalone() ? t('settings.notifIos') : t('settings.notifUnsupported')}</div></div>`);
    }
    try {
      push = await api.get('/push');
    } catch (err) { return mount(pushEl, html`<p class="muted">${err.message}</p>`); }
    if (!push.enabled) return mount(pushEl, html`<p class="muted">${t('settings.notifServerOff')}</p>`);
    const sub = await currentSubscription();
    const here = Boolean(sub);
    const denied = Notification.permission === 'denied';
    mount($('[data-push-badge]', container), html`<span class="badge ${here ? 'badge-ok' : ''}">${here ? t('settings.notifOn') : t('settings.notifOff')}</span>`);
    const p = push.prefs;
    mount(pushEl, html`
      ${denied ? html`<div class="notice notice-danger" style="margin-bottom:12px">${icon('alert')}<div>${t('settings.notifDenied')}</div></div>` : ''}
      ${isIos() && !isStandalone() ? html`<div class="notice" style="margin-bottom:12px">${icon('info')}<div>${t('settings.notifIos')}</div></div>` : ''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
        ${here ? html`<button class="btn" data-push-off>${t('settings.notifDisable')}</button><button class="btn btn-primary" data-push-test>${icon('bell')}${t('settings.notifTest')}</button>`
          : html`<button class="btn btn-primary" data-push-on ${denied ? 'disabled' : ''}>${icon('bell')}${t('settings.notifEnable')}</button>`}
      </div>
      <form data-push-prefs>
        <div class="setting-row">
          <div><b>${t('settings.notifBefore')}</b></div>
          <select class="input" name="courseBefore" style="max-width:180px">
            ${[0, 5, 10, 15, 30, 60].map(n => html`<option value="${n}" ${p.courseBefore === n ? 'selected' : ''}>${t('settings.notifMinutes', { n })}</option>`)}
          </select>
        </div>
        ${['morning', 'deadlines', 'changes', 'edusign'].map(k => html`
        <label class="setting-row" style="cursor:pointer">
          <div><b>${t(`settings.notif${k[0].toUpperCase()}${k.slice(1)}`)}</b></div>
          <input type="checkbox" name="${k}" ${p[k] !== false && (p[k] || k === 'edusign') ? 'checked' : ''} style="width:24px;height:24px;flex-shrink:0">
        </label>`)}
        <fieldset class="setting-row todo-days" style="border:0;border-top:1px solid var(--line);margin:0;padding-left:0;padding-right:0">
          <legend style="padding:0;float:left;width:100%;margin-bottom:8px"><b>${t('settings.notifTodos')}</b><span class="faint" style="display:block;font-size:var(--fs-xs)">${t('settings.notifTodosHint')}</span></legend>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${[7, 3, 2, 1, 0].map(n => html`<label class="chip" style="cursor:pointer;display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--line);border-radius:999px">
              <input type="checkbox" name="todoDays" value="${n}" ${(p.todoDays || [3, 1]).includes(n) ? 'checked' : ''}>${t('settings.notifTodoDay', { n })}</label>`)}
          </div>
        </fieldset>
      </form>
      <p class="faint" style="font-size:var(--fs-xs);margin-top:8px">${t('settings.notifDevices', { n: push.devices.length })}${push.devices.length ? ` : ${push.devices.map(d => d.label || '?').join(', ')}` : ''}</p>`);
  }
  paintPush();

  on(container, 'click', '[data-push-on]', async (_e, b) => {
    setBusy(b, true);
    try {
      await enablePush(push.publicKey);
      track('notif.enable');
      toast(t('settings.notifOn'), { type: 'ok' });
    } catch (err) {
      if (err.code === 'denied') toast(t('settings.notifDenied'), { type: 'error' });
      else toastError(err);
    } finally { paintPush(); }
  });
  on(container, 'click', '[data-push-off]', async (_e, b) => {
    setBusy(b, true);
    await disablePush();
    paintPush();
  });
  on(container, 'click', '[data-push-test]', async (_e, b) => {
    setBusy(b, true);
    try {
      await api.post('/push/test');
      toast(t('settings.notifTestSent'), { type: 'ok' });
    } catch (err) { toastError(err); } finally { setBusy(b, false); }
  });
  on(container, 'change', '[data-push-prefs]', async (_e, form) => {
    const f = form.closest('form');
    try {
      await api.put('/push/prefs', {
        courseBefore: Number(f.courseBefore.value), morning: f.morning.checked, deadlines: f.deadlines.checked, changes: f.changes.checked, edusign: f.edusign.checked,
        todoDays: [...f.querySelectorAll('input[name=todoDays]:checked')].map(i => Number(i.value)),
      });
      toast(t('settings.notifSaved'), { type: 'ok' });
    } catch (err) { toastError(err); }
  });

  return { destroy: () => { clearTimeout(pollTimer); clearTimeout(nameTimer); offInstall(); document.removeEventListener('hub:feedback-sent', paintMine); } };
}
