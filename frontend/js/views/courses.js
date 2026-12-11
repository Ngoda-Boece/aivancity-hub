import { html, mount, $, on } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { api } from '../core/api.js';
import { state } from '../core/state.js';
import * as f from '../core/format.js';
import { demoBadge, skeletonRows, emptyState, errorState } from '../components/bits.js';
import { byGroup } from '../core/decks.js';

/**
 * « Cours » : the course happening now (or next), with its fiche, its
 * documents, the Edusign reminder and prefilled messages; then every notebook
 * with its sessions, fiches, documents and card progress.
 */
const BLACKBOARD = 'https://aivancity.blackboard.com/ultra/course';
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Same words in any order, « IA » read as « AI » (« Clinic IA » = « AI Clinic »). */
const words = s => norm(s).split(' ').map(w => (w === 'ia' ? 'ai' : w)).filter(Boolean).sort().join(' ');
/**
 * Which notebook a timetable entry belongs to: title contains the notebook
 * title (or the reverse), else a notebook whose folder is the course name
 * (the one with a fiche that day first).
 */
function deckForEvent(e, decks) {
  const title = norm(e.title);
  const direct = decks.find(d => { const n = norm(d.title); return n && (title.includes(n) || n.includes(title)); });
  if (direct) return direct;
  const inFolder = decks.filter(d => d.group && words(d.group) === words(e.title));
  return inFolder.find(d => ficheForDay(d, f.dayKey(e.start))) || inFolder[0] || null;
}
/** Course names for documents that have no revision notebook yet. */
const COURSE_TITLES = {
  mlops: 'MLOps', 'data-governance': 'Data Governance', 'practical-ml': 'Practical Machine Learning',
  'coding-ai-ds': 'Coding for AI & Data Science', 'info-data-security': 'Information & Data Security',
  'compliance-ai': 'Compliance & Responsible AI', 'ai-clinic': 'AI Clinic', anglais: 'Anglais',
  'hr-management': 'Human Resources Management & Collective Intelligence', 'data-wrangling': 'Data Wrangling',
  'math-deep-learning': 'Mathematical Foundations of Deep Learning',
};
/** Without a fiche, a session takes its title from its PC folder (« C01 - Perceptron… » → « Perceptron… »). */
const folderTitle = (list, s) => {
  for (const x of list) {
    const dir = String(x.source || '').split(/[\\/]/).slice(0, -1).reverse().find(p => p.toUpperCase().startsWith(s));
    if (dir) return dir.slice(s.length).replace(/^[\s·:_-]+/, '').trim();
  }
  return '';
};
const courseTitle = id => COURSE_TITLES[id] || id.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase());
/** Courses that only have documents (no notebook): shown too, without progress. */
const docOnlyCourses = (docs, decks) => [...new Set(docs.map(d => d.deck))]
  .filter(id => id && !decks.some(d => d.id === id))
  .map(id => ({ id, title: courseTitle(id), total: 0, mastered: 0, due: 0, fiches: [], docOnly: true }));

/** The fiche of that day, if the notebook has one dated that day. */
const ficheForDay = (deck, day) => deck?.fiches?.find(fi => fi.date && fi.date.slice(0, 10) === day) || null;

/** Edusign: from 5 min before the start to 15 min after. */
const signWindow = (e, now = Date.now()) => {
  const start = new Date(e.start).getTime();
  return now >= start - 5 * 60000 && now <= start + 15 * 60000;
};

const outlookDraft = (subject, body) => `https://outlook.office.com/mail/deeplink/compose?${new URLSearchParams({ subject, body }).toString().replace(/\+/g, '%20')}`;

export function signBanner(e) {
  const edusignUrl = state.campus?.edusignUrl;
  return html`<div class="notice notice-warn sign-banner" role="status">${icon('pen')}<div>
    <strong>${t('courses.signTitle')}</strong> ${t('courses.signBody', { title: e.title })}
    ${edusignUrl ? html` <a href="${edusignUrl}" target="_blank" rel="noopener">${t('courses.signOpen')}</a>` : ''}
  </div></div>`;
}

