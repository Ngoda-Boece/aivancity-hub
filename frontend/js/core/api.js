import { t } from './i18n.js';
import { emit } from './state.js';

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const HEADERS = { 'X-Requested-With': 'aivancity-hub' };

async function send(method, path, body, { signal } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { ...HEADERS, 'Content-Type': 'application/json' } : HEADERS,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, 'network', t('errors.network'));
  }
  return res;
}

async function parse(res) {
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = data?.error || {};
    if (res.status === 401 && e.code === 'unauthenticated') emit('unauthorized');
    throw new ApiError(res.status, e.code || `http_${res.status}`, e.message || t('errors.generic'), e.details);
  }
  return data;
}

const RETRY_DELAYS = [500, 1500];
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Network or server trouble: the same request may work later (as opposed to a refusal). */
export const transient = status => status === 0 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;

/**
 * Reads are retried quietly (twice, 0.5 s then 1.5 s) when the network or the
 * server hiccups — typically the first call after the phone wakes the app up.
 * The skeleton stays on screen meanwhile, so « Réessayer » only shows for a
 * real failure. Writes are never retried automatically (no double booking).
 */
async function request(method, path, body, opts) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await parse(await send(method, path, body, opts));
    } catch (err) {
      const retry = method === 'GET' && err instanceof ApiError && transient(err.status) && attempt < RETRY_DELAYS.length && !opts?.signal?.aborted;
      if (!retry) throw err;
      await sleep(RETRY_DELAYS[attempt]);
    }
  }
}

export const api = {
  get: (path, opts) => request('GET', path, undefined, opts),
  post: (path, body = {}, opts) => request('POST', path, body, opts),
  put: (path, body = {}, opts) => request('PUT', path, body, opts),
  patch: (path, body = {}, opts) => request('PATCH', path, body, opts),
  del: (path, opts) => request('DELETE', path, undefined, opts),
};

/**
 * Streams an assistant reply (Server-Sent Events over POST). Calls onDelta
 * with each text chunk; resolves when the server sends `done`.
 */
export async function streamChat({ botId, messages, lang, course, signal, onDelta }) {
  const res = await send('POST', '/chat', { botId, messages, lang, course }, { signal });
  if (!res.ok || !res.headers.get('content-type')?.includes('text/event-stream')) return parse(res);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep;
    while ((sep = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (!event || data == null) continue;
      const payload = JSON.parse(data);
      if (event === 'delta') onDelta(payload.text);
      else if (event === 'error') throw new ApiError(502, 'stream', payload.message);
      else if (event === 'done') return;
    }
  }
}
