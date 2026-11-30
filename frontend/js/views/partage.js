import { html, mount, $ } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { api } from '../core/api.js';
import * as f from '../core/format.js';
import { skeletonRows, errorState } from '../components/bits.js';
import { toast } from '../components/toast.js';

/** A notebook shared by another student: what it contains, then « Ajouter à mes révisions ». */
export default async function partageView({ container, params }) {
  mount(container, html`<div class="partage"><section class="card" data-box>${skeletonRows(3)}</section></div>`);
  const box = $('[data-box]', container);
  let shared;
  try {
    ({ shared } = await api.get(`/revision/shared/${encodeURIComponent(params.token)}`));
  } catch (err) {
    mount(box, err.status === 404 ? html`<div class="empty">${icon('link')}<strong>${t('deckshare.goneTitle')}</strong><p>${t('deckshare.goneBody')}</p><a class="btn btn-sm" href="#/revise">${t('nav.revise')}</a></div>` : errorState(err));
    return;
  }
  mount(box, html`
    <span class="eyebrow">${t('deckshare.receivedEyebrow')}</span>
    <h1 class="partage-title">${shared.title}</h1>
    <p class="muted">${t('deckshare.from', { name: shared.from })}</p>
    <div class="rev-deck-stats" style="margin:16px 0">
      <div><b>${shared.cards}</b><span>${t('deckshare.cards')}</span></div>
      <div><b>${shared.fiches}</b><span>${t('deckshare.fiches')}</span></div>
      <div><b>${f.dayMonth(shared.expires)}</b><span>${t('deckshare.expires')}</span></div>
    </div>
    <div class="notice notice-info" style="margin-bottom:16px">${icon('info')}<div>${t('deckshare.receivedNote')}</div></div>
    ${shared.mine ? html`<p class="faint">${t('deckshare.yours')}</p>`
      : shared.alreadyHave ? html`<p class="faint">${t('deckshare.already')}</p><a class="btn btn-primary" href="#/revise">${icon('target')}${t('nav.revise')}</a>`
      : html`<button class="btn btn-primary" data-import>${icon('plus')}${t('deckshare.import')}</button>`}`);
  $('[data-import]', box)?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const r = await api.post(`/revision/shared/${encodeURIComponent(params.token)}/import`);
      toast(t('deckshare.imported', { n: r.cards }), { type: 'ok' });
      location.hash = '#/revise';
    } catch (err) {
      btn.disabled = false;
      toast(err.message, { type: 'error' });
    }
  });
}
