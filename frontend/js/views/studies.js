import { html, mount, $, on } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { storage, userKey } from '../core/state.js';
import { api } from '../core/api.js';
import * as f from '../core/format.js';
import { demoBadge, sourceBadge, skeletonRows, emptyState, errorState } from '../components/bits.js';
import { toast } from '../components/toast.js';

function weightedAverage(rows) {
  const valid = rows.filter(r => Number.isFinite(r.score) && r.score >= 0 && Number.isFinite(r.coef) && r.coef > 0);
  const coefs = valid.reduce((s, r) => s + r.coef, 0);
  return coefs ? valid.reduce((s, r) => s + (r.score / (r.outOf || 20)) * 20 * r.coef, 0) / coefs : null;
}

/* ---------------- Grades, shown to encourage ----------------
 * Per subject rather than 52 loose lines, best subjects first, mentions
 * (Validé, Bien, Très bien…) and no red: below 10 is « À renforcer ».
 * A 0 is kept in the average (it is on the transcript) but flagged, since it is
 * often a grade not entered yet or an absence to check with the school. */
const isNum = g => typeof g.score === 'number';
const withCoef = g => ({ ...g, coef: Number.isFinite(g.coef) && g.coef > 0 ? g.coef : 1 });
const MENTIONS = [[16, 'excellent'], [14, 'veryGood'], [12, 'good'], [10, 'passed'], [-1, 'toStrengthen']];
const mention = v => MENTIONS.find(([min]) => v >= min)[1];
const pillClass = v => (v >= 14 ? 'badge-ok' : v >= 10 ? 'badge-accent' : 'badge-warn');
const shortItem = s => String(s || '').replace(/\s*\(.*?\)\s*/g, ' ').replace(/contr[ôo]le continu/i, 'CC').trim();

function subjectsOf(grades) {
  const map = new Map();
  for (const g of grades.filter(isNum).map(withCoef)) {
    const key = `${g.semester || ''}|${g.course}`;
    if (!map.has(key)) map.set(key, { course: g.course, semester: g.semester || null, ue: g.ue || '', items: [] });
    map.get(key).items.push(g);
  }
  return [...map.values()].map(s => ({ ...s, avg: weightedAverage(s.items) })).filter(s => s.avg != null);
}

function averageCard(a) {
  const numeric = (a.grades || []).filter(isNum).map(withCoef);
  const avg = weightedAverage(numeric);
  if (avg == null) return html`<span class="eyebrow">${t('studies.average')}</span><p class="muted" style="margin-top:12px">${t('studies.noGrades')}</p>`;
  const subjects = subjectsOf(a.grades);
  const passed = subjects.filter(s => s.avg >= 10).length;
  const sems = [...new Set(subjects.map(s => s.semester).filter(Boolean))].sort();
  const semAvg = sem => weightedAverage(numeric.filter(g => g.semester === sem));
  const first = sems.length > 1 ? semAvg(sems[0]) : null;
  const last = sems.length > 1 ? semAvg(sems[sems.length - 1]) : null;
  const zeros = numeric.filter(g => g.score === 0);
  const withoutZeros = zeros.length ? weightedAverage(numeric.filter(g => g.score !== 0)) : null;
  return html`<span class="eyebrow">${t('studies.average')} ${a.demo ? demoBadge() : ''}</span>
    <div class="avg-line"><div class="stat-value">${f.number(avg, 1)}<small class="muted" style="font-size:1rem"> /20</small></div>
      <span class="badge ${pillClass(avg)}">${t(`studies.mentions.${mention(avg)}`)}</span></div>
    <div class="stat-label">${t('studies.passed', { n: passed, total: subjects.length })}</div>
    ${first != null && last != null ? html`<div class="avg-trend ${last >= first ? 'up' : ''}">${icon(last >= first ? 'arrowUpRight' : 'arrowRight')}<span>${t('studies.trend', { a: sems[0], b: sems[sems.length - 1], from: f.number(first, 1), to: f.number(last, 1) })}</span></div>` : ''}
    ${zeros.length ? html`<p class="avg-zeros">${t('studies.zeros', { n: zeros.length, avg: f.number(withoutZeros, 1) })}</p>` : ''}`;
}

function subjectRow(s) {
  return html`<li class="subject">
    <div class="row-main">
      <div class="row-title">${s.course}</div>
      <div class="subject-items">${s.items.map(g => html`<span class="${g.score === 0 ? 'is-zero' : ''}" title="${g.score === 0 ? t('studies.zeroHint') : ''}">${shortItem(g.item)} <b>${f.number(g.score, 2)}</b>${g.score === 0 ? html` · ${t('studies.toCheck')}` : ''}</span>`)}</div>
    </div>
    <div class="subject-end"><span class="grade-pill ${pillClass(s.avg)}">${f.number(s.avg, 1)}</span><small>${t(`studies.mentions.${mention(s.avg)}`)}</small></div>
  </li>`;
}

