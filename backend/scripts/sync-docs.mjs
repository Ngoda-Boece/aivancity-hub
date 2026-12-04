// Synchro des documents de cours depuis ton PC vers le Hub (PDF ; PPTX et DOCX convertis par LibreOffice).
//
//   Première fois, pour chaque cours :
//     npm run sync:docs -- --email prenom.nom@aivancity.education --deck mlops --dir "C:\...\MLops\_Blackboard"
//   Ensuite, tout ce qui est enregistré d'un coup :
//     npm run sync:docs
//   Options : --sans-travaux (n'envoie pas le dossier « Mes travaux », pour un camarade) · --local (D1/KV locaux de wrangler dev) · --data-dir <dossier> (serveur Node local) · --dry (rien n'est envoyé)
//             --forget <carnet> (retire un cours de la liste) · --task (affiche la commande du Planificateur de tâches)
//
// Seuls les fichiers nouveaux ou modifiés sont envoyés (empreinte SHA-256). Un fichier supprimé du dossier
// disparaît du Hub. Rien n'est jamais modifié dans ton dossier.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { wrangler, arg, BACKEND } from './wrangler.mjs';

const CONFIG = path.join(os.homedir(), '.aivancity-hub', 'sync.json');
const MAX_BYTES = 24 * 1024 * 1024; // KV : 25 Mio par valeur
const q = s => (s == null ? 'NULL' : `'${String(s).replace(/'/g, "''")}'`);
const readConfig = () => { try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch { return { courses: [] }; } };
const writeConfig = c => { fs.mkdirSync(path.dirname(CONFIG), { recursive: true }); fs.writeFileSync(CONFIG, JSON.stringify(c, null, 2)); };

if (arg('task')) {
  const cmd = `cmd /c "cd /d ${BACKEND} && npm run sync:docs >> %USERPROFILE%\\.aivancity-hub\\sync.log 2>&1"`;
  console.log('Pour lancer la synchro tous les jours à 20 h, copie cette commande dans un terminal (elle crée une tâche Windows à ton nom) :\n');
  console.log(`schtasks /Create /SC DAILY /ST 20:00 /TN "Aivancity Hub - synchro des cours" /TR "${cmd.replace(/"/g, '\\"')}" /F\n`);
  console.log('Pour la retirer : schtasks /Delete /TN "Aivancity Hub - synchro des cours" /F');
  process.exit(0);
}

const config = readConfig();
if (arg('forget')) {
  config.courses = config.courses.filter(c => c.deck !== arg('forget'));
  writeConfig(config);
  console.log(`« ${arg('forget')} » retiré de la synchro (les documents déjà envoyés restent dans le Hub).`);
  process.exit(0);
}

const target = arg('local') ? '--local' : arg('data-dir') ? null : '--remote';
const dataDir = arg('data-dir') && arg('data-dir') !== true ? arg('data-dir') : null;
const dry = Boolean(arg('dry'));

let jobs;
if (arg('dir')) {
  const email = String(arg('email', '')).toLowerCase();
  const deck = String(arg('deck', '')).toLowerCase();
  const dir = path.resolve(String(arg('dir')));
  if (!/^[^@\s]+@aivancity\.education$/.test(email) || !/^[a-z0-9-]{2,64}$/.test(deck) || !fs.existsSync(dir)) {
    console.error('Usage : npm run sync:docs -- --email prenom.nom@aivancity.education --deck <carnet> --dir "<dossier du cours>"');
    console.error(fs.existsSync(dir) ? '' : `Dossier introuvable : ${dir}`);
    process.exit(1);
  }
  jobs = [{ email, deck, dir, ...(arg('sans-travaux') ? { perso: false } : {}) }];
} else {
  jobs = config.courses;
  if (!jobs.length) { console.error('Aucun cours enregistré : lance d’abord la commande avec --email, --deck et --dir.'); process.exit(1); }
}

function soffice() {
  for (const p of ['C:/Program Files/LibreOffice/program/soffice.exe', 'C:/Program Files (x86)/LibreOffice/program/soffice.exe', '/usr/bin/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice']) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name.startsWith('.') || d.name.startsWith('_tmp') ? [] : walk(p);
    return /\.(pdf|pptx?|docx?)$/i.test(d.name) ? [p] : [];
  });
}

