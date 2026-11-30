'use strict';

const { HttpError } = require('./http');
const { isWorker } = require('./runtime');

/**
 * Fixed-window in-memory rate limiter. Keyed by authenticated user when
 * available, otherwise by IP. Good enough for a single instance.
 */
function rateLimit({ windowMs, max, name = 'default' }) {
  const hits = new Map();
  let nextSweep = 0;

  return (req, res, next) => {
    const key = `${name}:${req.user?.email || clientIp(req)}`;
    const now = Date.now();
    // Lazy sweep (no timer: Workers forbid timers outside a request).
    if (now >= nextSweep) {
      for (const [k, entry] of hits) if (entry.reset <= now) hits.delete(k);
      nextSweep = now + windowMs;
    }
    let entry = hits.get(key);
    if (!entry || entry.reset <= now) {
      entry = { count: 0, reset: now + windowMs };
      hits.set(key, entry);
    }
    entry.count++;
    res.setHeader('RateLimit-Limit', max);
    res.setHeader('RateLimit-Remaining', Math.max(0, max - entry.count));
    if (entry.count > max) {
      res.setHeader('Retry-After', Math.ceil((entry.reset - now) / 1000));
      return next(new HttpError(429, 'rate_limited', 'Trop de requêtes, réessayez dans un instant.'));
    }
    next();
  };
}

/** Client IP: Cloudflare's header when behind Cloudflare, else Express's view. */
function clientIp(req) {
  // Only trusted on Workers, where Cloudflare sets it; under Node anyone could send it.
  return (isWorker && req.get?.('cf-connecting-ip')) || req.ip || 'unknown';
}

module.exports = { rateLimit, clientIp };
