import { html, mount, $, on, raw } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { state } from '../core/state.js';
import { api } from '../core/api.js';
import * as f from '../core/format.js';
import { skeletonRows, errorState, emptyState } from '../components/bits.js';
import { toast, toastError } from '../components/toast.js';

/**
 * Admin dashboard: how the Hub is used, to improve it for future students.
 * Pseudonymous data (« Étudiant 7 »; « Toi » for the admin), no content.
 * Charts are plain SVG: single hue for magnitude, thin marks, hover tooltips,
 * a table view for each chart, text in text colours.
 */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = n => new Intl.NumberFormat('fr-FR').format(n).replace(/ /g, ' ');
const pc = n => `${String(n).replace('.', ',')} %`;
const DAYS_FR = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** Answer to a student's message: sent as a notification by the next cron run, shown in his settings. */
function replyBox(m) {
  const status = m.reply ? `Répondu le ${f.dayMonth(m.replied)}${m.replySeen ? ' · lu' : ' · pas encore lu'}` : 'Pas encore de réponse';
  return `<form class="fb-reply" data-reply="${esc(m.id)}">
    ${m.reply ? `<p class="fb-reply-sent"><small>${esc(status)}</small>${esc(m.reply)}</p>` : `<small>${esc(status)}</small>`}
    <textarea class="textarea" name="message" rows="2" maxlength="2000" placeholder="Répondre à l’étudiant (tutoiement, 3–4 phrases)…" aria-label="Réponse au message"></textarea>
    <button class="btn btn-sm btn-primary" type="submit">${m.reply ? 'Remplacer la réponse' : 'Envoyer la réponse'}</button>
  </form>`;
}

/* ---------------- charts (SVG strings) ---------------- */

