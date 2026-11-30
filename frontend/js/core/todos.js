import { api } from './api.js';
import { storage, userKey } from './state.js';

/**
 * To-dos shared between all the student's devices.
 *  - The screen updates at once (optimistic), then the change goes to the server.
 *  - Offline, changes wait in an outbox and are replayed when the network is back.
 *  - The last list seen is cached so the card is never empty while loading.
 *  - Tasks kept only in this browser before sync existed are imported once.
 */
const cacheKey = () => userKey('todos-cache');
const outboxKey = () => userKey('todos-outbox');
const legacyKey = () => userKey('todos');
const listeners = new Set();

let todos = null;

const sorted = list => [...list].sort((a, b) => (a.done - b.done) || (b.createdAt || '').localeCompare(a.createdAt || ''));
const save = list => { todos = sorted(list); storage.set(cacheKey(), todos); listeners.forEach(fn => fn(todos)); };
const isNetworkError = err => !navigator.onLine || err?.name === 'TypeError' || err?.status === 0 || err?.code === 'network';

export const onTodosChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const cachedTodos = () => todos || storage.get(cacheKey(), null) || storage.get(legacyKey(), []);
export const pendingCount = () => storage.get(outboxKey(), []).length;

async function send(op) {
  if (op.type === 'add') return api.post('/me/todos', op.item);
  if (op.type === 'update') return api.patch(`/me/todos/${encodeURIComponent(op.id)}`, op.patch);
  if (op.type === 'remove') return api.del(`/me/todos/${encodeURIComponent(op.id)}`);
}

async function run(op) {
  if (pendingCount()) return queue(op); // keep order behind earlier offline changes
  try {
    await send(op);
  } catch (err) {
    if (isNetworkError(err)) return queue(op);
    if (err?.status === 404 && op.type !== 'add') return; // already gone on another device
    throw err;
  }
}

function queue(op) {
  const box = storage.get(outboxKey(), []);
  box.push(op);
  storage.set(outboxKey(), box.slice(-200));
  notify(); // the card shows "waiting for the network"
}

const notify = () => listeners.forEach(fn => fn(cachedTodos()));

/** Replays offline changes in order; stops at the first network failure. */
export async function flushOutbox() {
  let box = storage.get(outboxKey(), []);
  while (box.length) {
    try {
      await send(box[0]);
    } catch (err) {
      if (isNetworkError(err)) return false;
      // A change the server refuses (e.g. task deleted elsewhere) is dropped, not retried forever.
    }
    box = box.slice(1);
    storage.set(outboxKey(), box);
    if (!box.length) notify();
  }
  return true;
}

/** Server list (after replaying the outbox and importing legacy local tasks). */
export async function loadTodos() {
  await flushOutbox();
  let { todos: server } = await api.get('/me/todos');
  const legacy = storage.get(legacyKey(), null);
  if (legacy?.length) {
    const known = new Set(server.map(x => x.id));
    const items = legacy.filter(x => !known.has(x.id) && x.title).map(x => ({ id: x.id, title: x.title, due: x.due || null, done: Boolean(x.done) }));
    if (items.length) ({ todos: server } = await api.post('/me/todos', { items }));
  }
  if (legacy) storage.remove(legacyKey());
  save(server);
  return todos;
}

export async function addTodo({ title, due = null }) {
  const item = { id: crypto.randomUUID(), title, due, done: false, createdAt: new Date().toISOString() };
  save([item, ...cachedTodos()]);
  await run({ type: 'add', item });
  return item;
}

export async function toggleTodo(id) {
  const current = cachedTodos().find(x => x.id === id);
  if (!current) return;
  const done = !current.done;
  save(cachedTodos().map(x => (x.id === id ? { ...x, done } : x)));
  await run({ type: 'update', id, patch: { done } });
  return done;
}

export async function removeTodo(id) {
  const removed = cachedTodos().find(x => x.id === id);
  save(cachedTodos().filter(x => x.id !== id));
  await run({ type: 'remove', id });
  return removed;
}

/** Undo of a deletion: same id, same content, back on every device. */
export async function restoreTodo(item) {
  if (cachedTodos().some(x => x.id === item.id)) return;
  save([...cachedTodos(), item]);
  await run({ type: 'add', item: { id: item.id, title: item.title, due: item.due, done: item.done, createdAt: item.createdAt } });
}
