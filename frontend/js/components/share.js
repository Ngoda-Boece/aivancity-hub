import { t } from '../core/i18n.js';
import { toast } from './toast.js';

/**
 * Share images in the spirit of Duolingo: a 1080 × 1350 card (Instagram
 * portrait) drawn on a canvas in the Hub's colours, signed « Aivancity Hub ».
 * Shared through the phone's share menu when it accepts files, downloaded
 * otherwise. Nothing is sent anywhere by the Hub itself.
 */
const W = 1080;
const H = 1350;
const NAVY = '#232641';
const NIGHT = '#0a0f1a';
const GOLD = '#b58c30';
const GOLD_LIGHT = '#e2c27a';
const CREAM = '#f6f1e7';
const DISPLAY = "'Montserrat', 'Inter', system-ui, sans-serif";
const BODY = "'Inter', system-ui, sans-serif";

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrap(ctx, text, x, y, maxWidth, lineHeight, maxLines = 3) {
  const words = String(text).split(/\s+/);
  let line = '';
  let lines = 0;
  for (let i = 0; i < words.length; i++) {
    const test = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(lines === maxLines - 1 ? `${line}…` : line, x, y);
      if (++lines >= maxLines) return y;
      line = words[i];
      y += lineHeight;
    } else line = test;
  }
  ctx.fillText(line, x, y);
  return y;
}

/**
 * data: { kicker, big, bigLabel, title, stats: [{ value, label }], footer }
 * Returns a PNG Blob.
 */
export async function drawShareCard(data) {
  await document.fonts?.ready;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Background: night blue with a soft gold glow.
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, NAVY);
  bg.addColorStop(1, NIGHT);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.82, H * 0.18, 20, W * 0.82, H * 0.18, 620);
  glow.addColorStop(0, 'rgba(181, 140, 48, 0.38)');
  glow.addColorStop(1, 'rgba(181, 140, 48, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  // Fine grid, like graph paper.
  ctx.strokeStyle = 'rgba(255,255,255,0.045)';
  ctx.lineWidth = 2;
  for (let x = 0; x < W; x += 60) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 0; y < H; y += 60) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

  // Brand.
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = CREAM;
  ctx.font = `700 46px ${DISPLAY}`;
  ctx.fillText('Aivancity', 90, 140);
  const brandW = ctx.measureText('Aivancity').width;
  ctx.fillStyle = GOLD_LIGHT;
  ctx.font = `600 46px ${DISPLAY}`;
  ctx.fillText(' Hub', 90 + brandW, 140);
  ctx.fillStyle = GOLD;
  ctx.fillRect(90, 168, 120, 6);

  // Kicker.
  ctx.fillStyle = GOLD_LIGHT;
  ctx.font = `600 34px ${DISPLAY}`;
  ctx.fillText(String(data.kicker || '').toUpperCase(), 90, 300);

  // Big number.
  ctx.fillStyle = CREAM;
  ctx.font = `700 300px ${DISPLAY}`;
  ctx.fillText(String(data.big), 80, 590);
  const bigW = ctx.measureText(String(data.big)).width;
  ctx.fillStyle = GOLD_LIGHT;
  ctx.font = `600 64px ${DISPLAY}`;
  wrap(ctx, data.bigLabel || '', 80 + bigW + 30, 520, W - (80 + bigW + 30) - 80, 72, 2);

  // Title.
  ctx.fillStyle = CREAM;
  ctx.font = `600 58px ${DISPLAY}`;
  const lastY = wrap(ctx, data.title || '', 90, 720, W - 180, 72, 3);

  // Stats tiles.
  const stats = (data.stats || []).slice(0, 3);
  const top = Math.max(lastY + 80, 880);
  const gap = 24;
  const tileW = (W - 180 - gap * (stats.length - 1)) / Math.max(stats.length, 1);
  stats.forEach((s, i) => {
    const x = 90 + i * (tileW + gap);
    roundRect(ctx, x, top, tileW, 190, 28);
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(226,194,122,0.35)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = CREAM;
    ctx.font = `700 76px ${DISPLAY}`;
    ctx.fillText(String(s.value), x + 32, top + 98);
    ctx.fillStyle = 'rgba(246,241,231,0.72)';
    ctx.font = `500 30px ${BODY}`;
    wrap(ctx, s.label, x + 32, top + 148, tileW - 56, 34, 2);
  });

  // Footer.
  ctx.fillStyle = 'rgba(246,241,231,0.6)';
  ctx.font = `500 30px ${BODY}`;
  ctx.fillText(data.footer || '', 90, H - 90);

  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

/** Shares the image through the phone's menu, or downloads it. */
export async function shareImage(blob, { filename = 'aivancity-hub.png', text = '' } = {}) {
  const file = new File([blob], filename, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(t('share.downloaded'), { type: 'ok', timeout: 2500 });
  return 'downloaded';
}