function lineChart(daily, width) {
  const W = Math.max(320, width);
  const H = 220;
  const pad = { l: 36, r: 44, t: 16, b: 28 };
  const max = Math.max(1, ...daily.map(d => d.users));
  const top = Math.max(4, Math.ceil(max / 4) * 4);
  const x = i => pad.l + (i * (W - pad.l - pad.r)) / Math.max(1, daily.length - 1);
  const y = v => pad.t + (1 - v / top) * (H - pad.t - pad.b);
  const pts = daily.map((d, i) => `${x(i).toFixed(1)},${y(d.users).toFixed(1)}`);
  const area = `M${x(0)},${y(0)} L${pts.join(' L')} L${x(daily.length - 1)},${y(0)} Z`;
  const ticks = [0, top / 2, top];
  const every = Math.ceil(daily.length / 6);
  const last = daily[daily.length - 1];
  return `<svg class="viz" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Étudiants actifs par jour">
    ${ticks.map(v => `<line class="viz-grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/><text class="viz-tick" x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('')}
    ${daily.map((d, i) => (i % every === 0 || i === daily.length - 1 ? `<text class="viz-tick" x="${x(i)}" y="${H - 8}" text-anchor="middle">${d.day.slice(8, 10)}/${d.day.slice(5, 7)}</text>` : '')).join('')}
    <path class="viz-area" d="${area}"/>
    <polyline class="viz-line" points="${pts.join(' ')}"/>
    <circle class="viz-dot" cx="${x(daily.length - 1)}" cy="${y(last.users)}" r="4.5"/>
    <text class="viz-end" x="${x(daily.length - 1) + 10}" y="${y(last.users) + 4}">${last.users}</text>
    <line class="viz-cross" x1="0" x2="0" y1="${pad.t}" y2="${H - pad.b}" hidden/>
    <rect class="viz-hit" x="${pad.l}" y="${pad.t}" width="${W - pad.l - pad.r}" height="${H - pad.t - pad.b}" data-line='${JSON.stringify({ n: daily.length, l: pad.l, w: W - pad.l - pad.r })}'/>
  </svg>`;
}

function hbars(items, { value, label, sub, max, fmt = nf, empty = '' }) {
  const top = max ?? Math.max(1, ...items.map(value));
  return `<div class="hbars">${items.map(it => {
    const v = value(it);
    return `<div class="hbar ${v ? '' : 'is-zero'}" data-tip="${esc(`${label(it)} : ${fmt(v)}${sub ? ` · ${sub(it)}` : ''}`)}">
      <span class="hbar-label">${esc(label(it))}</span>
      <span class="hbar-track"><i style="width:${v ? Math.max(1.5, (v / top) * 100) : 0}%"></i></span>
      <span class="hbar-value">${v ? fmt(v) : esc(empty)}</span>
    </div>`;
  }).join('')}</div>`;
}

function heatmap(heat) {
  const max = Math.max(1, ...heat.flat());
  const step = v => (v ? Math.min(6, 1 + Math.floor((v / max) * 6)) : 0);
  return `<div class="heat" role="img" aria-label="Activité par jour de la semaine et par heure">
    <div class="heat-corner"></div>${Array.from({ length: 24 }, (_, h) => `<div class="heat-h">${h % 3 === 0 ? `${h}h` : ''}</div>`).join('')}
    ${WEEK_ORDER.map(d => `<div class="heat-d">${DAYS_FR[d]}</div>${heat[d].map((v, h) => `<div class="heat-c s${step(v)}" data-tip="${DAYS_FR[d]} ${h} h – ${h + 1} h : ${v} action${v > 1 ? 's' : ''}"></div>`).join('')}`).join('')}
  </div>
  <div class="heat-legend"><span>moins</span>${[0, 1, 2, 3, 4, 5, 6].map(s => `<i class="heat-c s${s}"></i>`).join('')}<span>plus</span></div>`;
}

function funnel(fn) {
  const top = Math.max(1, fn.steps[0].users);
  return `<div class="funnel"><h4>${esc(fn.label)}</h4>${fn.steps.map((s, i) => `
    <div class="funnel-step" data-tip="${esc(`${s.label} : ${s.users} étudiant${s.users > 1 ? 's' : ''}${i ? ` (${pc(s.rate)} de l’étape d’avant)` : ''}`)}">
      <span class="funnel-label">${esc(s.label)}</span>
      <span class="funnel-track"><i class="o${i}" style="width:${s.users ? Math.max(2, (s.users / top) * 100) : 0}%"></i></span>
      <span class="funnel-value">${s.users}${i ? ` <small>${pc(s.rate)}</small>` : ''}</span>
    </div>`).join('')}</div>`;
}

function cohortTable(cohorts) {
  const step = v => (v == null ? '' : v === 0 ? 's0' : `s${Math.min(6, 1 + Math.floor(v / 17))}`);
  return `<table class="cohort"><thead><tr><th>Semaine d’arrivée</th><th>Étudiants</th><th>S+1</th><th>S+2</th><th>S+3</th><th>S+4</th></tr></thead><tbody>
    ${cohorts.map(c => `<tr><th>${f.dayMonth(c.week)}</th><td>${c.size}</td>${c.cells.map(v => `<td class="${step(v)}">${v == null ? '–' : pc(v)}</td>`).join('')}</tr>`).join('')}
  </tbody></table>`;
}

function segmented(devices) {
  const names = { 'mobile|app': 'Téléphone · app installée', 'mobile|web': 'Téléphone · navigateur', 'desktop|web': 'Ordinateur · navigateur', 'desktop|app': 'Ordinateur · app installée' };
  const list = devices.filter(d => d.sessions);
  const total = list.reduce((a, d) => a + d.sessions, 0) || 1;
  return `<div class="seg" role="img" aria-label="Sessions par appareil">${list.map((d, i) => `<i class="c${i + 1}" style="flex:${d.sessions}" data-tip="${esc(`${names[d.id]} : ${d.sessions} sessions (${Math.round((d.sessions / total) * 100)} %)`)}"></i>`).join('')}</div>
  <ul class="seg-legend">${list.map((d, i) => `<li><i class="c${i + 1}"></i>${names[d.id]} <b>${Math.round((d.sessions / total) * 100)} %</b></li>`).join('')}</ul>`;
}

/* ---------------- view ---------------- */

export default function adminView({ container, query }) {
  if (!state.capabilities?.admin) {
    mount(container, html`<section class="card">${emptyState('alert', 'Accès réservé', 'Ce tableau de bord est réservé à l’administrateur du Hub.')}</section>`);
    return;
  }
  let days = [7, 30, 90].includes(Number(query.days)) ? Number(query.days) : 30;
  let data = null;
  const tables = new Set();

  mount(container, html`
    <header class="page-head">
      <div><span class="eyebrow">Administration</span><h1>Usage du Hub</h1>
      <p>Comment les étudiants utilisent le Hub, pour savoir quoi améliorer. Données pseudonymes, sans aucun contenu.</p></div>
    </header>
    <div class="admin-filters" role="group" aria-label="Période">
      <div class="segmented" data-days>${[7, 30, 90].map(d => html`<button data-d="${d}" aria-pressed="${d === days}">${d} jours</button>`)}</div>
      <button class="btn btn-sm btn-ghost" data-refresh>${icon('refresh')}Actualiser</button>
    </div>
    <div class="admin" data-admin>${skeletonRows(6)}</div>
    <div class="viz-tip" role="tooltip" hidden></div>`);
  const root = $('[data-admin]', container);
  const tip = $('.viz-tip', container);

  const card = (id, title, body, { sub = '', table = '', wide = false } = {}) => `
    <section class="card admin-card ${wide ? 'wide' : ''}" id="${id}">
      <div class="card-head"><h2>${title}</h2>${table ? `<button class="btn btn-ghost btn-sm" data-table="${id}" aria-pressed="${tables.has(id)}">${tables.has(id) ? 'Voir le graphique' : 'Voir le tableau'}</button>` : ''}</div>
      ${sub ? `<p class="faint admin-sub">${sub}</p>` : ''}
      <div class="admin-body">${tables.has(id) && table ? table : body}</div>
    </section>`;

  const tableOf = (head, rows) => `<div class="admin-table-wrap"><table class="admin-table"><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

  function paint() {
    const d = data;
    const k = d.kpis;
    if (!k.events) {
      mount(root, html`<section class="card">${emptyState('grid', 'Pas encore de données', 'La mesure démarre avec cette version : reviens après quelques visites des étudiants.')}</section>`);
      return;
    }
    const width = Math.min(root.clientWidth - 48, 1100);
    const delta = k.activePrev ? `${k.activePeriod >= k.activePrev ? '↑' : '↓'} contre ${k.activePrev} avant` : 'première période mesurée';
    const tiles = [
      ['Actifs aujourd’hui', nf(k.activeToday), ''],
      ['Actifs sur 7 jours', nf(k.active7), ''],
      [`Actifs sur ${d.period.days} jours`, nf(k.activePeriod), delta],
      ['Sessions', nf(k.sessions), `${String(k.sessionsPerUser).replace('.', ',')} par étudiant`],
      ['Durée médiane d’une session', `${String(k.medianSessionMin).replace('.', ',')} min`, ''],
      ['Reviennent (2 jours ou plus)', pc(k.returning), ''],
      ['Sessions depuis l’app installée', pc(k.appShare), `${pc(k.mobileShare)} sur téléphone`],
      ['Satisfaction', d.feedback?.count ? `${String(d.feedback.avg).replace('.', ',')}/5` : '–', d.feedback?.count ? `${d.feedback.count} avis · objectif 4,5` : 'aucun avis'],
    ];
    const used = d.features.filter(x => x.users);
    const unused = d.features.filter(x => !x.users);
    const trend = x => (x.trend > 15 ? `↑ ${x.trend} %` : x.trend < -15 ? `↓ ${Math.abs(x.trend)} %` : 'stable');

    mount(root, raw(`
      <section class="card admin-insights wide">
        <div class="card-head"><h2>À retenir</h2></div>
        <ul>${d.insights.map(i => `<li class="ins-${i.level}">${i.level === 'warn' ? '⚠' : i.level === 'good' ? '✓' : 'ℹ'} <span>${esc(i.text)}</span></li>`).join('')}</ul>
      </section>

      <section class="stat-tiles wide" aria-label="Chiffres clés">${tiles.map(([l, v, s]) => `<div class="stat"><span class="stat-label">${l}</span><b class="stat-value">${v}</b>${s ? `<small>${esc(s)}</small>` : ''}</div>`).join('')}</section>

      ${card('actifs', 'Étudiants actifs par jour', `<div class="viz-wrap" data-viz="line">${lineChart(d.daily, width)}</div>`,
        { wide: true, sub: 'Un étudiant compte une fois par jour, quel que soit le nombre de visites.', table: tableOf(['Jour', 'Étudiants actifs', 'Sessions'], d.daily.map(x => [x.day, x.users, x.sessions])) })}

      ${card('services', 'Services, du plus au moins utilisé', hbars(d.features, { value: x => x.users, label: x => x.label, sub: x => `${x.events} usage${x.events > 1 ? 's' : ''} · ${pc(x.reach)} des actifs · ${trend(x)}`, empty: 'jamais' }),
        { wide: true, sub: `Nombre d’étudiants qui ont utilisé chaque service sur ${d.period.days} jours. ${used.length} services utilisés, ${unused.length} jamais.`,
          table: tableOf(['Service', 'Rubrique', 'Étudiants', 'Usages', '% des actifs', 'Tendance', 'Dernier usage'], d.features.map(x => [x.label, x.area, x.users, x.events, pc(x.reach), trend(x), x.last ? f.dayMonth(x.last) : '–'])) })}

      ${card('parcours', 'Parcours : où les étudiants s’arrêtent', `<div class="funnels">${d.funnels.map(funnel).join('')}</div>`,
        { wide: true, sub: 'Étudiants qui atteignent chaque étape ; le pourcentage compare à l’étape précédente.',
          table: tableOf(['Parcours', 'Étape', 'Étudiants', '% de l’étape d’avant'], d.funnels.flatMap(fn => fn.steps.map(s => [fn.label, s.label, s.users, s.index ? pc(s.rate) : '–']))) })}

      ${card('heures', 'Quand le Hub est utilisé', heatmap(d.heat), { sub: 'Actions par jour de la semaine et par heure (heure de Paris).',
        table: tableOf(['Jour', ...Array.from({ length: 24 }, (_, h) => `${h}h`)], WEEK_ORDER.map(w => [DAYS_FR[w], ...d.heat[w]])) })}

      ${card('retention', 'Les étudiants reviennent-ils ?', d.cohorts.length ? cohortTable(d.cohorts) : '<p class="muted">Pas encore assez de semaines.</p>',
        { sub: 'Part des étudiants arrivés une semaine donnée qui reviennent 1, 2, 3 ou 4 semaines après.' })}

      ${card('ecrans', 'Temps passé par écran', d.screens.length ? hbars(d.screens, { value: x => x.medianSec, label: x => x.label, sub: x => `${x.visits} visites`, fmt: v => `${v} s` }) : '<p class="muted">Pas encore de mesure.</p>',
        { sub: 'Durée médiane d’une visite.', table: tableOf(['Écran', 'Durée médiane', 'Visites'], d.screens.map(x => [x.label, `${x.medianSec} s`, x.visits])) })}

      ${card('appareils', 'Appareils', `${segmented(d.devices)}
        <div class="mini-lists"><div><h4>Navigateurs</h4>${hbars(Object.entries(d.browsers).sort((a, b) => b[1] - a[1]).map(([n, v]) => ({ n, v })), { value: x => x.v, label: x => x.n })}</div>
        <div><h4>Langue</h4>${hbars(Object.entries(d.langs).sort((a, b) => b[1] - a[1]).map(([n, v]) => ({ n: n === 'fr' ? 'Français' : n === 'en' ? 'Anglais' : n, v })), { value: x => x.v, label: x => x.n })}</div></div>`,
        { sub: 'Sessions par type d’appareil et de navigateur.' })}

      ${card('etudiants', 'Étudiants (pseudonymes)', tableOf(['Étudiant', 'Jours actifs', 'Sessions', 'Arrivé le', 'Dernière visite', 'Services les plus utilisés'],
        d.students.map(s => [s.who, s.daysActive, s.sessions, f.dayMonth(s.first), f.relative(s.last), s.top.join(', ') || '–'])),
        { wide: true, sub: 'Chaque étudiant garde le même pseudonyme ; aucun nom, aucun contenu. « Toi », c’est ton compte.' })}

      ${card('moi', 'Mon activité', d.me.length ? `<ol class="act-timeline">${d.me.map(e => `<li><time>${f.dayMonth(e.ts)} ${f.time(e.ts)}</time><span>${esc(e.what)}</span><small>${e.device === 'mobile|app' ? 'app' : e.device?.startsWith('mobile') ? 'téléphone' : 'ordinateur'}</small></li>`).join('')}</ol>` : '<p class="muted">Rien encore sur la période.</p>',
        { sub: 'Tes 80 dernières actions.' })}

      ${card('avis', 'Avis et messages des étudiants', d.feedback?.count || d.feedback?.recent?.length ? `
        ${d.feedback.count ? hbars(d.feedback.dist, { value: x => x.count, label: x => `${x.stars} ★` }) : ''}
        <ul class="fb-list">${(d.feedback.recent || []).map(m => `<li><small>${f.dayMonth(m.created)} · ${m.kind === 'rating' ? `avis ${m.rating}/5` : m.kind === 'bug' ? 'problème' : m.kind === 'idea' ? 'idée' : 'autre'}</small><p>${esc(m.message)}</p>${m.photos && m.id != null ? `<div class="fb-list-photos">${Array.from({ length: Math.min(3, m.photos) }, (_, n) => `<a href="/api/admin/feedback/${encodeURIComponent(m.id)}/photos/${n}" target="_blank" rel="noopener"><img src="/api/admin/feedback/${encodeURIComponent(m.id)}/photos/${n}" alt="Photo ${n + 1} jointe au message" loading="lazy"></a>`).join('')}</div>` : ''}${m.kind !== 'rating' && m.id != null ? replyBox(m) : ''}</li>`).join('')}</ul>` : '<p class="muted">Aucun avis ni message sur la période.</p>',
        { sub: 'Notes « Donner mon avis » et messages « Écrire à l’équipe ».' })}

      ${card('erreurs', 'Erreurs dans le navigateur', Object.keys(d.errors).length ? hbars(Object.entries(d.errors).map(([v, n]) => ({ v, n })), { value: x => x.n, label: x => x.v }) : '<p class="muted">Aucune erreur remontée. ✓</p>',
        { sub: 'Le détail (message, ligne) est dans le journal du Worker.' })}
    `));
  }

  async function load() {
    mount(root, skeletonRows(6));
    try {
      data = await api.get(`/admin/usage?days=${days}`);
      paint();
    } catch (err) {
      mount(root, html`<section class="card">${errorState(err)}</section>`);
    }
  }

  on(container, 'click', '[data-d]', (_e, b) => {
    days = Number(b.dataset.d);
    container.querySelectorAll('[data-d]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    history.replaceState(null, '', `#/admin?days=${days}`);
    load();
  });
  on(container, 'click', '[data-refresh]', () => load());
  container.addEventListener('submit', async e => {
    const form = e.target.closest('[data-reply]');
    if (!form) return;
    e.preventDefault();
    const message = form.message.value.trim();
    if (message.length < 2) return form.message.focus();
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      await api.post(`/admin/feedback/${encodeURIComponent(form.dataset.reply)}/reply`, { message });
      toast('Réponse enregistrée : l’étudiant sera prévenu dans les 5 minutes.', { type: 'ok' });
      load();
    } catch (err) { toastError(err); btn.disabled = false; }
  });
  on(container, 'click', '[data-retry]', () => load());
  on(container, 'click', '[data-table]', (_e, b) => { const id = b.dataset.table; if (tables.has(id)) tables.delete(id); else tables.add(id); paint(); });

  // One tooltip for every chart: hover a mark, or move along the line chart.
  const showTip = (text, x, y) => { tip.textContent = text; tip.hidden = false; const r = tip.getBoundingClientRect(); tip.style.left = `${Math.min(innerWidth - r.width - 8, Math.max(8, x + 12))}px`; tip.style.top = `${Math.max(8, y - r.height - 12)}px`; };
  container.addEventListener('pointermove', e => {
    const hit = e.target.closest?.('.viz-hit');
    if (hit && data) {
      const g = JSON.parse(hit.dataset.line);
      const svg = hit.ownerSVGElement;
      const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
      const p = pt.matrixTransform(svg.getScreenCTM().inverse());
      const i = Math.max(0, Math.min(g.n - 1, Math.round(((p.x - g.l) / g.w) * (g.n - 1))));
      const day = data.daily[i];
      const cross = svg.querySelector('.viz-cross');
      const cx = g.l + (i * g.w) / Math.max(1, g.n - 1);
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.removeAttribute('hidden');
      showTip(`${f.longDate(day.day)} : ${day.users} étudiant${day.users > 1 ? 's' : ''} actif${day.users > 1 ? 's' : ''}, ${day.sessions} session${day.sessions > 1 ? 's' : ''}`, e.clientX, e.clientY);
      return;
    }
    const el = e.target.closest?.('[data-tip]');
    if (el) showTip(el.dataset.tip, e.clientX, e.clientY);
    else { tip.hidden = true; container.querySelectorAll('.viz-cross').forEach(c => c.setAttribute('hidden', '')); }
  });
  container.addEventListener('pointerleave', () => { tip.hidden = true; });

  let resizeTimer = 0;
  const onResize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => data && paint(), 200); };
  addEventListener('resize', onResize);
  load();
  return { destroy: () => removeEventListener('resize', onResize) };
}
