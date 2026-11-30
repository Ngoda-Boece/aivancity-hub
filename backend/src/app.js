'use strict';

const path = require('path');
const express = require('express');
const config = require('./config');
const { securityHeaders, parseCookies, csrfGuard } = require('./middleware/security');
const { loadSession, requireAuth } = require('./middleware/auth');
const { notFound, errorHandler } = require('./middleware/errors');

const { isWorker } = require('./lib/runtime');

// On Workers the frontend is served by static assets (wrangler.toml), not by Express.
const FRONTEND = isWorker ? null : path.join(__dirname, '..', '..', 'frontend');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use(securityHeaders);
  app.use(parseCookies);

  const api = express.Router();
  api.use(express.json({ limit: '200kb' }));
  api.use(csrfGuard);
  api.use(loadSession);
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  api.get('/health', (_req, res) => res.json({ ok: true, runtime: isWorker ? 'workers' : 'node' }));
  api.use(require('./routes/auth'));
  api.use(require('./routes/feedback').errors);

  api.use(requireAuth);
  api.use(require('./routes/me'));
  api.use(require('./routes/todos'));
  api.use(require('./routes/applications'));
  api.use(require('./routes/revision'));
  api.use(require('./routes/data'));
  api.use(require('./routes/chat'));
  api.use(require('./routes/chats'));
  api.use(require('./routes/docs'));
  api.use(require('./routes/bookings'));
  api.use(require('./routes/jobs'));
  api.use(require('./routes/sync'));
  api.use(require('./routes/push'));
  api.use(require('./routes/feedback'));
  api.use(require('./routes/usage'));

  api.use(notFound);
  app.use('/api', api);

  if (FRONTEND) app.use(express.static(FRONTEND, {
    index: 'index.html',
    setHeaders(res, file) {
      // HTML must revalidate so new deploys are picked up; assets can be cached briefly.
      res.setHeader('Cache-Control', file.endsWith('.html') || file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=3600');
    },
  }));
  if (FRONTEND) app.get('*', (_req, res) => res.sendFile(path.join(FRONTEND, 'index.html')));

  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
