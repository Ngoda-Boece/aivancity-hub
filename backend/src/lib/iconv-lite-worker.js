'use strict';

/**
 * Minimal stand-in for iconv-lite on Cloudflare Workers (aliased in
 * wrangler.toml): the real module fails to load in workerd. The API only
 * receives UTF-8 JSON, so UTF-8 / UTF-16LE / Latin-1 are enough.
 */
const norm = e => String(e || 'utf8').toLowerCase().replace(/[^a-z0-9]/g, '');
const label = e => ({ utf8: 'utf-8', ascii: 'utf-8', utf16le: 'utf-16le', ucs2: 'utf-16le' })[norm(e)] || 'latin1';
const SUPPORTED = ['utf8', 'ascii', 'utf16le', 'ucs2', 'latin1', 'iso88591', 'binary'];

module.exports = {
  encodingExists: e => SUPPORTED.includes(norm(e)),
  decode: (buf, enc) => new TextDecoder(label(enc)).decode(buf),
  encode: str => Buffer.from(String(str), 'utf8'),
  getDecoder(enc) {
    const d = new TextDecoder(label(enc));
    return { write: b => d.decode(b, { stream: true }), end: () => d.decode() };
  },
};
