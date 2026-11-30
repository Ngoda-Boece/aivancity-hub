// Génère et dépose les secrets du Worker sans jamais les afficher.
//   node scripts/setup-secrets.mjs --out <dossier privé hors dépôt> [--gateway ../../ai-gateway] [--force]
// - JWT_SECRET, VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY, INVITE_CODES (un code), GATEWAY_APP_KEY ;
// - la même clé d'application est posée comme APP_KEY_HUB sur le Worker ai-gateway (rotation) ;
// - seul le code d'invitation est écrit, dans <out>/code-invitation.txt (à garder privé).
// Sans --force, ne remplace pas des secrets déjà présents.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wrangler, arg, BACKEND } from './wrangler.mjs';
import webpush from '../src/services/webpush.js';

const out = arg('out');
if (!out || out === true) { console.error('Indiquez --out <dossier privé>'); process.exit(1); }
const gatewayDir = arg('gateway', path.resolve(BACKEND, '..', '..', 'ai-gateway'));
const force = Boolean(arg('force', false));

let existing = [];
try { existing = JSON.parse(wrangler(['secret', 'list', '--format', 'json'], { quiet: true }) || '[]').map(s => s.name); } catch { /* Worker not deployed yet */ }
if (existing.includes('JWT_SECRET') && !force) {
  console.log('Secrets déjà en place (utilisez --force pour les remplacer). Rien n’a changé.');
  process.exit(0);
}

const vapid = await webpush.generateVapidKeys();
const invite = `HUB-${crypto.randomBytes(4).toString('hex').toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
const appKey = crypto.randomBytes(32).toString('base64url');
const secrets = {
  JWT_SECRET: crypto.randomBytes(48).toString('hex'),
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  INVITE_CODES: invite,
  GATEWAY_APP_KEY: appKey,
};

// Fichier temporaire lu par « wrangler secret bulk », supprimé juste après.
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-secrets-')), 'secrets.json');
try {
  fs.writeFileSync(tmp, JSON.stringify(secrets), { mode: 0o600 });
  wrangler(['secret', 'bulk', tmp]);
  fs.writeFileSync(tmp, JSON.stringify({ APP_KEY_HUB: appKey }), { mode: 0o600 });
  wrangler(['secret', 'bulk', tmp], { cwd: gatewayDir });
} finally {
  fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
}

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'code-invitation.txt'),
  `Code d'invitation Aivancity Hub (bêta fermée)\n${invite}\n\nÀ saisir une seule fois, à la création du compte. Ne pas le publier.\n`);
console.log(`Secrets déposés : ${Object.keys(secrets).join(', ')} + APP_KEY_HUB sur ai-gateway.`);
console.log(`Code d'invitation écrit dans ${path.join(out, 'code-invitation.txt')}`);
