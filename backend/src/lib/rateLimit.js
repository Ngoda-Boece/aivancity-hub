'use strict';

const { HttpError } = require('./http');
const { isWorker } = require('./runtime');
const counters = require('../services/counters');

/**
 * Fixed-window rate limiter keyed by authenticated user when available,
 * otherwise by IP. Counts are shared by every instance (D1 on Workers), so a
 * burst spread over several Cloudflare instances is still limited.
 */
function rateLimit({ windowMs, max, name = 'default' }) {
  return (req, res, next) => {
    const key = `rl:${name}:${req.user?.email || clientIp(req)}`;
    counters.hit(key, windowMs).then(({ count, resetAt }) => {
      res.setHeader('RateLimit-Limit', max);
      res.setHeader('RateLimit-Remaining', Math.max(0, max - count));
      if (count > max) {
        res.setHeader('Retry-After', Math.max(1, Math.ceil((resetAt - Date.now()) / 1000)));
        return next(new HttpError(429, 'rate_limited', 'Trop de requêtes, réessayez dans un instant.'));
      }
      next();
    }, err => {
      // Never lock everyone out because the counter store is down: log and let through.
      console.error('[rateLimit] counter unavailable:', err.message);
      next();
    });
  };
}

/** Client IP: Cloudflare's header when behind Cloudflare, else Express's view. */
function clientIp(req) {
  // Only trusted on Workers, where Cloudflare sets it; under Node anyone could send it.
  return (isWorker && req.get?.('cf-connecting-ip')) || req.ip || 'unknown';
}

module.exports = { rateLimit, clientIp };