function gradesCard(a) {
  const subjects = subjectsOf(a.grades || []);
  const textOnly = (a.grades || []).filter(g => !isNum(g));
  if (!subjects.length && !textOnly.length) return emptyState('cap', t('studies.noGrades'), '');
  // Best subjects, each course once (its best semester).
  const seen = new Set();
  const best = [...subjects].sort((x, y) => y.avg - x.avg).filter(s => s.avg >= 12 && !seen.has(s.course) && seen.add(s.course)).slice(0, 3);
  const sems = [...new Set(subjects.map(s => s.semester))].sort().reverse(); // latest first
  const list = items => html`<ul class="subjects">${[...items].sort((x, y) => y.avg - x.avg).map(subjectRow)}</ul>`;
  return html`
    ${best.length ? html`<div class="strengths"><span class="eyebrow">${icon('star')}${t('studies.strengths')}</span>
      <div class="strength-chips">${best.map(s => html`<span class="strength">${s.course} <b>${f.number(s.avg, 1)}</b></span>`)}</div></div>` : ''}
    ${sems.length > 1 || sems[0] ? sems.map((sem, i) => {
      const items = subjects.filter(s => s.semester === sem);
      const passed = items.filter(s => s.avg >= 10).length;
      const avg = weightedAverage(items.flatMap(s => s.items));
      return html`<details class="semester" ${i === 0 ? 'open' : ''}>
        <summary><span>${t('studies.semester', { s: sem })}</span><small>${f.number(avg, 1)} /20 · ${t('studies.passedShort', { n: passed, total: items.length })}</small></summary>
        ${list(items)}</details>`;
    }) : list(subjects)}
    ${textOnly.length ? html`<p class="faint" style="margin-top:10px;font-size:var(--fs-xs)">${textOnly.map(g => `${g.course} · ${g.item} : ${g.scoreText || '—'}`).join(' · ')}</p>` : ''}`;
}

/* ---------------- Focus timer (Pomodoro) ---------------- */
function focusTimer(root) {
  const MODES = { focus: 25, short: 5, long: 15 };
  let mode = 'focus';
  let remaining = MODES.focus * 60;
  let timer = null;
  let sessions = storage.get(userKey(`focus:${f.dayKey(new Date())}`), 0);
  const baseTitle = document.title;

  const beep = () => {
    try {
      const ctx = new AudioContext();
      [0, 0.25, 0.5].forEach(d => {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.15, ctx.currentTime + d); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + d + 0.2);
        o.start(ctx.currentTime + d); o.stop(ctx.currentTime + d + 0.2);
      });
    } catch { /* audio unavailable */ }
  };

  function paint() {
    const m = String(Math.floor(remaining / 60)).padStart(2, '0');
    const s = String(remaining % 60).padStart(2, '0');
    const total = MODES[mode] * 60;
    mount(root, html`
      <div class="focus">
        <div class="segmented">${Object.keys(MODES).map(k => html`<button data-mode="${k}" aria-pressed="${k === mode}">${t(`studies.focus.${k}`)}</button>`)}</div>
        <div class="focus-dial" style="--p:${((total - remaining) / total) * 360}deg"><div><span class="mono">${m}:${s}</span><small>${t(`studies.focus.${mode}`)}</small></div></div>
        <div class="focus-actions">
          <button class="btn btn-primary btn-lg" data-toggle>${timer ? icon('pause') : icon('play')}${timer ? t('studies.focus.pause') : t('studies.focus.start')}</button>
          <button class="btn btn-lg icon-btn" data-reset aria-label="${t('studies.focus.reset')}">${icon('refresh')}</button>
        </div>
        <p class="muted">${t('studies.focus.sessions', { n: sessions })}</p>
      </div>`);
    document.title = timer ? `${m}:${s} · ${t(`studies.focus.${mode}`)}` : baseTitle;
  }

  function stop() { clearInterval(timer); timer = null; }
  function setMode(next) { stop(); mode = next; remaining = MODES[mode] * 60; paint(); }

  on(root, 'click', '[data-mode]', (_e, b) => setMode(b.dataset.mode));
  on(root, 'click', '[data-reset]', () => setMode(mode));
  on(root, 'click', '[data-toggle]', () => {
    if (timer) { stop(); return paint(); }
    timer = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        stop();
        beep();
        if (mode === 'focus') {
          sessions++;
          storage.set(userKey(`focus:${f.dayKey(new Date())}`), sessions);
          toast(t('studies.focus.doneFocus'), { type: 'ok' });
          return setMode(sessions % 4 === 0 ? 'long' : 'short');
        }
        toast(t('studies.focus.doneBreak'), { type: 'ok' });
        return setMode('focus');
      }
      paint();
    }, 1000);
    paint();
  });

  paint();
  return () => { stop(); document.title = baseTitle; };
}

