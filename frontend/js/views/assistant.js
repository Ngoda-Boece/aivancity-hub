import { html, mount, raw, $, on } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { t, pick, getLang } from '../core/i18n.js';
import { state, storage, userKey } from '../core/state.js';
import { api, streamChat } from '../core/api.js';
import { renderMarkdown } from '../core/markdown.js';
import { navigate } from '../core/router.js';
import { toast, toastError } from '../components/toast.js';
import { openModal, confirmDialog } from '../components/modal.js';
import * as f from '../core/format.js';
import { track } from '../core/analytics.js';

/**
 * Three assistants (Boece, Plume, Révisions), several conversations each,
 * kept on the server (/api/chats). Plume's drafts open in Outlook, never sent
 * by the Hub. Révisions cites the student's fiches with links to read them.
 */
const BOT_ICON = { boece: 'compass', email: 'pen', study: 'book' };
const BOT_COLOR = { boece: 'var(--c1)', email: 'var(--c2)', study: 'var(--c5)' };
const OLD_BOTS = { campus: 'boece', wellness: 'boece', interview: 'boece', career: 'boece', study: 'study', email: 'email' };
const newId = () => `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Conversations kept in this browser before 30/11/2026 move to the server once. */
async function migrateLocalChats() {
  const flag = userKey('chats-migrated');
  if (storage.get(flag)) return;
  for (const [old, bot] of Object.entries(OLD_BOTS)) {
    const k = userKey(`chat:${old}`);
    const messages = (storage.get(k, []) || []).filter(m => m.content && !m.error).map(({ role, content }) => ({ role, content }));
    if (!messages.length) { storage.remove(k); continue; }
    try {
      await api.put(`/chats/${newId()}`, { bot, messages, title: '' });
      storage.remove(k);
    } catch { return; } // offline: try again next time
  }
  storage.set(flag, true);
}

/** Splits Plume's ```email block into { to, subject, body }. */
function parseDraft(src) {
  const m = src.match(/```email\s*\n([\s\S]*?)```/);
  if (!m) return null;
  const [head, ...rest] = m[1].split(/\n-{3,}\s*\n/);
  const field = re => (head.match(re)?.[1] || '').trim();
  const to = field(/^(?:À|A|To)\s*:\s*(.*)$/mi);
  const subject = field(/^(?:Objet|Subject)\s*:\s*(.*)$/mi);
  const body = rest.join('\n---\n').trim();
  return { to: /^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/i.test(to) ? to : '', subject, body, raw: m[0] };
}

const outlookUrl = d => `https://outlook.office.com/mail/deeplink/compose?${new URLSearchParams({ to: d.to, subject: d.subject, body: d.body }).toString().replace(/\+/g, '%20')}`;
const mailtoUrl = d => `mailto:${encodeURIComponent(d.to)}?subject=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.body)}`;

/** [M04 · Support p.7] → link to the fiche in the app (Révisions). */
function linkCitations(htmlText, deck) {
  if (!deck) return htmlText;
  return htmlText.replace(/\[((?:[A-Z]{1,2}\d{2})(?:\s*[·,][^\]<]{0,80})?)\]/g, (all, inner) => {
    const s = inner.match(/^[A-Z]{1,2}\d{2}/)[0];
    return `<a class="cite" href="#/fiche/${encodeURIComponent(deck)}/${s}">${inner}</a>`;
  });
}

