import { html, mount, $ } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { state, storage, userKey } from '../core/state.js';
import { api } from '../core/api.js';
import { confirmDialog } from './modal.js';
import { toast, toastError } from './toast.js';

/** Paramètres › Mesure d'usage : what is measured, turn it off, delete my data. Admin: link to the dashboard. */
export async function paintUsageCard(el) {
  let enabled = storage.get(userKey('usage-off')) !== true;
  try { enabled = (await api.get('/me/usage')).enabled; storage.set(userKey('usage-off'), !enabled); } catch { /* offline: last known */ }
  mount(el, html`<section class="card" id="mesure">
    <div class="card-head"><h2>${t('usage.title')}</h2></div>
    <p class="muted" style="margin-bottom:10px">${t('usage.lede')}</p>
    <ul class="usage-facts">
      <li>${icon('check')}${t('usage.what')}</li>
      <li>${icon('x')}${t('usage.never')}</li>
      <li>${icon('clock')}${t('usage.keep')}</li>
    </ul>
    <label class="setting-row" style="cursor:pointer">
      <div><b>${t('usage.toggle')}</b><small>${t('usage.toggleHint')}</small></div>
      <input type="checkbox" data-usage-toggle ${enabled ? 'checked' : ''} style="width:24px;height:24px;flex-shrink:0">
    </label>
    <div class="usage-actions">
      <button class="btn btn-sm btn-ghost" data-usage-delete>${icon('trash')}${t('usage.delete')}</button>
      ${state.capabilities?.admin ? html`<a class="btn btn-sm btn-primary" href="#/admin">${icon('grid')}${t('usage.dashboard')}</a>` : ''}
    </div>
  </section>`);
  $('[data-usage-toggle]', el).addEventListener('change', async e => {
    const on = e.target.checked;
    try {
      await api.put('/me/usage', { enabled: on });
      storage.set(userKey('usage-off'), !on);
      toast(on ? t('usage.onToast') : t('usage.offToast'), { type: 'ok', timeout: 2500 });
    } catch (err) { e.target.checked = !on; toastError(err); }
  });
  $('[data-usage-delete]', el).addEventListener('click', async () => {
    if (!(await confirmDialog({ title: t('usage.delete'), message: t('usage.deleteConfirm'), confirmLabel: t('usage.deleteBtn'), danger: true }))) return;
    try {
      const r = await api.del('/me/usage');
      toast(t('usage.deleted', { n: r.deleted }), { type: 'ok' });
    } catch (err) { toastError(err); }
  });
}