/* ---------------- Average simulator ---------------- */
function simulator(root) {
  const key = userKey('simulator');
  let rows = storage.get(key, null) || [
    { name: 'Machine Learning', score: 15, coef: 3 },
    { name: 'Data Engineering', score: 13, coef: 2 },
    { name: '', score: null, coef: 1 },
  ];
  let target = storage.get(`${key}:target`, 14);

  function paint() {
    const avg = weightedAverage(rows.map(r => ({ score: r.score, coef: r.coef, outOf: 20 })));
    const missing = rows.filter(r => r.score == null && r.coef > 0);
    const known = rows.filter(r => r.score != null && r.coef > 0);
    const knownSum = known.reduce((s, r) => s + r.score * r.coef, 0);
    const knownCoef = known.reduce((s, r) => s + r.coef, 0);
    const missingCoef = missing.reduce((s, r) => s + r.coef, 0);
    const needed = missingCoef ? (target * (knownCoef + missingCoef) - knownSum) / missingCoef : null;

    mount(root, html`
      <div class="sim">
        <div class="sim-rows">
          <div class="sim-row sim-head"><span>${t('studies.sim.subject')}</span><span>${t('studies.sim.grade')}</span><span>${t('studies.sim.coef')}</span><span></span></div>
          ${rows.map((r, i) => html`<div class="sim-row">
            <input class="input" data-i="${i}" data-k="name" value="${r.name}" placeholder="${t('studies.sim.subject')}" aria-label="${t('studies.sim.subject')}">
            <input class="input mono" data-i="${i}" data-k="score" type="number" min="0" max="20" step="0.25" value="${r.score ?? ''}" placeholder="?" aria-label="${t('studies.sim.grade')}">
            <input class="input mono" data-i="${i}" data-k="coef" type="number" min="0" max="20" step="0.5" value="${r.coef}" aria-label="${t('studies.sim.coef')}">
            <button class="btn btn-ghost icon-btn" data-del="${i}" aria-label="${t('common.delete')}">${icon('x')}</button>
          </div>`)}
          <button class="btn btn-sm" data-add>${icon('plus')}${t('studies.sim.add')}</button>
        </div>
        <div class="sim-result card-ink card">
          <span class="eyebrow muted">${t('studies.sim.average')}</span>
          <div class="stat-value" style="font-size:3rem;margin:8px 0">${avg == null ? '—' : f.number(avg)}<small class="muted" style="font-size:1rem"> /20</small></div>
          <label class="sim-target">${t('studies.sim.target')} <input class="input mono" data-target type="number" min="0" max="20" step="0.5" value="${target}"></label>
          <p class="muted" style="margin-top:12px">${missing.length
            ? needed > 20 ? t('studies.sim.impossible') : needed <= 0 ? t('studies.sim.secured') : t('studies.sim.needed', { n: f.number(needed), count: missing.length })
            : t('studies.sim.leaveEmpty')}</p>
        </div>
      </div>`);
  }

  const persist = () => { storage.set(key, rows); storage.set(`${key}:target`, target); };
  root.addEventListener('change', e => {
    const el = e.target;
    if (el.dataset.target !== undefined) { target = Math.min(20, Math.max(0, parseFloat(el.value) || 0)); }
    else if (el.dataset.k) {
      const r = rows[+el.dataset.i];
      if (el.dataset.k === 'name') r.name = el.value.slice(0, 60);
      else {
        const v = el.value === '' ? null : parseFloat(el.value);
        r[el.dataset.k] = el.dataset.k === 'score' ? (v == null ? null : Math.min(20, Math.max(0, v))) : Math.max(0, v || 0);
      }
    } else return;
    persist();
    paint();
  });
  on(root, 'click', '[data-add]', () => { rows.push({ name: '', score: null, coef: 1 }); persist(); paint(); root.querySelectorAll('[data-k="name"]')[rows.length - 1]?.focus(); });
  on(root, 'click', '[data-del]', (_e, b) => { rows.splice(+b.dataset.del, 1); persist(); paint(); });
  paint();
}

