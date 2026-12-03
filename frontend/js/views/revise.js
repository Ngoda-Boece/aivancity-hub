import { html, mount, $, $$, on } from '../core/dom.js';
import { drawShareCard, shareImage } from '../components/share.js';
import { openDeckShare } from '../components/deckshare.js';
import { track } from '../core/analytics.js';
import { icon } from '../core/icons.js';
import { t } from '../core/i18n.js';
import { toast, toastError } from '../components/toast.js';
import { openModal } from '../components/modal.js';
import { emptyState, errorState } from '../components/bits.js';
import { byGroup } from '../core/decks.js';
import {
  loadSummary, loadSession, recordAnswer, reportCard, saveReminder, pendingAnswers,
  checkTrous, shuffle, rich, flushAnswers,
} from '../core/revision.js';

const LETTERS = 'ABCDEF';
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * « Réviser » — 5 minutes a day on the cards of your course notebooks.
 * Before: one clear call to action (how many cards, how long). During: one card
 * at a time, immediate feedback with the explanation and its source, a way to
 * report a wrong card. After: score, streak, what comes back tomorrow.
 */
export default function reviseView({ container, query }) {
  let summary = null;
  let run = null; // active session state

  const onOnline = () => flushAnswers().then(() => !run && paintHome());
  window.addEventListener('online', onOnline);

  // Delegated once for the whole view (the home is redrawn many times: binding there doubled the clicks).
  on(container, 'click', '[data-session]', (_e, b) => { if (!run) startSession({ deck: b.dataset.deck, session: b.dataset.session }); });
  on(container, 'click', '[data-share-deck]', (_e, b) => openDeckShare(b.dataset.shareDeck, b.dataset.title));

  /* ------------------------------------------------------------ home */
  let paintId = 0;
  /** One notebook of the revision home; inside a folder its title is one level below. */
  function deckCard(d, nested) {
    return html`
        <section class="card rev-deck${nested ? ' in-folder' : ''}">
          <div class="card-head">${nested ? html`<h3>${d.title}</h3>` : html`<h2>${d.title}</h2>`}<span class="badge">${t('revise.cards', { n: d.total })}</span></div>
          <div class="rev-deck-stats">
            <div><b>${d.due}</b><span>${t('revise.statDue')}</span></div>
            <div><b>${d.new}</b><span>${t('revise.statNew')}</span></div>
            <div><b>${d.mastered}</b><span>${t('revise.statMastered')}</span></div>
          </div>
          <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${d.total}" aria-valuenow="${d.mastered}" aria-label="${t('revise.masteredAria', { n: d.mastered, total: d.total })}"><span style="width:${d.total ? Math.round(d.mastered / d.total * 100) : 0}%"></span></div>
          <p class="faint rev-hint">${t('revise.bySession')}</p>
          <div class="rev-sessions">${d.sessions.map(se => html`<button class="chip-btn" data-session="${se}" data-deck="${d.id}">${se}</button>`)}</div>
          <button class="btn btn-ghost btn-sm rev-deck-share" data-share-deck="${d.id}" data-title="${d.title}">${icon('users')}${t('deckshare.button')}</button>
        </section>`;
  }

  async function paintHome() {
    run = null;
    const id = ++paintId;
    mount(container, html`
      <header class="page-head">
        <div><span class="eyebrow"><span class="dot"></span>${t('revise.eyebrow')}</span><h1>${t('nav.revise')}</h1>
        <p>${t('revise.lede')}</p></div>
      </header>
      <div data-rev-home><div class="card"><div class="skeleton" style="height:140px"></div></div></div>`);
    let failure = null;
    try {
      summary = await loadSummary();
    } catch (err) {
      failure = err;
    }
    // A session started (or the screen changed) while the figures were loading: drop this late answer.
    if (id !== paintId || run || !$('[data-rev-home]', container)) return;
    if (failure) {
      mount($('[data-rev-home]', container), errorState(failure));
      $('[data-retry]', container)?.addEventListener('click', paintHome);
      return;
    }
    const s = summary;
    const waiting = s.due + Math.min(s.decks.reduce((n, d) => n + d.new, 0), 7);
    const total = s.decks.reduce((n, d) => n + d.total, 0);
    if (!s.decks.length) {
      mount($('[data-rev-home]', container), html`<div class="card">${emptyState('book', t('revise.emptyTitle'), t('revise.emptyBody'))}</div>`);
      return;
    }
    const queued = pendingAnswers();
    mount($('[data-rev-home]', container), html`
      ${s.offline ? html`<div class="notice notice-warn" style="margin-bottom:16px">${icon('wifiOff')}<div>${t('revise.offline')}</div></div>` : ''}
      <section class="card rev-hero">
        <div class="rev-streak" aria-label="${t('revise.streakAria', { n: s.streak })}">
          <span class="rev-streak-num">${s.streak}</span><span>${t('revise.streakLabel', { n: s.streak })}</span>
        </div>
        <div class="rev-hero-main">
          <h2>${s.doneToday ? t('revise.doneTitle') : waiting ? t('revise.todayTitle') : t('revise.nothingTitle')}</h2>
          <p class="muted">${s.doneToday ? t('revise.doneBody', { n: s.answeredToday }) : waiting ? t('revise.todayBody', { due: s.due, n: Math.min(waiting, 10) }) : t('revise.nothingBody')}</p>
          ${queued ? html`<p class="faint rev-queued">${icon('clock')}${t('revise.queued', { n: queued })}</p>` : ''}
          ${s.minutes ? html`<p class="faint rev-minutes">${icon('timer')}${t('revise.minutes', { today: s.minutes.today, week: s.minutes.week })}</p>` : ''}
          ${s.streak ? html`<button class="btn btn-ghost btn-sm rev-share" data-share-streak>${icon('arrowUpRight')}${t('share.streak')}</button>` : ''}
        </div>
        <button class="btn btn-primary rev-start" data-start ${!waiting && !s.doneToday ? 'disabled' : ''}>
          ${icon('play')}${s.doneToday && !waiting ? t('revise.again') : t('revise.start', { n: Math.min(waiting || 10, 10) })}
        </button>
      </section>

      ${byGroup(s.decks).map(g => (g.group
        ? html`<section class="deck-folder" aria-label="${g.group}">
            <header class="deck-folder-head">${icon('folder')}<h2>${g.group}</h2><small>${t('courses.folderCount', { n: g.decks.length })}</small></header>
            ${g.decks.map(d => deckCard(d, true))}
          </section>`
        : deckCard(g.decks[0], false)))}

      <section class="card">
        <div class="card-head"><h2>${t('revise.reminderTitle')}</h2></div>
        <form class="rev-reminder" data-reminder>
          <label class="switch-row"><span class="switch"><input type="checkbox" name="enabled" ${s.reminder.enabled ? 'checked' : ''}><span></span></span><span>${t('revise.reminderLabel')}</span></label>
          <select class="input" name="hour" aria-label="${t('revise.reminderHour')}">
            ${Array.from({ length: 17 }, (_, i) => i + 6).map(h => html`<option value="${h}" ${s.reminder.hour === h ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`)}
          </select>
        </form>
        <p class="faint rev-hint">${t('revise.reminderHint')}</p>
      </section>
      <p class="faint rev-total">${t('revise.total', { n: total })}</p>`);

    $('[data-start]', container)?.addEventListener('click', () => startSession({}));
    $('[data-share-streak]', container)?.addEventListener('click', async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const blob = await drawShareCard({
          kicker: t('share.kickerStreak'), big: s.streak, bigLabel: t('share.days', { n: s.streak }),
          title: t('share.streakTitle'),
          stats: [
            { value: s.mastered ?? 0, label: t('share.mastered') },
            { value: s.minutes?.week ? `${s.minutes.week} min` : '< 1 min', label: t('share.thisWeek') },
            { value: s.decks.length, label: t('share.decks', { n: s.decks.length }) },
          ],
          footer: t('share.footer'),
        });
        await shareImage(blob, { filename: 'aivancity-hub-serie.png', text: t('share.text') });
      } finally { btn.disabled = false; }
    });
    const form = $('[data-reminder]', container);
    form.addEventListener('change', async e => {
      try {
        await saveReminder({ enabled: form.enabled.checked, hour: Number(form.hour.value) });
        // Feedback only when it means something: switching on/off, or a new hour while on.
        if (e.target === form.enabled || form.enabled.checked) {
          toast(form.enabled.checked ? t('revise.reminderOn', { h: form.hour.value }) : t('revise.reminderOff'), { type: 'ok', timeout: 2500 });
        }
      } catch (err) { toastError(err); }
    });
  }

  /* ------------------------------------------------------------ session */
  async function startSession({ deck, session }) {
    mount(container, html`<div class="rev-session"><div class="card"><div class="skeleton" style="height:260px"></div></div></div>`);
    let cards;
    try {
      cards = await loadSession({ deck, session, n: 10 });
    } catch (err) {
      mount(container, html`<div class="card">${errorState(err)}</div>`);
      $('[data-retry]', container)?.addEventListener('click', () => startSession({ deck, session }));
      return;
    }
    if (!cards.length) { toast(t('revise.nothingBody')); return paintHome(); }
    run = { queue: cards.map(c => ({ card: c, retry: false })), total: cards.length, done: 0, firstTry: 0, missed: [], label: session || '' };
    nextCard();
  }

  function nextCard() {
    const item = run.queue.shift();
    if (!item) return paintEnd();
    run.current = item;
    run.cardStart = performance.now();
    const c = item.card;
    const pct = Math.round((run.done / run.total) * 100);
    mount(container, html`
      <div class="rev-session">
        <div class="rev-top">
          <button class="btn btn-ghost icon-btn" data-quit aria-label="${t('revise.quit')}">${icon('x')}</button>
          <div class="progress rev-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${run.total}" aria-valuenow="${run.done}" aria-label="${t('revise.progressAria', { n: run.done, total: run.total })}"><span style="width:${pct}%"></span></div>
          <span class="rev-count">${run.done}/${run.total}</span>
        </div>
        <section class="card rev-card ${reducedMotion() ? '' : 'is-entering'}" aria-live="polite">
          <p class="eyebrow">${c.session || ''} · ${t(`revise.types.${c.type}`)}${item.retry ? html` · <span class="rev-retry">${t('revise.retry')}</span>` : ''}</p>
          <h2 class="rev-question" tabindex="-1">${rich(c.question)}</h2>
          <div class="rev-answer" data-answer></div>
          <div class="rev-feedback" data-feedback hidden></div>
        </section>
      </div>`);
    $('[data-quit]', container).addEventListener('click', quit);
    $('.rev-question', container).focus();
    paintAnswer(c);
  }

  function paintAnswer(c) {
    const el = $('[data-answer]', container);
    if (c.type === 'qcm') {
      // Choices shuffled on screen, so the right answer is never always at the same place.
      const order = shuffle(c.choix.map((text, i) => ({ text, i })));
      mount(el, html`<div class="rev-choices">${order.map((o, k) => html`
        <button class="rev-choice" data-choice="${o.i}"><span class="rev-letter" aria-hidden="true">${LETTERS[k]}</span><span>${rich(o.text)}</span></button>`)}</div>`);
      on(el, 'click', '[data-choice]', (_e, b) => {
        const ok = Number(b.dataset.choice) === c.reponse;
        $$('[data-choice]', el).forEach(x => {
          x.disabled = true;
          if (Number(x.dataset.choice) === c.reponse) x.classList.add('is-right');
        });
        if (!ok) b.classList.add('is-wrong');
        settle(ok);
      });
    } else if (c.type === 'vrai_faux') {
      mount(el, html`<div class="rev-choices rev-tf">
        <button class="rev-choice" data-tf="true">${icon('check')}<span>${t('revise.true')}</span></button>
        <button class="rev-choice" data-tf="false">${icon('x')}<span>${t('revise.false')}</span></button></div>`);
      on(el, 'click', '[data-tf]', (_e, b) => {
        const ok = (b.dataset.tf === 'true') === c.reponse;
        $$('[data-tf]', el).forEach(x => { x.disabled = true; if ((x.dataset.tf === 'true') === c.reponse) x.classList.add('is-right'); });
        if (!ok) b.classList.add('is-wrong');
        settle(ok);
      });
    } else if (c.type === 'trous') {
      mount(el, html`<form class="rev-fill" data-fill novalidate>
        <input class="input" name="v" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" aria-label="${t('revise.fillLabel')}" placeholder="${t('revise.fillPh')}">
        <button class="btn btn-primary">${t('revise.check')}</button></form>`);
      const form = $('[data-fill]', el);
      form.v.focus();
      form.addEventListener('submit', e => {
        e.preventDefault();
        if (!form.v.value.trim()) return form.v.focus();
        form.v.disabled = true;
        form.querySelector('button').disabled = true;
        settle(checkTrous(form.v.value, c.reponse), html`<p class="rev-expected">${t('revise.expected')} <code>${c.reponse}</code></p>`);
      });
    } else if (c.type === 'association') {
      const pairs = c.reponse;
      const rights = shuffle(pairs.map(p => p[1]));
      mount(el, html`<form class="rev-assoc" data-assoc novalidate>
        ${pairs.map((p, i) => html`<label class="rev-pair"><span>${rich(p[0])}</span>
          <select class="input" name="p${i}" aria-label="${t('revise.pairLabel', { left: p[0].replace(/`/g, '') })}">
            <option value="">${t('revise.choose')}</option>${rights.map(r => html`<option value="${r}">${r.replace(/`/g, '')}</option>`)}
          </select></label>`)}
        <button class="btn btn-primary">${t('revise.check')}</button></form>`);
      const form = $('[data-assoc]', el);
      form.addEventListener('submit', e => {
        e.preventDefault();
        let all = true;
        pairs.forEach((p, i) => {
          const sel = form[`p${i}`];
          const ok = sel.value === p[1];
          all &&= ok;
          sel.closest('.rev-pair').classList.add(ok ? 'is-right' : 'is-wrong');
          sel.disabled = true;
        });
        form.querySelector('button').disabled = true;
        settle(all, all ? '' : html`<ul class="rev-pairs-answer">${pairs.map(p => html`<li>${rich(p[0])} → ${rich(p[1])}</li>`)}</ul>`);
      });
    } else {
      // « Explique avec tes mots » : the student writes (or thinks), then grades himself honestly.
      mount(el, html`<form class="rev-explain" data-explain novalidate>
        <textarea class="input" name="v" rows="3" placeholder="${t('revise.explainPh')}" aria-label="${t('revise.explainLabel')}"></textarea>
        <button class="btn btn-primary">${t('revise.reveal')}</button></form>`);
      $('[data-explain]', el).addEventListener('submit', e => {
        e.preventDefault();
        const form = e.currentTarget;
        form.v.readOnly = true;
        mount(form, html`<ul class="rev-points">${(c.reponse || []).map(p => html`<li>${icon('check')}<span>${rich(p)}</span></li>`)}</ul>
          <p class="muted">${t('revise.selfGrade')}</p>
          <div class="rev-self"><button class="btn" type="button" data-self="0">${t('revise.notYet')}</button><button class="btn btn-primary" type="button" data-self="1">${t('revise.gotIt')}</button></div>`);
        on(form, 'click', '[data-self]', (_e2, b) => { $$('[data-self]', form).forEach(x => { x.disabled = true; }); settle(b.dataset.self === '1'); });
      });
    }
  }

  function settle(ok, extra = '') {
    const item = run.current;
    const c = item.card;
    // Only the first attempt counts for the spaced repetition; a retry is practice.
    if (!item.retry) {
      // Time spent on the card (the server counts 3 minutes at most).
      const ms = performance.now() - (run.cardStart || performance.now());
      run.ms = (run.ms || 0) + Math.min(ms, 180000);
      recordAnswer(c.id, ok, ms);
      if (ok) run.firstTry++;
      else { run.missed.push(c); run.queue.push({ card: c, retry: true }); }
      run.done++;
    }
    navigator.vibrate?.(ok ? 12 : [20, 40, 20]);
    const fb = $('[data-feedback]', container);
    fb.hidden = false;
    fb.className = `rev-feedback ${ok ? 'is-ok' : 'is-ko'}`;
    mount(fb, html`
      <p class="rev-verdict">${icon(ok ? 'check' : 'alert')}<strong>${ok ? t('revise.right') : t('revise.wrong')}</strong></p>
      ${extra}
      <p>${rich(c.explication)}</p>
      <p class="faint rev-source">${icon('book')}${c.source?.document || ''}${c.source?.page != null ? `, p. ${c.source.page}` : ''}</p>
      <div class="rev-fb-actions">
        <button class="btn btn-ghost btn-sm" data-report>${icon('alert')}${t('revise.report')}</button>
        <button class="btn btn-primary" data-next>${run.queue.length ? t('revise.continue') : t('revise.finish')}</button>
      </div>`);
    const nextBtn = $('[data-next]', fb);
    nextBtn.focus();
    nextBtn.addEventListener('click', nextCard);
    $('[data-report]', fb).addEventListener('click', () => openReport(c));
  }

  function openReport(c) {
    openModal({
      title: t('revise.reportTitle'),
      body: html`<p class="muted" style="margin-bottom:12px">${t('revise.reportLede')}</p>
        <div class="field"><label for="rev-note">${t('revise.reportLabel')}</label>
        <textarea class="input" id="rev-note" rows="3" maxlength="1000" placeholder="${t('revise.reportPh')}"></textarea></div>`,
      footer: html`<button class="btn" data-close>${t('common.cancel')}</button><button class="btn btn-primary" data-send>${t('revise.reportSend')}</button>`,
      onMount: (dialog, close) => {
        dialog.classList.add('is-center');
        dialog.querySelector('#rev-note').focus();
        dialog.querySelector('[data-send]').addEventListener('click', async e => {
          e.currentTarget.disabled = true;
          try {
            await reportCard(c.id, dialog.querySelector('#rev-note').value.trim());
            // The card leaves this session too.
            run.queue = run.queue.filter(x => x.card.id !== c.id);
            close();
            toast(t('revise.reported'), { type: 'ok' });
          } catch (err) { e.currentTarget.disabled = false; toastError(err); }
        });
      },
    });
  }

  async function paintEnd() {
    const score = run.firstTry;
    const total = run.total;
    const minutes = Math.max(1, Math.round((run.ms || 0) / 60000));
    track('revise.finish', { cards: total, score, min: minutes });
    const label = run.label;
    // Fresh figures (sends any queued answer first); offline, the last known ones.
    const s = await loadSummary().catch(() => summary);
    summary = s;
    run = null;
    mount(container, html`
      <div class="rev-session">
        <section class="card rev-end ${reducedMotion() ? '' : 'is-entering'}">
          <div class="rev-end-score" aria-label="${t('revise.scoreAria', { n: score, total })}"><b>${score}</b><span>/ ${total}</span></div>
          <h2>${score === total ? t('revise.endPerfect') : score >= total * 0.7 ? t('revise.endGood') : t('revise.endKeep')}</h2>
          <p class="muted">${t('revise.endBody', { missed: total - score })}</p>
          ${s ? html`<p class="rev-end-streak">${icon('trophy')}${t('revise.streakLabelFull', { n: s.streak })}</p>` : ''}
          <p class="faint rev-end-time">${icon('timer')}${t('revise.sessionTime', { min: minutes })}</p>
          ${pendingAnswers() ? html`<p class="faint">${icon('clock')}${t('revise.queued', { n: pendingAnswers() })}</p>` : ''}
          <div class="rev-end-actions">
            <button class="btn" data-home>${t('revise.backHome')}</button>
            <button class="btn" data-share-score>${icon('arrowUpRight')}${t('share.score')}</button>
            <button class="btn btn-primary" data-more>${icon('play')}${t('revise.more')}</button>
          </div>
        </section>
      </div>`);
    $('[data-home]', container).addEventListener('click', paintHome);
    $('[data-share-score]', container).addEventListener('click', async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const blob = await drawShareCard({
          kicker: t('share.kickerSession'), big: `${score}/${total}`, bigLabel: t('share.firstTry'),
          title: score === total ? t('revise.endPerfect') : label ? t('share.sessionOf', { s: label }) : t('share.sessionDone'),
          stats: [
            { value: s?.streak ?? 0, label: t('share.days', { n: s?.streak ?? 0 }) },
            { value: `${minutes} min`, label: t('share.studied') },
            { value: s?.mastered ?? 0, label: t('share.mastered') },
          ],
          footer: t('share.footer'),
        });
        await shareImage(blob, { filename: 'aivancity-hub-session.png', text: t('share.text') });
      } finally { btn.disabled = false; }
    });
    $('[data-more]', container).addEventListener('click', () => startSession({}));
    $('[data-more]', container).focus();
  }

  function quit() {
    // Answers already given are kept; nothing is lost by leaving.
    paintHome();
  }

  if (query?.session) startSession({ session: query.session, deck: query.deck });
  else if (query?.start) startSession({});
  else paintHome();

  return { destroy: () => window.removeEventListener('online', onOnline) };
}
