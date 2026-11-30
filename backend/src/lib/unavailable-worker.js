'use strict';

// Stand-in for Node-only modules on Cloudflare Workers (aliased in wrangler.toml):
// the local Blackboard/Aimara scraper needs a real browser and is disabled there.
module.exports = new Proxy({}, {
  get() { throw new Error('Indisponible sur Cloudflare Workers (synchronisation locale uniquement).'); },
});
