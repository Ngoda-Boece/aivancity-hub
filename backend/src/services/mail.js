'use strict';

const config = require('../config');
const microsoft = require('./microsoft');
const { isWorker } = require('../lib/runtime');

/**
 * Outgoing mail through the Hub's SMTP service account (SMTP_* settings):
 *  - Node.js: nodemailer;
 *  - Cloudflare Workers: worker-mailer over a TCP socket (nodemailer cannot run there).
 * TLS certificates are always verified. In tests, without SMTP, messages are kept
 * in `outbox` so the reset flow can be checked end to end.
 */
const outbox = [];
let transporter = null;

async function deliver({ to, subject, html, text, replyTo }) {
  const from = { name: 'Aivancity Hub', email: config.smtp.from };
  if (!config.smtp.enabled) {
    if (process.env.NODE_ENV === 'test') { outbox.push({ to, subject, html, text }); return { sent: true, via: 'test' }; }
    return { sent: false };
  }
  if (isWorker) {
    const { WorkerMailer } = require('worker-mailer');
    await WorkerMailer.send({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      startTls: !config.smtp.secure,
      credentials: { username: config.smtp.user, password: config.smtp.pass },
      authType: ['plain', 'login'],
      socketTimeoutMs: 15000,
      responseTimeoutMs: 15000,
    }, { from, to, subject, html, text, ...(replyTo ? { reply: replyTo } : {}) });
    return { sent: true, via: 'smtp' };
  }
  if (!transporter) {
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: { user: config.smtp.user, pass: config.smtp.pass },
    });
  }
  await transporter.sendMail({
    from: `"${from.name}" <${from.email}>`, to, subject, html, text,
    ...(replyTo ? { replyTo: { name: replyTo.name, address: replyTo.email } } : {}),
  });
  return { sent: true, via: 'smtp' };
}

/**
 * Sends an email using the best available channel:
 *   1. Microsoft Graph, as the signed-in student (SSO sessions);
 *   2. the configured SMTP service account, with Reply-To set to the student;
 *   3. otherwise returns { sent: false } so the client can open a pre-filled
 *      mailto: draft in the student's own mail app.
 * The student's password is never needed or stored.
 */