export default function studiesView({ container }) {
  mount(container, html`
    <header class="page-head">
      <div><span class="eyebrow"><span class="dot"></span>${t('studies.eyebrow')}</span><h1>${t('nav.studies')}</h1><p>${t('studies.lede')}</p></div>
      <div class="actions"><a class="btn" href="https://aivancity.blackboard.com/ultra/course" target="_blank" rel="noopener">${icon('external')}Blackboard</a></div>
    </header>

    <div data-demo-note class="studies-demo"></div>
    <div class="grid studies-top">
      <section class="card avg-card"><div data-avg>${skeletonRows(1)}</div></section>
      <section class="card"><div data-att>${skeletonRows(1)}</div></section>
      <section class="card"><div data-count>${skeletonRows(1)}</div></section>
    </div>

    <div class="grid grid-2" style="margin-top:16px">
      <section class="card">
        <div class="card-head"><h2>${t('studies.grades')}</h2><span data-src></span></div>
        <div data-grades>${skeletonRows(4)}</div>
      </section>
      <section class="card">
        <div class="card-head"><h2>${t('studies.courses')}</h2></div>
        <div data-courses>${skeletonRows(4)}</div>
      </section>
    </div>

    <section class="card" style="margin-top:16px" id="simulator">
      <div class="card-head"><h2>${t('studies.sim.title')}</h2><span class="muted" style="font-size:var(--fs-sm)">${t('studies.sim.lede')}</span></div>
      <div data-sim></div>
    </section>

    <section class="card" style="margin-top:16px" id="focus">
      <div class="card-head"><h2>${t('studies.focus.title')}</h2><span class="muted" style="font-size:var(--fs-sm)">${t('studies.focus.lede')}</span></div>
      <div data-focus></div>
    </section>`);

  simulator($('[data-sim]', container));
  const stopFocus = focusTimer($('[data-focus]', container));

  async function load() {
    try {
      const { academics: a } = await api.get('/dashboard');
      mount($('[data-src]', container), sourceBadge(a.source));

      mount($('[data-avg]', container), averageCard(a));
      // Newcomer: the grades are examples until the school transcript is imported.
      mount($('[data-demo-note]', container), a.demo ? html`<div class="notice notice-info">${icon('info')}<div><strong>${t('studies.demoTitle')}</strong>${t('studies.demoBody')}</div>
        <div class="actions"><a class="btn btn-sm btn-primary" href="#/settings#equipe">${t('studies.demoCta')}</a></div></div>` : '');

      const att = a.attendance;
      mount($('[data-att]', container), att ? html`<span class="eyebrow">${t('studies.attendance')}</span>
        <div class="stat-value" style="margin-top:12px">${att.rate}%</div>
        <div class="progress" style="margin:10px 0 8px"><span style="width:${att.rate}%;background:${att.rate >= 90 ? 'var(--ok)' : att.rate >= 80 ? 'var(--warn)' : 'var(--danger)'}"></span></div>
        <div class="stat-label">${t('studies.attendanceHint', { present: att.present, absent: att.absent })}</div>
        ${att.note ? html`<details class="att-history"><summary>${t('studies.attendanceHistory')}</summary><p class="stat-label faint">${att.note}</p></details>` : ''}`
        : html`<span class="eyebrow">${t('studies.attendance')}</span><p class="muted" style="margin-top:12px">${t('studies.noAttendance')}</p>`);

      const deadlines = (a.deadlines || []).filter(d => !d.due || new Date(d.due) > Date.now());
      mount($('[data-count]', container), html`<span class="eyebrow">${t('studies.upcoming')}</span>
        <div class="stat-value" style="margin-top:12px">${deadlines.length}</div>
        <div class="stat-label">${deadlines[0] ? html`${t('studies.nextDeadline')} <b>${deadlines[0].title}</b> ${deadlines[0].due ? f.relative(deadlines[0].due) : ''}` : t('home.noDeadlines')}</div>`);

      mount($('[data-grades]', container), gradesCard(a));

      mount($('[data-courses]', container), a.courses?.length ? html`<div class="rows">${a.courses.map(c => html`
        <div class="row">
          <span class="course-dot" style="background:${f.colorFor(c.title)}"></span>
          <div class="row-main"><div class="row-title">${c.title}</div>
            ${typeof c.progress === 'number' ? html`<div class="progress" style="margin-top:6px"><span style="width:${c.progress}%;background:${f.colorFor(c.title)}"></span></div>` : ''}</div>
          <div class="row-end mono muted" style="font-size:var(--fs-sm)">${c.semester ? `${c.semester} · ` : ''}${c.code || ''}${typeof c.progress === 'number' ? html` · ${c.progress}%` : ''}</div>
        </div>`)}</div>` : emptyState('book', t('studies.noCourses'), ''));
    } catch (err) {
      mount($('[data-grades]', container), errorState(err));
    }
  }
  on(container, 'click', '[data-retry]', load);
  load();

  return { destroy: stopFocus };
}
