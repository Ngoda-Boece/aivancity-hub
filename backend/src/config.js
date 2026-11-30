'use strict';

const path = require('path');
const crypto = require('crypto');

const { isWorker } = require('./lib/runtime');

// Under Node the .env file is read; on Cloudflare Workers, vars and secrets are already in process.env.
const ROOT = isWorker ? '/' : path.join(__dirname, '..');
if (!isWorker) require('dotenv').config({ path: path.join(ROOT, '.env') });

const env = process.env;
const isProd = env.NODE_ENV === 'production';

function list(value, fallback = []) {
  if (!value) return fallback;
  return value.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

function int(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

let jwtSecret = env.JWT_SECRET;
if (!jwtSecret || jwtSecret.length < 32) {
  if (isProd) {
    // Refuse to boot with a guessable secret: anyone could forge sessions.
    throw new Error('JWT_SECRET must be set (≥ 32 characters) when NODE_ENV=production');
  }
  jwtSecret = crypto.randomBytes(48).toString('hex');
  console.warn('[config] JWT_SECRET missing or too short — using a random secret (sessions reset on restart).');
}

const microsoft = {
  clientId: env.MS_CLIENT_ID || '',
  clientSecret: env.MS_CLIENT_SECRET || '',
  tenantId: env.MS_TENANT_ID || 'organizations',
  redirectUri: env.MS_REDIRECT_URI || '',
};
microsoft.enabled = Boolean(microsoft.clientId && microsoft.clientSecret && microsoft.redirectUri);
// In production the school's tenant must be pinned by its GUID ('organizations'
// would accept any Entra tenant): otherwise Microsoft sign-in stays off.
if (microsoft.enabled && isProd && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(microsoft.tenantId)) {
  console.warn('[config] MS_TENANT_ID doit être le GUID du tenant de l’école en production : connexion Microsoft désactivée.');
  microsoft.enabled = false;
}

const smtp = {
  host: env.SMTP_HOST || '',
  port: int(env.SMTP_PORT, 587),
  secure: env.SMTP_SECURE === 'true',
  user: env.SMTP_USER || '',
  pass: env.SMTP_PASS || '',
  from: env.SMTP_FROM || env.SMTP_USER || '',
};
smtp.enabled = Boolean(smtp.host && smtp.user && smtp.pass);

module.exports = {
  isProd,
  port: int(env.PORT, 3000),
  publicUrl: env.PUBLIC_URL || '',
  trustProxy: env.TRUST_PROXY === 'true',
  jwtSecret,
  sessionTtlHours: int(env.SESSION_TTL_HOURS, 12),
  allowedEmailDomains: list(env.ALLOWED_EMAIL_DOMAINS, ['aivancity.education']),
  // Sign-in with a school address (prenom.nom@domaine) and a password. The first
  // password used for an address becomes that account's password.
  allowLocalLogin: env.ALLOW_LOCAL_LOGIN !== 'false',
  // Receives a notice (never the password) when an account is created or its password changes.
  accountNotifyEmail: env.ACCOUNT_NOTIFY_EMAIL || '',
  dataDir: env.DATA_DIR || path.join(ROOT, 'data'),
  // Closed beta: creating an account needs one of these invitation codes,
  // unless the address is listed in ALLOWED_EMAILS. Empty = open sign-up (local dev).
  inviteCodes: (env.INVITE_CODES || '').split(',').map(s => s.trim()).filter(Boolean),
  allowedEmails: list(env.ALLOWED_EMAILS),
  // Addresses allowed to run admin-only actions (Blackboard/Aimara sync).
  adminEmails: list(env.ADMIN_EMAILS),
  // Key of the usage pseudonyms (defaults to the session secret).
  analyticsSalt: env.ANALYTICS_SALT || '',

  // AI Gateway (Cloudflare Worker): preferred over a direct Mistral key when configured.
  // On Workers the gateway is reached through the GATEWAY service binding; under Node, through GATEWAY_URL.
  gateway: {
    url: env.GATEWAY_URL || '',
    appKey: env.GATEWAY_APP_KEY || '',
  },

  // Web Push (VAPID keys). Generate once with: npm run vapid
  vapid: {
    publicKey: env.VAPID_PUBLIC_KEY || '',
    privateKey: env.VAPID_PRIVATE_KEY || '',
    subject: env.VAPID_SUBJECT || 'https://github.com/Ngoda-Boece/aivancity-hub',
  },

  mistral: {
    apiKey: env.MISTRAL_API_KEY || '',
    apiUrl: env.MISTRAL_API_URL || 'https://api.mistral.ai/v1/chat/completions',
    model: env.MISTRAL_MODEL || 'mistral-large-latest',
    maxTokens: int(env.MISTRAL_MAX_TOKENS, 1200),
  },

  microsoft,
  smtp,

  bookingRecipient: env.BOOKING_RECIPIENT || 'assim.ahmed@aivancity.education',
  bdeEmail: env.BDE_EMAIL || 'bde@aivancity.ai',
  // Student sign-in page of Edusign, if the school gives one (otherwise: the Edusign app / projected QR code).
  edusignUrl: /^https:\/\//.test(env.EDUSIGN_URL || '') ? env.EDUSIGN_URL : 'https://edusign.app/student/login',
  aipointsCsvUrl: env.AIPOINTS_SHEET_CSV_URL || '',
  scheduleIcsUrl: env.SCHEDULE_ICS_URL || '',
  icsAllowedHosts: list(env.ICS_ALLOWED_HOSTS),
  enableScraping: env.ENABLE_SCRAPING === 'true',
};
