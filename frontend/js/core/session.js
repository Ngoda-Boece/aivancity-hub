import { state, storage, emit } from './state.js';
import { api } from './api.js';
import { flushOutbox } from './todos.js';
import { flushAnswers } from './revision.js';

/** Loads the signed-in user (or leaves state.user null on 401). */
export async function loadSession() {
  try {
    const { user } = await api.get('/auth/session');
    if (!user) { state.user = null; return; }
    const me = await api.get('/me');
    Object.assign(state, { user: me.user, capabilities: me.capabilities, prefs: me.prefs });
    state.campus ||= await api.get('/campus');
  } catch (err) {
    if (err.status !== 401) throw err;
    state.user = null;
  }
}

/**
 * Signs out. Throws when the server cannot be reached: the session cookie would still
 * be valid, and showing the sign-in screen would wrongly suggest that it is over.
 */
export async function logout() {
  await Promise.allSettled([flushOutbox(), flushAnswers()]); // changes made offline leave first
  await api.post('/auth/logout');
  storage.clearUserData({ signOut: true }); // nothing personal stays on a shared computer
  Object.assign(state, { user: null, capabilities: {}, prefs: {} });
  emit('logout');
}
