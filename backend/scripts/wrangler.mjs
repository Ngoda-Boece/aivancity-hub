// Petit utilitaire partagé par les scripts : lance wrangler depuis backend/.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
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
  if (res.status !== 0) {
    // In quiet mode the reason was hidden: say why it failed.
    const why = quiet ? `\n${String(res.stderr || res.stdout || res.error?.message || '').replace(/\x1b\[[0-9;]*m/g, '').trim().slice(-1500)}` : '';
    throw new Error(`wrangler ${args[0]} ${args[1] || ''} a échoué (code ${res.status})${why}`);
  }
  return res.stdout;
}

/**
 * Runs SQL from a temporary file. Use it for any text typed by a person: on Windows,
 * a line break or a % inside a command-line argument would be cut or replaced.
 */
export function execSql(sql, target) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sql-'));
  try {
    const file = path.join(dir, 'run.sql');
    fs.writeFileSync(file, `${sql}\n`);
    wrangler(['d1', 'execute', 'aivancity-hub', target, '--yes', '--file', file], { quiet: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
