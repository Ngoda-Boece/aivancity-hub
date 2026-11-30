import { html, mount, $, on } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { api } from '../core/api.js';
import * as f from '../core/format.js';
import { openModal } from './modal.js';
import { toast, toastError } from './toast.js';

/**
 * « Partager mon carnet » : a link to a frozen copy of the notebook (cards +
 * fiches), valid 30 days, revocable. Course-derived content: shared between
 * Aivancity students only, as the dialog says.
 */
const linkOf = token => `${location.origin}/#/partage/${token}`;

export function openDeckShare(deck, title) {
  openModal({
    title: t('deckshare.title', { title }),
    body: html`<div data-share-body>
      <p class="muted">${t('deckshare.lede')}</p>
      <div class="notice notice-info" style="margin:12px 0">${icon('info')}<div>${t('deckshare.warning')}</div></div>
      <div data-share-link></div>
      <h3 class="deckshare-sub">${t('deckshare.active')}</h3>
      <div data-share-list><p class="faint">…</p></div>
    </div>`,
    footer: html`<button class="btn" data-close>${t('common.close')}</button><button class="btn btn-primary" data-create>${icon('link')}${t('deckshare.create')}</button>`,
    onMount(dialog) {
      const listEl = $('[data-share-list]', dialog);
      const paintList = async () => {
        try {
          const { shares } = await api.get('/revision/shares');
          const mine = shares.filter(s => s.deck === deck);
          mount(listEl, mine.length ? html`<ul class="share-list">${mine.map(s => html`<li>
            <span><b>${t('deckshare.until', { date: f.dayMonth(s.expires) })}</b><small>${t('deckshare.uses', { n: s.uses })}</small></span>
            <button class="btn btn-ghost btn-sm" data-copy-link="${s.token}">${icon('copy')}${t('common.copy')}</button>
            <button class="btn btn-ghost btn-sm" data-revoke="${s.token}">${icon('x')}${t('deckshare.revoke')}</button>
          </li>`)}</ul>` : html`<p class="faint">${t('deckshare.none')}</p>`);
        } catch (err) { mount(listEl, html`<p class="faint">${err.message}</p>`); }
      };
      paintList();
      $('[data-create]', dialog).addEventListener('click', async e => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const { share } = await api.post('/revision/share', { deck });
          const url = linkOf(share.token);
          mount($('[data-share-link]', dialog), html`<div class="share-new">
            <input class="input mono" readonly value="${url}" aria-label="${t('deckshare.link')}">
            <div class="share-new-actions">
              <button class="btn btn-sm btn-primary" data-send-link="${share.token}">${icon('arrowUpRight')}${t('deckshare.send')}</button>
              <button class="btn btn-sm" data-copy-link="${share.token}">${icon('copy')}${t('common.copy')}</button>
            </div>
          </div>`);
          paintList();
        } catch (err) { toastError(err); } finally { btn.disabled = false; }
      });
      on(dialog, 'click', '[data-copy-link]', async (_e, b) => {
        try { await navigator.clipboard.writeText(linkOf(b.dataset.copyLink)); toast(t('common.copied'), { type: 'ok', timeout: 1800 }); } catch { toast(t('errors.clipboard'), { type: 'error' }); }
      });
      on(dialog, 'click', '[data-send-link]', async (_e, b) => {
        const url = linkOf(b.dataset.sendLink);
        // The phone's share menu: the student chooses the app and the person.
        if (navigator.share) { try { await navigator.share({ title: t('deckshare.shareTitle', { title }), text: t('deckshare.shareText', { title }), url }); } catch { /* cancelled */ } }
        else { try { await navigator.clipboard.writeText(url); toast(t('common.copied'), { type: 'ok', timeout: 1800 }); } catch { /* ignore */ } }
      });
      on(dialog, 'click', '[data-revoke]', async (_e, b) => {
        try { await api.del(`/revision/share/${b.dataset.revoke}`); toast(t('deckshare.revoked'), { type: 'ok', timeout: 1800 }); paintList(); } catch (err) { toastError(err); }
      });
    },
  });
}