/** « Séance M4 · 20-11 · … » → M04 ; « J01 », « D02 » aussi. */
function sessionOf(rel, deck) {
  const m = rel.match(/S[ée]ance\s+([A-Z])\s*0?(\d{1,2})\b/i) || rel.match(/(?:^|[\\/\s_-])([A-Z])(\d{2})(?:[\\/\s_.-]|$)/);
  // « 01 Session 1 - Launch… » (Practical ML) → P01, with the course initial.
  const n = !m && rel.match(/\bSession\s+0?(\d{1,2})\b/i);
  if (n) return `${deck[0].toUpperCase()}${n[1].padStart(2, '0')}`;
  return m ? `${m[1].toUpperCase()}${m[2].padStart(2, '0')}` : null;
}
/** Anything under a « Mes travaux » folder is the student's own work (shown apart in « Cours »). */
const MINE = /(^|[\\/])(\d+[ _-]*)?mes[ _-]travaux[\\/]/i;
const kindOf = (name, rel = '') => (MINE.test(rel) ? 'perso' : /^support|cours|slides?/i.test(name) ? 'support' : /^tp\b|\btp\s*\d|travaux/i.test(name) ? 'tp' : 'document');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-docs-'));
let failed = false;
try {
  for (const job of jobs) {
    const { email, deck, dir, perso } = job;
    console.log(`\n${deck} ← ${dir}`);
    if (!fs.existsSync(dir)) { console.error('  dossier introuvable, ignoré'); failed = true; continue; }
    const office = soffice();
    const files = [];
    for (const p of walk(dir)) {
      const rel = path.relative(dir, p);
      if (perso === false && MINE.test(rel)) continue; // a classmate gets the course, not the student's own work
      let pdf = p;
      // A Word/PowerPoint file already exported to PDF next to it: send the PDF only.
      if (!/\.pdf$/i.test(p) && fs.existsSync(p.replace(/\.[^.]+$/, '.pdf'))) continue;
      if (!/\.pdf$/i.test(p)) {
        if (!office) { console.log(`  ignoré (LibreOffice absent pour convertir) : ${rel}`); continue; }
        const out = path.join(tmp, crypto.createHash('sha1').update(rel).digest('hex'));
        fs.mkdirSync(out, { recursive: true });
        // Own LibreOffice profile: an instance already open on the PC would otherwise swallow the conversion.
        const profile = `file:///${path.join(tmp, 'lo-profile').replace(/\\/g, '/')}`;
        spawnSync(office, [`-env:UserInstallation=${profile}`, '--headless', '--convert-to', 'pdf', '--outdir', out, p], { stdio: 'ignore' });
        pdf = path.join(out, `${path.basename(p).replace(/\.[^.]+$/, '')}.pdf`);
        if (!fs.existsSync(pdf)) { console.log(`  conversion impossible : ${rel}`); continue; }
      }
      const bytes = fs.readFileSync(pdf);
      if (bytes.length > MAX_BYTES) { console.log(`  trop lourd (> 24 Mo), ignoré : ${rel}`); continue; }
      const name = path.basename(p).replace(/\.[^.]+$/, '');
      files.push({
        id: crypto.createHash('sha1').update(`${email}|${deck}|${rel.replace(/\\/g, '/')}`).digest('hex').slice(0, 16),
        sha: crypto.createHash('sha256').update(bytes).digest('hex'),
        rel, pdf, size: bytes.length, title: name.replace(/_/g, ' ').replace(/\s+/g, ' ').trim(), kind: kindOf(name, rel), session: MINE.test(rel) ? null : sessionOf(rel, deck),
      });
    }

    // What the Hub already has for this course.
    let known = new Map();
    if (dataDir) {
      const idx = (() => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'docs', 'index.json'), 'utf8')); } catch { return {}; } })();
      known = new Map(Object.values(idx[email] || {}).filter(r => r.deck === deck).map(r => [r.id, r]));
    } else {
      const out = wrangler(['d1', 'execute', 'aivancity-hub', target, '--json', '--command', `SELECT id, sha, file FROM docs WHERE email = ${q(email)} AND deck = ${q(deck)}`], { quiet: true });
      known = new Map(JSON.parse(out)[0].results.map(r => [r.id, r]));
    }
    const changed = files.filter(f => known.get(f.id)?.sha !== f.sha);
    const gone = [...known.values()].filter(r => !files.some(f => f.id === r.id));
    console.log(`  ${files.length} documents · ${changed.length} nouveaux ou modifiés · ${gone.length} retirés`);
    if (dry) { changed.forEach(f => console.log(`  + ${f.session || '—'} ${f.title}`)); gone.forEach(r => console.log(`  - ${r.id}`)); continue; }

    const now = Date.now();
    if (dataDir) {
      const base = path.join(dataDir, 'docs');
      fs.mkdirSync(path.join(base, 'files'), { recursive: true });
      const idxFile = path.join(base, 'index.json');
      const idx = (() => { try { return JSON.parse(fs.readFileSync(idxFile, 'utf8')); } catch { return {}; } })();
      idx[email] ||= {};
      for (const f of changed) {
        const key = `doc-${f.sha.slice(0, 32)}`;
        fs.copyFileSync(f.pdf, path.join(base, 'files', `${key}.pdf`));
        idx[email][f.id] = { email, id: f.id, deck, session: f.session, title: f.title, kind: f.kind, file: key, size: f.size, sha: f.sha, source: f.rel, updated: now };
      }
      for (const r of gone) delete idx[email][r.id];
      fs.writeFileSync(idxFile, JSON.stringify(idx, null, 2));
    } else {
      // Files first (content-addressed keys), then the index in one SQL file.
      for (const f of changed) {
        const key = `doc-${f.sha.slice(0, 32)}`;
        wrangler(['kv', 'key', 'put', key, '--path', f.pdf, '--binding', 'DOCS', target], { quiet: true });
        console.log(`  ↑ ${f.session || '—'} ${f.title} (${Math.round(f.size / 1024)} Ko)`);
      }
      const sql = [
        ...changed.map(f => `INSERT INTO docs (email, id, deck, session, title, kind, file, size, sha, source, updated) VALUES (${[email, f.id, deck, f.session, f.title, f.kind, `doc-${f.sha.slice(0, 32)}`].map(q).join(', ')}, ${f.size}, ${q(f.sha)}, ${q(f.rel)}, ${now})
ON CONFLICT(email, id) DO UPDATE SET deck = excluded.deck, session = excluded.session, title = excluded.title, kind = excluded.kind, file = excluded.file, size = excluded.size, sha = excluded.sha, source = excluded.source, updated = excluded.updated;`),
        ...gone.map(r => `DELETE FROM docs WHERE email = ${q(email)} AND id = ${q(r.id)};`),
      ].join('\n');
      if (sql) {
        const file = path.join(tmp, 'docs.sql');
        fs.writeFileSync(file, sql);
        wrangler(['d1', 'execute', 'aivancity-hub', target, '--yes', '--file', file], { quiet: true });
      }
      // Files no longer referenced by anyone are removed from KV.
      for (const r of gone) {
        const still = JSON.parse(wrangler(['d1', 'execute', 'aivancity-hub', target, '--json', '--command', `SELECT COUNT(*) AS n FROM docs WHERE file = ${q(r.file)}`], { quiet: true }))[0].results[0].n;
        if (!still) wrangler(['kv', 'key', 'delete', r.file, '--binding', 'DOCS', target], { quiet: true });
      }
    }
    if (arg('dir') && !dataDir && target === '--remote') {
      config.courses = [...config.courses.filter(c => !(c.deck === deck && c.email === email)), { email, deck, dir, ...(perso === false ? { perso } : {}) }];
      writeConfig(config);
      console.log(`  enregistré : la prochaine fois, « npm run sync:docs » suffit (liste dans ${CONFIG})`);
    }
  }
} catch (err) {
  console.error(`\nÉchec : ${err.message}`);
  failed = true;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? '\nSynchro terminée avec des erreurs.' : '\nSynchro terminée.');
process.exit(failed ? 1 : 0);
