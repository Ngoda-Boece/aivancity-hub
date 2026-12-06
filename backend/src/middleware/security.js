'use strict';

const config = require('../config');
const { HttpError } = require('../lib/http');

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self' https://login.microsoftonline.com",
  "object-src 'none'",
].join('; ');

/** Hardening headers (helmet-equivalent, no dependency). */
function securityHeaders(req, res, next) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

/** Minimal cookie parser (avoids the cookie-parser dependency). */
function parseCookies(req, _res, next) {
  req.cookies = {};
  const header = req.headers.cookie;
  if (header) {
    for (const part of header.split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      const key = part.slice(0, eq).trim();
      try { req.cookies[key] = decodeURIComponent(part.slice(eq + 1).trim()); } catch { /* malformed */ }
    }
  }
  next();
}

/**
 * CSRF guard for state-changing API calls. The session cookie is SameSite=Lax,
 * and on top of that every mutating request must carry a custom header, which
 * a cross-site form cannot set and a cross-origin fetch cannot send without a
 * CORS preflight that this server never approves.
 */
function csrfGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'aivancity-hub' || !sameOrigin(req)) {
    return next(new HttpError(403, 'csrf', 'Requête refusée.'));
  }
  next();
}

/**
 * Second CSRF layer: a browser always sends Origin on a cross-site POST/PUT/DELETE,
 * and a page cannot forge it. Absent Origin (curl, server scripts) is allowed:
 * those clients carry no victim's cookie. "null" (sandboxed frames, file://) is refused.
 */
function sameOrigin(req) {
  const origin = req.get('Origin');
  if (origin === undefined) return true;
  const host = req.get('Host');
  const allowed = new Set([`https://${host}`, `http://${host}`]);
  if (config.publicUrl) allowed.add(new URL(config.publicUrl).origin);
  return allowed.has(origin);
}

module.exports = { securityHeaders, parseCookies, csrfGuard };
