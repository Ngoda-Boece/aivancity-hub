/* Aivancity Hub — service worker: offline shell, push notifications. */
const VERSION = 'hub-v30';
// '/index.html' is not listed: the host redirects it to '/', and a redirected
// response cannot answer a navigation (the browser would show its error page offline).
const SHELL = [
  '/', '/manifest.webmanifest',
  '/css/tokens.css', '/css/base.css', '/css/layout.css', '/css/components.css', '/css/views.css',
  // Every module, so that any screen opens offline.
  '/js/components/bits.js', '/js/components/feedback.js', '/js/components/tracker.js', '/js/components/share.js', '/js/components/deckshare.js', '/js/components/usagecard.js', '/js/core/analytics.js', '/js/components/setup.js', '/js/components/agenda.js', '/js/components/whatsnew.js', '/js/components/welcome.js', '/js/components/install.js', '/js/components/modal.js', '/js/components/palette.js', '/js/components/toast.js', '/js/core/api.js', '/js/core/decks.js', '/js/core/revision.js', '/js/core/todos.js', '/js/core/connectivity.js', '/js/core/dom.js', '/js/core/format.js', '/js/core/i18n.js', '/js/core/icons.js', '/js/core/markdown.js', '/js/core/pwa.js', '/js/core/router.js', '/js/core/session.js', '/js/core/state.js', '/js/core/theme.js', '/js/i18n/en.js', '/js/i18n/fr.js', '/js/main.js', '/js/views/assistant.js', '/js/views/fiche.js', '/js/views/courses.js', '/js/views/doc.js', '/js/views/partage.js', '/js/views/admin.js', '/js/views/revise.js', '/js/views/campus.js', '/js/views/career.js', '/js/views/home.js', '/js/views/life.js', '/js/views/login.js', '/js/views/password.js', '/js/views/schedule.js', '/js/views/settings.js', '/js/views/studies.js',
  '/assets/favicon.svg', '/assets/icons/icon-192.png', '/assets/icons/badge-96.png',
];

self.addEventListener('install', event => {
  // cache: 'reload' skips the browser's HTTP cache (1 h), so a new version never stores old files.
  event.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  // Never cache the API (personal data, sessions) nor other origins.
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    // Pages: network first, cached shell when offline.
    event.respondWith(fetch(req).then(res => {
      if (res.ok && !res.redirected && url.pathname === '/') {
        const copy = res.clone();
        caches.open(VERSION).then(c => c.put('/', copy));
      }
      return res;
    }).catch(async () => (await caches.match('/')) || Response.error()));
    return;
  }

  // Static files: cache, refreshed in the background. The copy is taken
  // synchronously, before the page starts reading the body.
  event.respondWith(caches.match(req).then(hit => {
    const network = fetch(req).then(res => {
      if (res.ok && res.type === 'basic' && !res.redirected) {
        const copy = res.clone();
        caches.open(VERSION).then(c => c.put(req, copy));
      }
      return res;
    }).catch(() => hit || Response.error());
    return hit || network;
  }));
});

self.addEventListener('push', event => {
  let msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch { msg = { body: event.data && event.data.text() }; }
  const title = msg.title || 'Aivancity Hub';
  event.waitUntil(self.registration.showNotification(title, {
    body: msg.body || '',
    tag: msg.tag || undefined,
    renotify: Boolean(msg.tag),
    icon: '/assets/icons/icon-192.png',
    badge: '/assets/icons/badge-96.png',
    data: { url: typeof msg.url === 'string' && msg.url.startsWith('/') ? msg.url : '/' },
    lang: 'fr',
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil((async () => {
    // External page (e.g. Edusign): open it directly.
    if (new URL(url, location.origin).origin !== location.origin) { await self.clients.openWindow(url); return; }
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === location.origin) {
        await w.focus();
        w.postMessage({ type: 'navigate', url });
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});

// Browser rotated the subscription: re-register it (the session cookie authenticates the call).
self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    const sub = event.newSubscription || await self.registration.pushManager.getSubscription();
    if (!sub) return;
    await fetch('/api/push/subscribe', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'aivancity-hub' },
      body: JSON.stringify({ subscription: sub.toJSON(), label: 'renouvelé' }),
    }).catch(() => {});
  })());
});