export default function assistantView({ container, params, query }) {
  const bots = state.campus?.bots || [];
  const wanted = OLD_BOTS[params.bot] && !bots.some(b => b.id === params.bot) ? OLD_BOTS[params.bot] : params.bot;
  if (params.bot && wanted !== params.bot) return navigate(`/assistant/${wanted}`, { replace: true });
  const bot = bots.find(b => b.id === params.bot);
  if (params.bot && !bot) return navigate('/assistant', { replace: true });

  const aiReady = state.capabilities.ai;
  const presetCourse = /^[a-z0-9-]{2,64}(\/[A-Za-z0-9-]{1,16})?$/.test(query.course || '') ? query.course : null;
  let conv = { id: query.c || newId(), title: '', course: presetCourse, messages: [] };
  let controller = null;
  let decks = [];

  mount(container, html`
    <div class="assistant ${bot ? 'has-chat' : ''}">
      <aside class="bot-list">
        <header class="page-head" style="margin-bottom:20px">
          <div><span class="eyebrow">${t('assistant.eyebrow')}</span><h1>${t('nav.assistant')}</h1><p>${t('assistant.lede')}</p></div>
        </header>
        ${!aiReady ? html`<div class="notice notice-warn" style="margin-bottom:16px">${icon('alert')}<div><strong>${t('assistant.offTitle')}</strong>${t('assistant.offBody')}</div></div>` : ''}
        <div class="bot-cards">
          ${bots.map(b => html`
            <a class="bot-card ${b.id === bot?.id ? 'active' : ''}" href="#/assistant/${b.id}" style="--c:${BOT_COLOR[b.id] || 'var(--c1)'}">
              <span class="bot-avatar">${icon(BOT_ICON[b.id] || 'sparkles')}</span>
              <span class="bot-text"><b>${pick(b.name)}</b><small>${pick(b.tagline)}</small></span>
              ${icon('chevronRight')}
            </a>`)}
        </div>
      </aside>

      <section class="chat card card-flush">
        ${bot ? html`
          <header class="chat-head" style="--c:${BOT_COLOR[bot.id]}">
            <a class="btn btn-ghost icon-btn chat-back" href="#/assistant" aria-label="${t('common.back')}">${icon('chevronLeft')}</a>
            <span class="bot-avatar">${icon(BOT_ICON[bot.id] || 'sparkles')}</span>
            <div class="chat-title"><b>${pick(bot.name)}</b><small data-conv-title>${pick(bot.tagline)}</small></div>
            <button class="btn btn-ghost btn-sm" data-convs aria-label="${t('assistant.convs')}">${icon('menu')}<span class="hide-sm">${t('assistant.convs')}</span></button>
            <button class="btn btn-ghost btn-sm" data-new aria-label="${t('assistant.new')}">${icon('plus')}<span class="hide-sm">${t('assistant.new')}</span></button>
          </header>
          ${bot.usesCourse ? html`<div class="chat-course" data-course-bar>
            <label for="chat-course">${t('assistant.course')}</label>
            <select class="select" id="chat-course" data-course><option value="">${t('assistant.courseNone')}</option></select>
          </div>` : ''}
          ${bot.id === 'email' ? html`<div class="notice notice-info chat-safety">${icon('info')}<div>${t('assistant.plumeNote')}</div></div>` : ''}
          <div class="chat-scroll" data-scroll><div class="chat-log" data-log aria-live="polite"></div></div>
          <form class="composer" data-form>
            <textarea class="composer-input" name="msg" rows="1" placeholder="${aiReady ? t('assistant.placeholder', { name: pick(bot.name) }) : t('assistant.offShort')}" ${aiReady ? '' : 'disabled'} maxlength="6000" aria-label="${t('assistant.placeholder', { name: pick(bot.name) })}"></textarea>
            <button class="btn btn-accent icon-btn" type="submit" data-send ${aiReady ? '' : 'disabled'} aria-label="${t('assistant.send')}">${icon('send')}</button>
          </form>
          <p class="composer-hint">${t('assistant.hint')}</p>` : html`
          <div class="chat-placeholder">
            <div class="orb-stack">${bots.map(b => html`<span style="--c:${BOT_COLOR[b.id]}">${icon(BOT_ICON[b.id] || 'sparkles')}</span>`)}</div>
            <h2>${t('assistant.pickTitle')}</h2><p class="muted">${t('assistant.pickBody')}</p>
          </div>`}
      </section>
    </div>`);

  migrateLocalChats().catch(() => {});
  if (!bot) return;

  const log = $('[data-log]', container);
  const scroller = $('[data-scroll]', container);
  const form = $('[data-form]', container);
  const input = form.msg;
  const sendBtn = $('[data-send]', container);
  const courseSel = $('[data-course]', container);
  const deckOf = () => (conv.course || '').split('/')[0] || null;

  const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
  const scrollDown = (force = false) => { if (force || nearBottom()) scroller.scrollTop = scroller.scrollHeight; };
  const showTitle = () => { $('[data-conv-title]', container).textContent = conv.title || pick(bot.tagline); };

  async function persist() {
    const messages = conv.messages.filter(m => !m.error && m.content).map(({ role, content }) => ({ role, content }));
    if (!messages.length) return;
    try {
      const r = await api.put(`/chats/${conv.id}`, { bot: bot.id, title: conv.title, course: conv.course, messages });
      conv.title = r.chat.title;
      showTitle();
      if (query.c !== conv.id) history.replaceState(null, '', `#/assistant/${bot.id}?c=${conv.id}`);
    } catch { toast(t('assistant.notSaved'), { type: 'error' }); }
  }

  function draftCard(d) {
    return html`<div class="draft-card">
      <div class="draft-meta"><span>${t('assistant.draftTo')}</span><b>${d.to || t('assistant.draftNoTo')}</b><span>${t('assistant.draftSubject')}</span><b>${d.subject || '—'}</b></div>
      <div class="draft-body">${d.body}</div>
      <div class="draft-actions">
        <a class="btn btn-sm btn-primary" href="${outlookUrl(d)}" target="_blank" rel="noopener">${icon('mail')}${t('assistant.openOutlook')}</a>
        <a class="btn btn-sm" href="${mailtoUrl(d)}">${icon('arrowUpRight')}${t('assistant.openMailto')}</a>
        <button class="btn btn-sm btn-ghost" data-copy-draft>${icon('copy')}${t('common.copy')}</button>
      </div>
      <p class="draft-warn">${icon('alert')}${t('assistant.checkBeforeSend')}</p>
    </div>`;
  }

  const bubble = (m, i) => {
    if (m.role === 'user') return html`<div class="msg user"><div class="bubble">${m.content}</div></div>`;
    const d = bot.id === 'email' && !m.streaming ? parseDraft(m.content) : null;
    const text = d ? m.content.replace(d.raw, '\n') : m.content;
    const rendered = linkCitations(renderMarkdown(text), bot.id === 'study' ? deckOf() : null);
    return html`<div class="msg bot ${m.error ? 'error' : ''}" style="--c:${BOT_COLOR[bot.id]}" data-i="${i}">
      <span class="bot-avatar sm">${icon(BOT_ICON[bot.id])}</span>
      <div class="bubble">
        ${m.error ? html`<p>${m.content}</p><button class="btn btn-sm" data-retry>${icon('refresh')}${t('common.retry')}</button>`
          : m.content ? html`${d ? draftCard(d) : ''}<div class="prose">${raw(rendered)}</div>` : html`<div class="typing"><i></i><i></i><i></i></div>`}
        ${!m.error && m.content && !m.streaming ? html`<div class="msg-tools"><button class="btn btn-ghost btn-sm" data-copy="${i}">${icon('copy')}${t('common.copy')}</button></div>` : ''}
      </div>
    </div>`;
  };

  function render() {
    if (!conv.messages.length) {
      mount(log, html`<div class="chat-intro">
        <span class="bot-avatar lg" style="--c:${BOT_COLOR[bot.id]}">${icon(BOT_ICON[bot.id])}</span>
        <h2>${pick(bot.name)}</h2><p class="muted">${pick(bot.tagline)}</p>
        ${bot.usesCourse && !conv.course ? html`<p class="faint" style="margin-top:8px">${t('assistant.pickCourse')}</p>` : ''}
        <div class="starters">${(pick(bot.starters) || []).map(s => html`<button class="starter" data-starter="${s}" ${aiReady ? '' : 'disabled'}>${s}${icon('arrowUpRight')}</button>`)}</div>
      </div>`);
      return;
    }
    mount(log, conv.messages.map(bubble));
  }

  let frame = 0;
  const renderSoon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); scrollDown(); }); };

  function setStreaming(onAir) {
    mount(sendBtn, onAir ? icon('stop') : icon('send'));
    sendBtn.setAttribute('aria-label', onAir ? t('assistant.stop') : t('assistant.send'));
    sendBtn.classList.toggle('btn-primary', onAir);
    sendBtn.classList.toggle('btn-accent', !onAir);
    sendBtn.type = onAir ? 'button' : 'submit';
  }

  async function ask(text) {
    if (controller || !aiReady) return;
    conv.messages = conv.messages.filter(m => !m.error);
    if (text) conv.messages.push({ role: 'user', content: text });
    track('assistant.send', { bot: bot.id, course: Boolean(conv.course) });
    const reply = { role: 'assistant', content: '', streaming: true };
    conv.messages.push(reply);
    render();
    scrollDown(true);
    controller = new AbortController();
    setStreaming(true);
    try {
      await streamChat({
        botId: bot.id,
        lang: getLang(),
        course: conv.course || undefined,
        signal: controller.signal,
        messages: conv.messages.filter(m => m !== reply && !m.error).map(({ role, content }) => ({ role, content })),
        onDelta: d => { reply.content += d; renderSoon(); },
      });
    } catch (err) {
      if (err.name !== 'AbortError') {
        if (!reply.content) Object.assign(reply, { content: err.message, error: true });
        else toast(err.message, { type: 'error' });
      }
    } finally {
      reply.streaming = false;
      if (!reply.content) conv.messages.pop();
      controller = null;
      setStreaming(false);
      render();
      scrollDown();
      input.focus();
      persist();
    }
  }

  function startNew() {
    controller?.abort();
    conv = { id: newId(), title: '', course: courseSel?.value || null, messages: [] };
    history.replaceState(null, '', `#/assistant/${bot.id}`);
    showTitle();
    render();
    input.focus();
  }

  async function openConv(id) {
    try {
      const { chat } = await api.get(`/chats/${id}`);
      if (chat.bot !== bot.id) return navigate(`/assistant/${chat.bot}?c=${id}`);
      controller?.abort();
      conv = { id: chat.id, title: chat.title, course: chat.course || null, messages: chat.messages };
      if (courseSel) courseSel.value = conv.course || '';
      history.replaceState(null, '', `#/assistant/${bot.id}?c=${id}`);
      showTitle();
      render();
      scrollDown(true);
    } catch (err) {
      if (err.status === 404) startNew(); else toastError(err);
    }
  }

  async function showConversations() {
    let list = [];
    try { list = (await api.get(`/chats?bot=${bot.id}`)).chats; } catch (err) { return toastError(err); }
    openModal({
      title: t('assistant.convsOf', { name: pick(bot.name) }),
      body: list.length ? html`<ul class="conv-list">${list.map(c => html`
        <li class="${c.id === conv.id ? 'current' : ''}" data-id="${c.id}">
          <button class="conv-open" data-open="${c.id}"><b>${c.title}</b><small>${f.relative(c.updated)} · ${t('assistant.msgCount', { n: c.count })}</small></button>
          <button class="btn btn-ghost icon-btn btn-sm" data-rename="${c.id}" aria-label="${t('assistant.rename')}">${icon('pen')}</button>
          <button class="btn btn-ghost icon-btn btn-sm" data-delete="${c.id}" aria-label="${t('assistant.delete')}">${icon('trash')}</button>
        </li>`)}</ul>` : html`<p class="muted">${t('assistant.noConvs')}</p>`,
      footer: html`<button class="btn btn-primary" data-new-conv data-close>${icon('plus')}${t('assistant.new')}</button>`,
      onMount(dialog, close) {
        on(dialog, 'click', '[data-open]', (_e, b) => { close(); openConv(b.dataset.open); });
        on(dialog, 'click', '[data-new-conv]', () => startNew());
        // Rename in place: the title becomes a field, Enter saves, Escape cancels.
        on(dialog, 'click', '[data-rename]', (_e, b) => {
          const li = b.closest('li');
          if ($('form', li)) return;
          const id = b.dataset.rename;
          const current = $('b', li).textContent;
          const formEl = document.createElement('form');
          formEl.className = 'conv-rename';
          mount(formEl, html`<input class="input" name="title" maxlength="80" value="${current}" aria-label="${t('assistant.rename')}"><button class="btn btn-sm btn-primary" type="submit">${t('assistant.renameSave')}</button>`);
          $('.conv-open', li).hidden = true;
          li.prepend(formEl);
          const field = formEl.title;
          field.focus(); field.select();
          const restore = () => { formEl.remove(); $('.conv-open', li).hidden = false; };
          field.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); restore(); } });
          formEl.addEventListener('submit', async e => {
            e.preventDefault();
            const title = field.value.trim();
            if (!title || title === current) return restore();
            try {
              await api.patch(`/chats/${id}`, { title });
              $('b', li).textContent = title;
              if (id === conv.id) { conv.title = title; showTitle(); }
              restore();
            } catch (err) { toastError(err); }
          });
        });
        on(dialog, 'click', '[data-delete]', async (_e, b) => {
          const id = b.dataset.delete;
          const li = b.closest('li');
          if (!(await confirmDialog({ title: t('assistant.delete'), message: t('assistant.deleteConfirm', { title: $('b', li).textContent }), confirmLabel: t('assistant.delete'), danger: true }))) return;
          try {
            await api.del(`/chats/${id}`);
            li.remove();
            if (id === conv.id) startNew();
            toast(t('assistant.deleted'), { type: 'ok', timeout: 2000 });
          } catch (err) { toastError(err); }
        });
      },
    });
  }

  form.addEventListener('submit', e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    input.style.height = '';
    ask(text);
  });
  sendBtn.addEventListener('click', () => { if (controller) controller.abort(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
  });

  on(log, 'click', '[data-starter]', (_e, b) => ask(b.dataset.starter));
  on(log, 'click', '[data-retry]', () => ask(null));
  on(log, 'click', '[data-copy]', async (_e, b) => {
    try {
      await navigator.clipboard.writeText(conv.messages[+b.dataset.copy].content);
      toast(t('common.copied'), { type: 'ok', timeout: 1800 });
    } catch { toast(t('errors.clipboard'), { type: 'error' }); }
  });
  on(log, 'click', '[data-copy-draft]', async (_e, b) => {
    const m = conv.messages[+b.closest('[data-i]').dataset.i];
    const d = parseDraft(m.content);
    try {
      await navigator.clipboard.writeText(`${d.to ? `À : ${d.to}\n` : ''}Objet : ${d.subject}\n\n${d.body}`);
      toast(t('common.copied'), { type: 'ok', timeout: 1800 });
    } catch { toast(t('errors.clipboard'), { type: 'error' }); }
  });
  $('[data-new]', container).addEventListener('click', startNew);
  $('[data-convs]', container).addEventListener('click', showConversations);

  // Révisions: the student's notebooks with fiches (whole notebook or one session).
  if (courseSel) {
    api.get('/revision').then(r => {
      decks = (r.decks || []).filter(d => d.fiches?.length);
      if (!decks.length) {
        mount($('[data-course-bar]', container), html`<p class="faint">${t('assistant.noFiches')}</p>`);
        return;
      }
      mount(courseSel, html`<option value="">${t('assistant.courseNone')}</option>${decks.map(d => html`
        <optgroup label="${d.title}"><option value="${d.id}">${t('assistant.wholeCourse', { title: d.title })}</option>
        ${d.fiches.map(fi => html`<option value="${d.id}/${fi.session}">${fi.session} · ${fi.title}</option>`)}</optgroup>`)}`);
      if (!conv.course && !query.c && decks.length === 1) conv.course = decks[0].id;
      courseSel.value = conv.course || '';
      render();
    }).catch(() => {});
    courseSel.addEventListener('change', () => {
      conv.course = courseSel.value || null;
      if (conv.messages.length) persist();
      render();
    });
  }

  if (query.c) openConv(query.c); else render();
  scrollDown(true);
  if (aiReady && matchMedia('(min-width: 961px)').matches) input.focus();

  return { destroy: () => controller?.abort() };
}
