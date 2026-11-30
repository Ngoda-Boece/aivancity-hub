'use strict';

/** True when running inside Cloudflare Workers (workerd), false under Node.js. */
const isWorker = typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';

module.exports = { isWorker };