async function sendAsStudent({ session, user, to, subject, html }) {
  if (user.provider === 'microsoft' && session?.state?.ms) {
    await microsoft.sendMail(session.state, { to, subject, html });
    return { sent: true, via: 'microsoft' };
  }
  if (config.smtp.enabled) {
    return deliver({ to, subject, html, replyTo: { name: user.name.replace(/"/g, ''), email: user.email } });
  }
  return { sent: false, via: 'mailto' };
}

const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/**
 * Security notice to the Hub administrator (account created, password changed).
 * Without SMTP it is only logged. It never contains a password.
 */
async function notifyAdmin({ subject, lines }) {
  console.info(`[accounts] ${subject} — ${lines.join(' · ')}`);
  if (!config.accountNotifyEmail || !config.smtp.enabled) return { sent: false };
  return deliver({
    to: config.accountNotifyEmail,
    subject: `[Aivancity Hub] ${subject}`,
    html: `<p>${lines.map(esc).join('<br>')}</p><p>Si ce n’est pas l’étudiant concerné, supprimez le compte : <code>npm run effacer -- --email &lt;adresse&gt; --remote</code>.</p>`,
  });
}

/** Simple, readable HTML e-mail with a plain-text twin (no images, no tracking). */
function layout({ title, paragraphs, button }) {
  const btn = button
    ? `<p style="margin:28px 0"><a href="${esc(button.href)}" style="background:#1f3a5f;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block">${esc(button.label)}</a></p>
       <p style="color:#555;font-size:13px">${esc(button.fallback)}<br><span style="word-break:break-all">${esc(button.href)}</span></p>`
    : '';
  const html = `<!doctype html><html lang="fr"><body style="margin:0;background:#f4f1ea;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#1d1d1b">
  <div style="max-width:520px;margin:0 auto;padding:32px 24px">
    <p style="font-weight:700;letter-spacing:.02em">aivancity <span style="color:#8a6d3b">hub</span></p>
    <div style="background:#fff;border-radius:12px;padding:28px 24px">
      <h1 style="font-size:20px;margin:0 0 16px">${esc(title)}</h1>
      ${paragraphs.slice(0, 1).map(p => `<p style="line-height:1.55">${esc(p)}</p>`).join('')}
      ${btn}
      ${paragraphs.slice(1).map(p => `<p style="line-height:1.55;color:#444">${esc(p)}</p>`).join('')}
    </div>
    <p style="color:#777;font-size:12px;margin-top:20px">Aivancity Hub · projet étudiant, non officiel. Cet e-mail est automatique.</p>
  </div></body></html>`;
  const text = [title, '', paragraphs[0], ...(button ? ['', `${button.label} : ${button.href}`] : []), '', ...paragraphs.slice(1)].join('\n');
  return { html, text };
}

/** The « Mot de passe oublié » e-mail: link valid `minutes` minutes, single use. */
async function sendPasswordReset({ to, link, minutes }) {
  const { html, text } = layout({
    title: 'Réinitialiser ton mot de passe',
    paragraphs: [
      'Quelqu’un (sans doute toi) a demandé à changer le mot de passe de ton compte Aivancity Hub.',
      `Ce lien marche une seule fois, pendant ${minutes} minutes. Après, il faudra en redemander un.`,
      'Tu n’as rien demandé ? Ignore cet e-mail : ton mot de passe ne change pas tant que personne n’ouvre ce lien.',
      'EN — Someone asked to reset your Aivancity Hub password. The button works once, for ' + minutes + ' minutes. If it wasn’t you, ignore this e-mail.',
    ],
    button: { href: link, label: 'Choisir un nouveau mot de passe', fallback: 'Le bouton ne marche pas ? Copie ce lien dans ton navigateur :' },
  });
  return deliver({ to, subject: 'Réinitialise ton mot de passe Aivancity Hub', html, text });
}

/** New account (REQUIRE_EMAIL_VERIFICATION): proves that the address belongs to the person signing up. */
async function sendAccountConfirmation({ to, link, minutes }) {
  const { html, text } = layout({
    title: 'Confirme ton adresse',
    paragraphs: [
      'Quelqu’un (sans doute toi) veut créer un compte Aivancity Hub avec cette adresse. Pour le créer, choisis ton mot de passe avec ce lien.',
      `Il marche une seule fois, pendant ${minutes} minutes.`,
      'Tu n’as rien demandé ? Ignore cet e-mail : aucun compte n’est créé tant que personne n’ouvre ce lien.',
      'EN — Someone wants to create an Aivancity Hub account with this address. The button works once, for ' + minutes + ' minutes. If it wasn’t you, ignore this e-mail.',
    ],
    button: { href: link, label: 'Créer mon compte', fallback: 'Le bouton ne marche pas ? Copie ce lien dans ton navigateur :' },
  });
  return deliver({ to, subject: 'Crée ton compte Aivancity Hub', html, text });
}

/** Tells the student their password just changed (reset link or Settings). */
async function sendPasswordChanged({ to, when, how }) {
  const { html, text } = layout({
    title: 'Ton mot de passe a été modifié',
    paragraphs: [
      `Le mot de passe de ton compte Aivancity Hub a été modifié le ${when} (${how}). Toutes les autres sessions ont été déconnectées.`,
      'C’est bien toi ? Tu n’as rien à faire.',
      'Ce n’est pas toi ? Sur la page de connexion du Hub, clique sur « Mot de passe oublié ? » pour reprendre la main, puis préviens l’administrateur.',
      'EN — Your Aivancity Hub password was just changed. If it wasn’t you, use « Forgot password? » on the sign-in page.',
    ],
  });
  return deliver({ to, subject: 'Ton mot de passe Aivancity Hub a été modifié', html, text });
}

module.exports = { sendAsStudent, notifyAdmin, sendPasswordReset, sendPasswordChanged, sendAccountConfirmation, outbox };
