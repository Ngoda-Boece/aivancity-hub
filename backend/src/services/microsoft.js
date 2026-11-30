'use strict';

const crypto = require('crypto');
const config = require('../config');
const { HttpError, fetchWithTimeout } = require('../lib/http');

/**
 * Microsoft Entra ID (Azure AD) sign-in — authorization code flow with PKCE —
 * plus the two Graph calls the hub needs: reading the Outlook calendar and
 * sending mail as the student. Active only when MS_CLIENT_ID, MS_CLIENT_SECRET
 * and MS_REDIRECT_URI are configured.
 */

const ms = config.microsoft;
const SCOPES = 'openid profile email offline_access User.Read Calendars.Read Mail.Send';
const authority = () => `https://login.microsoftonline.com/${encodeURIComponent(ms.tenantId)}/oauth2/v2.0`;
const GRAPH = 'https://graph.microsoft.com/v1.0';

const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function createAuthRequest() {
  const state = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const params = new URLSearchParams({
    client_id: ms.clientId,
    response_type: 'code',
    redirect_uri: ms.redirectUri,
    response_mode: 'query',
    scope: SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return { url: `${authority()}/authorize?${params}`, state, verifier };
}

async function tokenRequest(body) {
  const res = await fetchWithTimeout(`${authority()}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: ms.clientId, client_secret: ms.clientSecret, scope: SCOPES, ...body }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.warn('[microsoft] token error:', json.error, json.error_description?.split('\n')[0]);
    throw new HttpError(401, 'ms_token', 'Connexion Microsoft refusée ou expirée.');
  }
  const session = {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: Date.now() + (json.expires_in - 60) * 1000,
  };
  if (json.id_token) session.identity = checkIdToken(json.id_token);
  return session;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Checks the id_token received directly from the token endpoint (TLS + client
 * secret, so OIDC allows skipping the signature check): it must be issued for
 * this app, by the school's tenant. Without this, with the default
 * 'organizations' tenant, any Entra tenant could sign in and claim a school
 * address through its own `mail` attribute (nOAuth).
 */
function checkIdToken(idToken) {
  let claims;
  try {
    claims = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    throw new HttpError(401, 'ms_token', 'Réponse Microsoft invalide.');
  }
  const tid = String(claims.tid || '');
  const fail = why => { console.warn('[microsoft] id_token refusé :', why); throw new HttpError(403, 'ms_tenant', 'Ce compte Microsoft n’appartient pas à l’école.'); };
  if (claims.aud !== ms.clientId) fail('aud');
  if (!GUID.test(tid) || claims.iss !== `https://login.microsoftonline.com/${tid}/v2.0`) fail('iss');
  if (GUID.test(ms.tenantId) && tid.toLowerCase() !== ms.tenantId.toLowerCase()) fail('tid');
  if (claims.exp && claims.exp * 1000 < Date.now() - 5 * 60 * 1000) fail('exp');
  return { tid, oid: claims.oid, upn: String(claims.preferred_username || '').toLowerCase() };
}

const exchangeCode = (code, verifier) =>
  tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: ms.redirectUri, code_verifier: verifier });

/** Returns a valid access token, refreshing it when expired. Mutates `state.ms`. */
async function accessToken(state) {
  if (!state?.ms) throw new HttpError(401, 'ms_reconnect', 'Reconnectez-vous avec Microsoft.');
  if (Date.now() < state.ms.expiresAt) return state.ms.accessToken;
  if (!state.ms.refreshToken) throw new HttpError(401, 'ms_reconnect', 'Reconnectez-vous avec Microsoft.');
  const identity = state.ms.identity;
  state.ms = { identity, ...await tokenRequest({ grant_type: 'refresh_token', refresh_token: state.ms.refreshToken }) };
  return state.ms.accessToken;
}

async function graph(state, path, options = {}) {
  const token = await accessToken(state);
  const res = await fetchWithTimeout(`${GRAPH}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...options.headers },
  }, 15000);
  if (res.status === 202 || res.status === 204) return null;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.warn(`[graph] ${path} → ${res.status}`, json.error?.code);
    throw new HttpError(res.status === 403 ? 403 : 502, 'graph_error', json.error?.message || 'Erreur Microsoft Graph.');
  }
  return json;
}

/**
 * Identity = userPrincipalName of the school tenant, never the editable mail
 * attribute. Refused when the token was not checked against the tenant.
 */
async function getProfile(state) {
  if (!state?.ms?.identity) throw new HttpError(403, 'ms_tenant', 'Ce compte Microsoft n’appartient pas à l’école.');
  const me = await graph(state, '/me?$select=displayName,userPrincipalName');
  const upn = String(me.userPrincipalName || state.ms.identity.upn || '').toLowerCase();
  return { name: me.displayName, email: upn };
}

async function getCalendar(state, from, to) {
  const q = new URLSearchParams({
    startDateTime: from.toISOString(),
    endDateTime: to.toISOString(),
    $select: 'id,subject,start,end,location,bodyPreview,isAllDay,isCancelled',
    $orderby: 'start/dateTime',
    $top: '250',
  });
  const json = await graph(state, `/me/calendarView?${q}`, { headers: { Prefer: 'outlook.timezone="UTC"' } });
  return (json.value || []).filter(e => !e.isCancelled).map(e => ({
    id: e.id,
    title: e.subject || '(sans titre)',
    start: new Date(`${e.start.dateTime}Z`).toISOString(),
    end: new Date(`${e.end.dateTime}Z`).toISOString(),
    location: e.location?.displayName || '',
    description: (e.bodyPreview || '').slice(0, 300),
    allDay: e.isAllDay,
  }));
}

async function sendMail(state, { to, subject, html, replyTo }) {
  await graph(state, '/me/sendMail', {
    method: 'POST',
    body: JSON.stringify({
      message: {
        subject,
        body: { contentType: 'HTML', content: html },
        toRecipients: [{ emailAddress: { address: to } }],
        ...(replyTo ? { replyTo: [{ emailAddress: { address: replyTo } }] } : {}),
      },
      saveToSentItems: true,
    }),
  });
}

module.exports = { checkIdToken, createAuthRequest, exchangeCode, getProfile, getCalendar, sendMail };
