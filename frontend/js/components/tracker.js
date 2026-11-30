import { html, mount, $, on, safeUrl, showFieldErrors, setBusy } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { storage, userKey } from '../core/state.js';
import { api } from '../core/api.js';
import * as f from '../core/format.js';
import { toast, toastError } from './toast.js';
import { confirmDialog, openModal } from './modal.js';

/**
 * Carrière › Mon suivi, in the spirit of CareerOS: key figures, what to do
 * today (follow up, prepare an interview, apply), upcoming interviews, the
 * week's pace, and the list of applications with their status.
 */
export const STATUSES = ['saved', 'applied', 'interview', 'offer', 'rejected'];
const DAY = 86400000;
const WEEK_GOAL = 5;

/** Actions computed from the list; nothing is invented. */
export function todayActions(apps, now = Date.now()) {
  const out = [];
  for (const a of apps) {
    const name = a.company || a.role;
    if (a.status === 'interview' && a.interviewAt) {
      const left = new Date(a.interviewAt) - now;
      if (left > -DAY / 2 && left < 3 * DAY) out.push({ kind: 'prepare', a, label: t('tracker.doPrepare', { name, when: f.relative(a.interviewAt) }) });
    }
    if (a.status === 'applied' && a.appliedAt && now - new Date(a.statusAt || a.appliedAt) > 7 * DAY) {
      out.push({ kind: 'followup', a, label: t('tracker.doFollowUp', { name, days: Math.floor((now - new Date(a.statusAt || a.appliedAt)) / DAY) }) });
    }
    if (a.status === 'saved' && now - new Date(a.createdAt) > 3 * DAY) out.push({ kind: 'apply', a, label: t('tracker.doApply', { name }) });
  }
  const rank = { prepare: 0, followup: 1, apply: 2 };
  return out.sort((x, y) => rank[x.kind] - rank[y.kind]).slice(0, 5);
}

const weekStartTs = () => f.weekStart(new Date()).getTime();

function followUpDraft(a) {
  const subject = t('tracker.followSubject', { role: a.role || '', company: a.company || '' }).trim();
  const body = t('tracker.followBody', { role: a.role || t('tracker.thePosition'), date: a.appliedAt ? f.longDate(a.appliedAt) : '' });
  return `https://outlook.office.com/mail/deeplink/compose?${new URLSearchParams({ subject, body }).toString().replace(/\+/g, '%20')}`;
}

