'use strict';

const config = require('../config');
const { HttpError } = require('../lib/http');

/**
 * Streams a chat completion from Mistral. Calls onDelta(text) for each token
 * chunk and resolves with the full reply. Aborts upstream when `signal` fires
 * (e.g. the student pressed "stop" or closed the tab).
 */
/** The AI Gateway is used when configured: service binding on Workers, URL under Node. */
function gatewayTarget() {
  const binding = globalThis.__HUB_ENV?.GATEWAY;
  if (config.gateway.appKey && binding) return { fetch: (url, init) => binding.fetch(url, init), url: 'https://ai-gateway/v1/chat/completions' };
  if (config.gateway.appKey && config.gateway.url) return { fetch, url: `${config.gateway.url.replace(/\/$/, '')}/v1/chat/completions` };
  return null;
}

function aiAvailable() {
  return Boolean(gatewayTarget() || config.mistral.apiKey);
}

/** Pseudonymous, stable user id for the gateway's per-tester quotas (never the e-mail itself). */
function pseudonym(email) {
  return require('crypto').createHash('sha256').update(`hub:${String(email || '').toLowerCase()}`).digest('hex').slice(0, 24);
}

function request(provider, { messages, temperature, signal, user, task }) {
  if (provider.kind === 'gateway') {
    return provider.fetch(provider.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${config.gateway.appKey}` },
      body: JSON.stringify({ task, user: pseudonym(user), data_class: 'personal', stream: true, temperature, messages }),
      signal,
    });
  }
  return fetch(config.mistral.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${config.mistral.apiKey}` },
    body: JSON.stringify({ model: config.mistral.model, messages, temperature, max_tokens: config.mistral.maxTokens, stream: true }),
    signal,
  });
}

/** Reads one provider's SSE stream. `state.first` turns true at the first token. */
async function readStream(provider, res, onDelta, state) {
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    console.error(`[ai] ${provider.kind} HTTP ${res.status}: ${detail.slice(0, 300)}`);
    if (res.status === 401) throw new HttpError(502, 'ai_auth', 'Accès au service IA refusé (clé invalide).');
    if (res.status === 429 && provider.kind === 'gateway') throw new HttpError(429, 'ai_quota', 'Quota IA du jour atteint, réessayez demain.');
    if (res.status === 429) throw new HttpError(503, 'ai_busy', 'Le service IA est saturé, réessayez dans un instant.');
    throw new HttpError(502, 'ai_error', 'Le service IA a renvoyé une erreur.');
  }
  if (res.headers.get('x-gateway-degraded') === '1') console.warn('[ai] gateway: réponse d’un modèle de repli');

  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return full;
      let json;
      try { json = JSON.parse(data); } catch { continue; } // partial or keep-alive line
      if (json.error) {
        // The gateway reports a cut-off as data: {"error":{"code":"interrupted"}}.
        const code = json.error.code || 'ai_error';
        throw new HttpError(502, code === 'interrupted' ? 'ai_interrupted' : 'ai_error', code === 'interrupted' ? 'La réponse a été interrompue.' : 'Le service IA a renvoyé une erreur.');
      }
      const delta = json.choices?.[0]?.delta?.content;
      if (delta) { state.first = true; full += delta; onDelta(delta); }
    }
  }
  return full;
}

/** Longest silence accepted from a provider, before the first word or between two words. */
const SILENCE_MS = Number(process.env.AI_SILENCE_MS) || 60000;

/** One attempt with one provider, cut off when the student stops it or when it goes silent. */
async function attempt(provider, { signal, onDelta, ...options }, state) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  let silent = false;
  let timer;
  const watch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { silent = true; stop(); }, SILENCE_MS);
  };
  watch();
  try {
    const res = await request(provider, { ...options, signal: controller.signal });
    return await readStream(provider, res, text => { watch(); onDelta(text); }, state);
  } catch (err) {
    throw silent ? new HttpError(504, 'ai_timeout', 'Le service IA ne répond pas, réessayez dans un instant.') : err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

/**
 * Streams a chat completion. Calls onDelta(text) per chunk and resolves with
 * the full reply. Order: AI Gateway, then Mistral — the fallback only happens
 * before the first token, never in the middle of an answer.
 */
async function streamChat({ messages, temperature, signal, onDelta, user, task = 'assistant' }) {
  const providers = [];
  const gateway = gatewayTarget();
  if (gateway) providers.push({ kind: 'gateway', ...gateway });
  if (config.mistral.apiKey) providers.push({ kind: 'mistral' });
  if (!providers.length) throw new HttpError(503, 'ai_not_configured', "L'assistant IA n'est pas configuré.");

  let lastError;
  for (const provider of providers) {
    const state = { first: false };
    try {
      return await attempt(provider, { messages, temperature, signal, onDelta, user, task }, state);
    } catch (err) {
      if (signal?.aborted || state.first) throw err; // stopped by the student, or already streaming
      lastError = err;
      console.warn(`[ai] ${provider.kind} indisponible avant le premier mot : ${err.message}`);
    }
  }
  throw lastError instanceof HttpError ? lastError : new HttpError(502, 'ai_error', 'Le service IA a renvoyé une erreur.');
}

module.exports = { streamChat, aiAvailable, pseudonym };