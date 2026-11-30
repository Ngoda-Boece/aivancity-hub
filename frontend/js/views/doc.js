import { html, mount, $ } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { api } from '../core/api.js';
import { skeletonRows } from '../components/bits.js';

/**
 * In-app PDF reader (pdf.js, served by the Hub itself). Phones do not show
 * PDFs inside a page, so each page is drawn on a canvas, only when it comes
 * into view.
 */
const PDFJS = '/vendor/pdfjs/pdf.min.mjs';
const WORKER = '/vendor/pdfjs/pdf.worker.min.mjs';

export default function docView({ container, params }) {
  const fileUrl = `/api/docs/${encodeURIComponent(params.id)}/file`;
  const back = () => (history.length > 1 ? history.back() : (location.hash = '#/courses'));
  let pdf = null;
  let scale = 1;
  let observer = null;
  let destroyed = false;

  mount(container, html`<div class="reader">
    <div class="reader-bar">
      <button class="btn btn-ghost icon-btn btn-sm" data-back aria-label="${t('common.back')}">${icon('chevronLeft')}</button>
      <div class="reader-title"><b data-doc-title>…</b><small data-pages></small></div>
      <button class="btn btn-ghost icon-btn btn-sm" data-zoom="-1" aria-label="${t('doc.zoomOut')}">−</button>
      <button class="btn btn-ghost icon-btn btn-sm" data-zoom="1" aria-label="${t('doc.zoomIn')}">${icon('plus')}</button>
      <a class="btn btn-ghost icon-btn btn-sm" href="${fileUrl}" download aria-label="${t('doc.download')}">${icon('download')}</a>
    </div>
    <div class="reader-pages" data-pages-box>${skeletonRows(4)}</div>
  </div>`);
  $('[data-back]', container).addEventListener('click', back);
  const box = $('[data-pages-box]', container);

  api.get('/docs').then(r => {
    const d = (r.docs || []).find(x => x.id === params.id);
    if (d && !destroyed) { $('[data-doc-title]', container).textContent = d.title; document.title = d.title; }
  }).catch(() => {});

  async function drawPage(canvas) {
    if (canvas.dataset.drawn === String(scale)) return;
    canvas.dataset.drawn = String(scale);
    const page = await pdf.getPage(Number(canvas.dataset.page));
    const width = box.clientWidth - 16;
    const base = page.getViewport({ scale: 1 });
    const fit = (width / base.width) * scale;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const vp = page.getViewport({ scale: fit * ratio });
    canvas.width = vp.width;
    canvas.height = vp.height;
    canvas.style.width = `${Math.round(vp.width / ratio)}px`;
    canvas.style.height = `${Math.round(vp.height / ratio)}px`;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  }

  function layout() {
    observer?.disconnect();
    observer = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting) drawPage(e.target).catch(() => {});
    }, { root: null, rootMargin: '600px 0px' });
    box.querySelectorAll('canvas').forEach(c => observer.observe(c));
  }

  (async () => {
    try {
      const lib = await import(PDFJS);
      lib.GlobalWorkerOptions.workerSrc = WORKER;
      pdf = await lib.getDocument({ url: fileUrl, withCredentials: true, isEvalSupported: false }).promise;
      if (destroyed) return;
      $('[data-pages]', container).textContent = t('doc.pages', { n: pdf.numPages });
      // Placeholders sized like the first page, so scrolling is stable.
      const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
      const w = box.clientWidth - 16;
      mount(box, Array.from({ length: pdf.numPages }, (_, i) => html`<canvas class="reader-page" data-page="${i + 1}" data-bw="${w}" data-bh="${Math.round((w * first.height) / first.width)}" style="width:${w}px;height:${Math.round((w * first.height) / first.width)}px" aria-label="${t('doc.page', { n: i + 1 })}"></canvas>`));
      layout();
    } catch (err) {
      if (destroyed) return;
      mount(box, html`<div class="empty">${icon('alert')}<strong>${t('doc.failTitle')}</strong><p>${err?.message?.includes('404') || err?.status === 404 ? t('doc.missing') : t('doc.failBody')}</p>
        <a class="btn btn-sm" href="${fileUrl}" target="_blank" rel="noopener">${icon('external')}${t('doc.openRaw')}</a></div>`);
    }
  })();

  container.addEventListener('click', e => {
    const z = e.target.closest('[data-zoom]');
    if (!z || !pdf) return;
    scale = Math.min(3, Math.max(0.6, scale + Number(z.dataset.zoom) * 0.25));
    // Keep each page's place while it is redrawn at the new size.
    box.querySelectorAll('canvas').forEach(c => { c.dataset.drawn = ''; c.style.width = `${c.dataset.bw * scale}px`; c.style.height = `${c.dataset.bh * scale}px`; });
    layout();
  });

  return { destroy: () => { destroyed = true; observer?.disconnect(); pdf?.destroy?.(); } };
}