export function mountTracker(el) {
  let apps = [];
  let filter = 'active';

  async function load() {
    try {
      apps = (await api.get('/me/applications')).applications;
      await importOldSaved();
      paint();
    } catch (err) {
      mount(el, html`<section class="card">${t('errors.loadTitle')} · ${err.message}</section>`);
    }
  }

  /** Offers saved in this browser before 30/11/2026 join the list once. */
  async function importOldSaved() {
    const key = userKey('jobs:saved');
    const old = storage.get(key, []);
    if (!old.length) return;
    try {
      apps = (await api.post('/me/applications', { items: old.map(j => ({ company: j.company, role: j.title, url: j.url, status: 'saved' })) })).applications;
      storage.remove(key);
    } catch { /* try again next time */ }
  }

  const count = s => apps.filter(a => a.status === s).length;

  function paint() {
    const actions = todayActions(apps);
    const interviews = apps.filter(a => a.status === 'interview' && a.interviewAt && new Date(a.interviewAt) > Date.now() - DAY / 2)
      .sort((a, b) => a.interviewAt.localeCompare(b.interviewAt)).slice(0, 4);
    const sentThisWeek = apps.filter(a => a.appliedAt && new Date(a.appliedAt).getTime() >= weekStartTs()).length;
    const shown = apps.filter(a => (filter === 'active' ? !['rejected'].includes(a.status) : filter === 'all' ? true : a.status === filter));
    mount(el, html`
      <section class="card tracker">
        <div class="card-head"><h2>${t('tracker.title')}</h2><button class="btn btn-sm btn-primary" data-add>${icon('plus')}${t('tracker.add')}</button></div>
        <div class="kpis" role="group" aria-label="${t('tracker.kpisAria')}">
          ${['saved', 'applied', 'interview', 'offer'].map(s => html`<button class="kpi" data-filter="${s}" aria-pressed="${filter === s}"><b>${count(s)}</b><span>${t(`tracker.status.${s}`)}</span></button>`)}
        </div>
        <div class="tracker-grid">
          <div>
            <h3>${t('tracker.today')}</h3>
            ${actions.length ? html`<ul class="todo-actions">${actions.map(x => html`<li>
              <span>${x.label}</span>
              ${x.kind === 'prepare' ? html`<a class="btn btn-sm" href="#/assistant/boece">${icon('mic')}${t('tracker.prepare')}</a>` : ''}
              ${x.kind === 'followup' ? html`<a class="btn btn-sm" href="${followUpDraft(x.a)}" target="_blank" rel="noopener">${icon('mail')}${t('tracker.followUp')}</a>` : ''}
              ${x.kind === 'apply' && x.a.url ? html`<a class="btn btn-sm" href="${safeUrl(x.a.url)}" target="_blank" rel="noopener">${icon('arrowUpRight')}${t('tracker.apply')}</a>` : ''}
            </li>`)}</ul>` : html`<p class="muted">${t('tracker.nothingToday')}</p>`}
          </div>
          <div>
            <h3>${t('tracker.interviews')}</h3>
            ${interviews.length ? html`<ul class="interview-list">${interviews.map(a => html`<li><b>${a.company || a.role}</b><small>${f.longDate(a.interviewAt)}${/T\d/.test(a.interviewAt) ? ` · ${f.time(a.interviewAt)}` : ''}</small></li>`)}</ul>`
              : html`<p class="muted">${t('tracker.noInterview')}</p>`}
            <h3 style="margin-top:16px">${t('tracker.week')}</h3>
            <div class="week-goal"><div class="bar"><i style="width:${Math.min(100, (sentThisWeek / WEEK_GOAL) * 100)}%"></i></div>
              <small>${t('tracker.weekCount', { n: sentThisWeek, goal: WEEK_GOAL })}</small></div>
          </div>
        </div>
        <div class="tracker-list-head">
          <h3>${t('tracker.list')}</h3>
          <select class="select" data-list-filter aria-label="${t('tracker.filter')}">
            ${['active', 'all', ...STATUSES].map(s => html`<option value="${s}" ${filter === s ? 'selected' : ''}>${t(`tracker.filters.${s}`)}</option>`)}
          </select>
        </div>
        ${shown.length ? html`<ul class="app-list">${shown.map(a => html`<li data-id="${a.id}">
          <div class="app-main">
            ${a.url ? html`<a href="${safeUrl(a.url)}" target="_blank" rel="noopener"><b>${a.role || a.company}</b></a>` : html`<b>${a.role || a.company}</b>`}
            <small>${[a.role ? a.company : '', a.location, a.appliedAt ? t('tracker.sentOn', { date: f.dayMonth(a.appliedAt) }) : ''].filter(Boolean).join(' · ')}</small>
          </div>
          <select class="select app-status status-${a.status}" data-status aria-label="${t('tracker.statusOf', { name: a.company || a.role })}">
            ${STATUSES.map(s => html`<option value="${s}" ${a.status === s ? 'selected' : ''}>${t(`tracker.status.${s}`)}</option>`)}
          </select>
          <button class="btn btn-ghost icon-btn btn-sm" data-edit aria-label="${t('tracker.edit')}">${icon('pen')}</button>
        </li>`)}</ul>` : html`<p class="muted">${apps.length ? t('tracker.emptyFilter') : t('tracker.empty')}</p>`}
      </section>`);
  }

  function editor(a = null) {
    openModal({
      title: a ? t('tracker.edit') : t('tracker.add'),
      body: html`<form data-app-form novalidate>
        <div class="field"><label for="ap-company">${t('tracker.company')}</label><input class="input" id="ap-company" name="company" maxlength="100" value="${a?.company || ''}"></div>
        <div class="field"><label for="ap-role">${t('tracker.role')}</label><input class="input" id="ap-role" name="role" maxlength="140" value="${a?.role || ''}"></div>
        <div class="field"><label for="ap-url">${t('tracker.url')}</label><input class="input" id="ap-url" name="url" type="url" inputmode="url" maxlength="500" value="${a?.url || ''}" placeholder="https://"></div>
        <div class="field"><label for="ap-status">${t('tracker.statusLabel')}</label><select class="select" id="ap-status" name="status">${STATUSES.map(s => html`<option value="${s}" ${(a?.status || 'saved') === s ? 'selected' : ''}>${t(`tracker.status.${s}`)}</option>`)}</select></div>
        <div class="field"><label for="ap-int">${t('tracker.interviewAt')}</label><input class="input" id="ap-int" name="interviewAt" type="datetime-local" value="${a?.interviewAt ? a.interviewAt.slice(0, 16) : ''}"></div>
        <div class="field"><label for="ap-notes">${t('tracker.notes')}</label><textarea class="textarea" id="ap-notes" name="notes" maxlength="1000">${a?.notes || ''}</textarea></div>
      </form>`,
      footer: html`${a ? html`<button class="btn btn-ghost" data-del style="margin-right:auto">${icon('trash')}${t('common.delete')}</button>` : ''}<button class="btn" data-close>${t('common.cancel')}</button><button class="btn btn-primary" data-save-app>${t('tracker.save')}</button>`,
      onMount(dialog, close) {
        const form = $('[data-app-form]', dialog);
        $('[data-save-app]', dialog).addEventListener('click', async e => {
          const fd = Object.fromEntries(new FormData(form));
          const body = { ...fd, url: fd.url.trim(), interviewAt: fd.interviewAt ? new Date(fd.interviewAt).toISOString() : null };
          setBusy(e.currentTarget, true);
          try {
            if (a) {
              const r = await api.patch(`/me/applications/${a.id}`, body);
              apps = apps.map(x => (x.id === a.id ? r.application : x));
            } else {
              apps = (await api.post('/me/applications', body)).applications;
            }
            close();
            paint();
            toast(t('tracker.saved'), { type: 'ok', timeout: 1800 });
          } catch (err) {
            if (err.details) showFieldErrors(form, err.details);
            toastError(err);
          } finally { setBusy(e.currentTarget, false); }
        });
        $('[data-del]', dialog)?.addEventListener('click', async () => {
          if (!(await confirmDialog({ title: t('common.delete'), message: t('tracker.deleteConfirm', { name: a.company || a.role }), confirmLabel: t('common.delete'), danger: true }))) return;
          try {
            await api.del(`/me/applications/${a.id}`);
            apps = apps.filter(x => x.id !== a.id);
            close();
            paint();
          } catch (err) { toastError(err); }
        });
      },
    });
  }

  on(el, 'click', '[data-add]', () => editor());
  on(el, 'click', '[data-edit]', (_e, b) => editor(apps.find(a => a.id === b.closest('li').dataset.id)));
  on(el, 'click', '[data-filter]', (_e, b) => { filter = filter === b.dataset.filter ? 'active' : b.dataset.filter; paint(); });
  on(el, 'change', '[data-list-filter]', (_e, s) => { filter = s.value; paint(); });
  on(el, 'change', '[data-status]', async (_e, sel) => {
    const id = sel.closest('li').dataset.id;
    const body = { status: sel.value };
    // An interview without a date: ask for it right away.
    try {
      const r = await api.patch(`/me/applications/${id}`, body);
      apps = apps.map(x => (x.id === id ? r.application : x));
      paint();
      if (sel.value === 'interview' && !r.application.interviewAt) editor(r.application);
    } catch (err) { toastError(err); paint(); }
  });

  load();
  return {
    /** From a job search result: add as « à postuler ». */
    async save(job) {
      try {
        apps = (await api.post('/me/applications', { company: job.company, role: job.title, url: job.url, location: job.location || '', status: 'saved' })).applications;
        paint();
        return true;
      } catch (err) { toastError(err); return false; }
    },
    has: url => apps.some(a => a.url === url),
  };
}
