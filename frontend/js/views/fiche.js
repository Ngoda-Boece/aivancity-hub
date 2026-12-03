import { html, mount, raw } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { api } from '../core/api.js';
import { renderMarkdown } from '../core/markdown.js';
import * as f from '../core/format.js';
import { skeletonRows, errorState } from '../components/bits.js';

/**
 * One session fiche of a notebook, read in the app. Opened from the citations
 * of « Révisions » ([M04 · Support p.7]) or from the Revise screen.
 */
export default async function ficheView({ container, params }) {
  const back = () => (history.length > 1 ? history.back() : (location.hash = '#/revise'));
  mount(container, html`<article class="fiche">
    <button class="btn btn-ghost btn-sm fiche-back" data-back>${icon('chevronLeft')}${t('common.back')}</button>
    <div data-body>${skeletonRows(6)}</div>
  </article>`);
  container.querySelector('[data-back]').addEventListener('click', back);
  const body = container.querySelector('[data-body]');
  try {
    const { fiche } = await api.get(`/revision/fiche/${encodeURIComponent(params.deck)}/${encodeURIComponent(params.session)}`);
    mount(body, html`
      <header class="page-head fiche-head">
        <div><span class="eyebrow">${fiche.deckGroup ? `${fiche.deckGroup} › ` : ''}${fiche.deckTitle} ·${fiche.session}${fiche.date ? ` · ${f.longDate(fiche.date)}` : ''}</span>
          <h1>${fiche.title}</h1>
          <p class="faint">${t('fiche.generated')}</p></div>
      </header>
      <div class="card fiche-card"><div class="prose">${raw(renderMarkdown(fiche.md))}</div></div>
      <div class="fiche-actions">
        <a class="btn btn-primary" href="#/assistant/study">${icon('book')}${t('fiche.ask')}</a>
        <a class="btn" href="#/revise">${icon('target')}${t('fiche.revise')}</a>
      </div>`);
    document.title = `${fiche.session} · ${fiche.title}`;
  } catch (err) {
    mount(body, errorState(err));
  }
}