export default function coursesView({ container }) {
  mount(container, html`
    <header class="page-head">
      <div><span class="eyebrow">${t('courses.eyebrow')}</span><h1>${t('nav.courses')}</h1><p>${t('courses.lede')}</p></div>
    </header>
    <div class="courses">
      <section class="card course-now" data-now>${skeletonRows(2)}</section>
      <div data-decks>${skeletonRows(4)}</div>
    </div>`);

  async function load() {
    const now = new Date();
    const from = new Date(now.getTime() - 3 * 3600000);
    const to = new Date(now.getTime() + 7 * 86400000);
    const [sched, rev, docsRes] = await Promise.allSettled([
      api.get(`/schedule?from=${from.toISOString()}&to=${to.toISOString()}`),
      api.get('/revision'),
      api.get('/docs'),
    ]);
    const notebooks = rev.status === 'fulfilled' ? rev.value.decks || [] : [];
    const docs = docsRes.status === 'fulfilled' ? docsRes.value.docs || [] : [];
    const decks = [...notebooks, ...docOnlyCourses(docs, notebooks)];
    const schedule = sched.status === 'fulfilled' ? sched.value : null;
    paintNow(schedule, decks, docs);
    paintDecks(decks, docs, rev.status === 'rejected' && !decks.length ? rev.reason : null);
  }

  function docLink(d) {
    return html`<a class="doc-chip" href="#/doc/${d.id}">${icon(d.kind === 'tp' ? 'pen' : d.kind === 'perso' ? 'user' : 'book')}<span>${d.title}</span><small>${d.size > 1048576 ? `${(d.size / 1048576).toFixed(1).replace('.', ',')} Mo` : `${Math.max(1, Math.round(d.size / 1024))} Ko`}</small></a>`;
  }

  function paintNow(schedule, decks, docs) {
    const el = $('[data-now]', container);
    if (!schedule) { mount(el, html`<div class="card-head"><h2>${t('courses.now')}</h2></div><p class="muted">${t('courses.noSchedule')}</p>`); return; }
    const nowMs = Date.now();
    const events = (schedule.events || []).filter(e => !e.allDay && new Date(e.end).getTime() > nowMs)
      .sort((a, b) => a.start.localeCompare(b.start));
    const e = events[0];
    if (!e) { mount(el, html`<div class="card-head"><h2>${t('courses.now')}</h2></div>${emptyState('calendar', t('courses.nothingTitle'), t('courses.nothingBody'))}`); return; }
    const running = new Date(e.start).getTime() <= nowMs;
    const deck = deckForEvent(e, decks);
    const fiche = ficheForDay(deck, f.dayKey(e.start));
    const sessionDocs = !deck ? [] : fiche ? docs.filter(d => d.deck === deck.id && d.session === fiche.session && d.kind !== 'perso').sort(bySupportFirst)
      : deck.docOnly ? docs.filter(d => d.deck === deck.id && d.kind !== 'perso').slice(0, 4) : [];
    const subject = `${e.title} · ${f.longDate(e.start)}`;
    mount(el, html`
      <div class="card-head"><h2>${running ? t('courses.running') : t('courses.next')}</h2>${schedule.demo || schedule.source === 'demo' ? demoBadge() : ''}</div>
      ${signWindow(e) && !(schedule.demo || schedule.source === 'demo') ? signBanner(e) : ''}
      <div class="course-now-main">
        <div><h3>${e.title}</h3>
          <p class="muted">${f.longDate(e.start)} · ${f.time(e.start)} – ${f.time(e.end)}${e.room || e.location ? ` · ${e.room || e.location}` : ''}</p>
          ${e.description ? html`<p class="faint course-desc">${e.description.split('\n')[0]}</p>` : ''}</div>
      </div>
      ${fiche ? html`<a class="course-fiche" href="#/fiche/${deck.id}/${fiche.session}">${icon('book')}<span><b>${fiche.session} · ${fiche.title}</b><small>${t('courses.ficheOfDay')}</small></span>${icon('chevronRight')}</a>` : ''}
      ${sessionDocs.length ? html`<div class="doc-chips">${sessionDocs.map(docLink)}</div>` : ''}
      <div class="course-actions">
        ${deck && !deck.docOnly ? html`<a class="btn btn-sm btn-primary" href="#/assistant/study?course=${deck.id}${fiche ? `/${fiche.session}` : ''}">${icon('sparkles')}${t('courses.askStudy')}</a>
          <a class="btn btn-sm" href="#/revise">${icon('target')}${t('courses.revise')}</a>` : ''}
        <a class="btn btn-sm" href="${outlookDraft(subject, t('courses.draftBody'))}" target="_blank" rel="noopener">${icon('mail')}${t('courses.writeTeacher')}</a>
        <a class="btn btn-sm btn-ghost" href="https://teams.microsoft.com/" target="_blank" rel="noopener">${icon('users')}Teams</a>
      </div>
      <p class="faint course-note">${t('courses.prefillNote')}</p>`);
  }

  function paintDecks(decks, docs, err) {
    const el = $('[data-decks]', container);
    if (err) { mount(el, html`<section class="card">${errorState(err)}</section>`); return; }
    if (!decks.length) {
      mount(el, html`<section class="card">${emptyState('book', t('courses.noDecksTitle'), t('courses.noDecksBody'))}</section>`);
      return;
    }
    mount(el, byGroup(decks).map(g => (g.group
      ? html`<section class="deck-folder" aria-label="${g.group}">
          <header class="deck-folder-head">${icon('folder')}<h2>${g.group}</h2><small>${t('courses.folderCount', { n: g.decks.length })}</small></header>
          ${g.decks.map(d => deckCard(d, docs, true))}
        </section>`
      : deckCard(g.decks[0], docs, false))));
  }

  /** One notebook; inside a folder its title is one level below the folder's. */
  function deckCard(d, docs, nested) {
    const mine = docs.filter(x => x.deck === d.id);
    const sessions = [...new Set([...(d.fiches || []).map(fi => fi.session), ...mine.map(x => x.session).filter(Boolean)])].sort();
    const others = mine.filter(x => !x.session || x.kind === 'perso');
    const pct = d.total ? Math.round((d.mastered / d.total) * 100) : 0;
    return html`<section class="card course-deck${nested ? ' in-folder' : ''}">
      <div class="card-head">${nested ? html`<h3>${d.title}</h3>` : html`<h2>${d.title}</h2>`}
        <a class="btn btn-sm btn-ghost" href="${BLACKBOARD}" target="_blank" rel="noopener">${icon('external')}Blackboard</a></div>
      ${d.docOnly ? '' : html`<div class="deck-progress" role="img" aria-label="${t('courses.progressAria', { pct, mastered: d.mastered, total: d.total })}">
        <div class="bar"><i style="width:${pct}%"></i></div>
        <small>${t('courses.progress', { mastered: d.mastered, total: d.total })}${d.due ? ` · ${t('courses.due', { n: d.due })}` : ''}</small>
      </div>`}
      ${!mine.length ? html`<p class="faint deck-nodocs">${t('courses.noDocs')} <a href="#/settings#synchro-pc">${t('courses.howSync')}</a></p>` : ''}
      <ul class="session-list">${sessions.map(s => {
        const fi = (d.fiches || []).find(x => x.session === s);
        const sd = mine.filter(x => x.session === s && x.kind !== 'perso').sort(bySupportFirst);
        return html`<li>
          <details>
            <summary><b>${s}</b><span>${fi?.title || folderTitle(sd, s) || t('courses.session')}</span>${fi?.date ? html`<small>${f.dayMonth(fi.date)}</small>` : ''}${sd.length ? html`<span class="badge">${sd.length} ${icon('book')}</span>` : ''}</summary>
            <div class="session-body">
              <div class="course-actions">
                ${fi ? html`<a class="btn btn-sm" href="#/fiche/${d.id}/${s}">${icon('book')}${t('courses.readFiche')}</a>` : ''}
                ${d.docOnly ? '' : html`<a class="btn btn-sm" href="#/assistant/study?course=${d.id}/${s}">${icon('sparkles')}${t('courses.askStudy')}</a>`}
              </div>
              ${sd.length ? html`<div class="doc-chips">${sd.map(docLink)}</div>` : ''}
            </div>
          </details>
        </li>`;
      })}</ul>
      ${others.length ? html`<details class="other-docs">
        <summary>${icon('folder')}<b>${t('courses.otherDocs')}</b><span class="badge">${others.length}</span></summary>
        ${folderBody(folderTree(others))}
      </details>` : ''}
    </section>`;
  }

  /** Course material first, then its lab, then anything else. */
  function bySupportFirst(a, b) {
    const rank = k => ({ support: 0, tp: 1 }[k] ?? 2);
    return rank(a.kind) - rank(b.kind) || String(a.title).localeCompare(String(b.title), 'fr');
  }

  /**
   * Documents outside a session as a tree of their PC folders (« 03_Mes travaux › Lumina AI »),
   * numbering prefixes hidden. Course folders first, the student's own work last.
   */
  function folderTree(list) {
    const root = { name: '', docs: [], kids: new Map(), mine: false };
    for (const x of list) {
      const parts = String(x.source || '').split(/[\\/]/).slice(0, -1).filter(Boolean);
      let node = root;
      for (const raw of parts) {
        const name = raw.replace(/^\d+[ _-]*/, '').replace(/_/g, ' ').trim() || raw;
        if (!node.kids.has(name)) node.kids.set(name, { name, docs: [], kids: new Map(), mine: node.mine || /^mes travaux$/i.test(name) });
        node = node.kids.get(name);
      }
      node.docs.push(x);
    }
    return root;
  }
  const countDocs = n => n.docs.length + [...n.kids.values()].reduce((k, c) => k + countDocs(c), 0);
  function folderBody(node) {
    const kids = [...node.kids.values()].sort((a, b) => a.mine - b.mine || a.name.localeCompare(b.name, 'fr'));
    return html`${node.docs.length ? html`<div class="doc-chips">${node.docs.sort(bySupportFirst).map(docLink)}</div>` : ''}
      ${kids.map(k => html`<details class="doc-folder${k.mine ? ' is-mine' : ''}">
        <summary>${icon(k.mine ? 'user' : 'folder')}<span>${k.name}</span><span class="badge">${countDocs(k)}</span></summary>
        ${/^mes travaux$/i.test(k.name) ? html`<p class="faint">${t('courses.myWorkHint')}</p>` : ''}
        ${folderBody(k)}
      </details>`)}`;
  }

  on(container, 'click', '[data-retry]', () => load());
  load();
  // The Edusign window opens and closes with time: refresh the "now" card every minute.
  const timer = setInterval(load, 60000);
  return { destroy: () => clearInterval(timer) };
}
