/* Aivancity Hub — service worker: offline shell, push notifications. */
const VERSION = 'hub-v1';
const SHELL = [
  '/', '/index.html', '/manifest.webmanifest',
  '/css/tokens.css', '/css/base.css', '/css/layout.css', '/css/components.css', '/css/views.css',
  '/js/main.js', '/assets/favicon.svg', '/assets/icons/icon-192.png', '/assets/icons/badge-96.png',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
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
      const copy = res.clone();
      caches.open(VERSION).then(c => c.put('/index.html', copy));
      return res;
    }).catch(() => caches.match('/index.html')));
    return;
  }

  // Static files: cache, refreshed in the background.
  event.respondWith(caches.match(req).then(hit => {
    const network = fetch(req).then(res => {
      if (res.ok && res.type === 'basic') caches.open(VERSION).then(c => c.put(req, res.clone()));
      return res;
    }).catch(() => hit);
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
