// Petit utilitaire partagé par les scripts : lance wrangler depuis backend/.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function wrangler(args, { input, cwd = BACKEND, quiet = false, binary = false } = {}) {
  // On Windows npx needs a shell: quote arguments containing spaces or shell characters.
  const win = process.platform === 'win32';
  const quoted = win ? args.map(a => (/[\s"&|<>^*()]/.test(a) ? `"${String(a).replace(/"/g, '""')}"` : a)) : args;
  const res = spawnSync('npx', ['--yes', 'wrangler@4', ...quoted], {
    cwd, input, encoding: binary ? 'buffer' : 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024,
  });
  if (!quiet && res.stderr) process.stderr.write(String(res.stderr).replace(/\x1b\[[0-9;]*m/g, ''));
  if (res.status !== 0) throw new Error(`wrangler ${args[0]} ${args[1] || ''} a échoué (code ${res.status})`);
  return res.stdout;
}

export function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
