/** App-wide state, event bus and resilient localStorage access. */

export const state = {
  authConfig: null,
  user: null,
  capabilities: {},
  prefs: {},
  campus: null,
};

const bus = new EventTarget();
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));
export const listen = (name, fn) => {
  const handler = e => fn(e.detail);
  bus.addEventListener(name, handler);
  return () => bus.removeEventListener(name, handler);
};

const PREFIX = 'ah:';

/**
 * Kept when signing out:
 *  - small display flags (« guide already seen »…), no personal content;
 *  - changes the server has not received yet: erasing them would lose the student's work.
 *    They stay under his own key and are sent at his next sign-in.
 */
const FLAGS = ['welcome-v1', 'release-seen', 'setup-hidden', 'install-banner-until', 'rating-asked', 'usage-off', 'chats-migrated'];
const UNSENT = /^(todos-outbox|revision-outbox|todos|jobs:saved|chat:.+)$/;
const keptAtSignOut = (key, value) => FLAGS.includes(key) || (UNSENT.test(key) && value !== '[]');

/** localStorage can throw (private mode, blocked storage): never let it break the app. */
export const storage = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem(PREFIX + key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* quota or disabled */ }
  },
  remove(key) {
    try { localStorage.removeItem(PREFIX + key); } catch { /* ignore */ }
  },
  clearUserData({ signOut = false } = {}) {
    try {
      for (const k of Object.keys(localStorage).filter(x => x.startsWith(`${PREFIX}u:`))) {
        const key = k.split(':').slice(3).join(':'); // ah:u:<address>:<key>
        if (!(signOut && keptAtSignOut(key, localStorage.getItem(k)))) localStorage.removeItem(k);
      }
      for (const k of Object.keys(sessionStorage).filter(x => x.startsWith(PREFIX))) sessionStorage.removeItem(k);
    } catch { /* ignore */ }
  },
};

/** Per-user storage key, so two students sharing a browser never see each other's data. */
export const userKey = key => `u:${state.user?.email || 'anon'}:${key}`;
