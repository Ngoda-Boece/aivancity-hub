'use strict';

const express = require('express');
const { HttpError, asyncRoute } = require('../lib/http');
const { rateLimit } = require('../lib/rateLimit');
const { isPushEndpoint } = require('../services/webpush');
const push = require('../services/notifications');
const { cleanText } = require('../lib/text');

const router = express.Router();

router.get('/push', (req, res) => {
  res.json(push.publicState(req.user.email));
});

router.post('/push/subscribe', rateLimit({ windowMs: 60 * 60 * 1000, max: 20, name: 'push-sub' }), (req, res) => {
  const sub = req.body?.subscription;
  const ok = sub && typeof sub.endpoint === 'string' && sub.endpoint.length < 1000 && isPushEndpoint(sub.endpoint)
    && typeof sub.keys?.p256dh === 'string' && sub.keys.p256dh.length < 200
    && typeof sub.keys?.auth === 'string' && sub.keys.auth.length < 100;
  if (!ok) throw new HttpError(400, 'bad_subscription', 'Abonnement aux notifications invalide.');
  const id = push.subscribe(req.user.email, sub, cleanText(req.body?.label, 60));
  res.json({ id, ...push.publicState(req.user.email) });
});

router.post('/push/unsubscribe', (req, res) => {
  push.unsubscribe(req.user.email, { endpoint: String(req.body?.endpoint || ''), id: String(req.body?.id || '') });
  res.json(push.publicState(req.user.email));
});

router.put('/push/prefs', (req, res) => {
  res.json({ prefs: push.setPrefs(req.user.email, req.body || {}) });
});

router.post('/push/test', rateLimit({ windowMs: 10 * 60 * 1000, max: 5, name: 'push-test' }), asyncRoute(async (req, res) => {
  const result = await push.notifyUser(req.user.email, {
    title: 'Aivancity Hub',
    body: 'Les notifications fonctionnent sur cet appareil.',
    tag: 'test', url: '/#/settings',
  }, { urgency: 'high', ttl: 300 });
  if (!result.sent) throw new HttpError(502, 'push_failed', 'Aucun appareil n’a reçu la notification. Réactivez-les dans Paramètres.');
  res.json(result);
}));

module.exports = router;
