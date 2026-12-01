'use strict';

/**
 * Turns usage events into the admin dashboard: key figures, daily activity,
 * services from most to least used, funnels, weekly retention, time-of-day
 * heatmap, devices, pseudonymous students, the admin's own timeline, errors,
 * feedback and rule-based insights. Pure function: easy to test.
 */
const DAY = 86400000;

/** Every service of the Hub, as the dashboard names it, and how an event proves its use. */
const CATALOG = [
  { id: 'home', label: 'Accueil', area: 'Quotidien', match: r => r.name === 'view' && r.view === 'home' },
  { id: 'schedule', label: 'Planning', area: 'Quotidien', match: r => r.name === 'view' && r.view === 'schedule' },
  { id: 'calendar.add', label: 'Ajouter un cours à son agenda', area: 'Quotidien', match: r => r.name === 'calendar.add' },
  { id: 'todo.add', label: 'Tâches', area: 'Quotidien', match: r => r.name === 'todo.add' },
  { id: 'boece', label: 'Assistant Boece', area: 'Assistants', match: r => r.name === 'assistant.send' && r.p.bot === 'boece' },
  { id: 'plume', label: 'Assistant Plume', area: 'Assistants', match: r => r.name === 'assistant.send' && r.p.bot === 'email' },
  { id: 'plume.outlook', label: 'Plume › Ouvrir dans Outlook', area: 'Assistants', match: r => r.name === 'plume.outlook' },
  { id: 'study', label: 'Assistant Révisions', area: 'Assistants', match: r => r.name === 'assistant.send' && r.p.bot === 'study' },
  { id: 'courses', label: 'Onglet Cours', area: 'Études', match: r => r.name === 'view' && r.view === 'courses' },
  { id: 'doc', label: 'Lecteur de PDF', area: 'Études', match: r => r.name === 'view' && r.view === 'doc' },
  { id: 'fiche', label: 'Fiches de cours', area: 'Études', match: r => r.name === 'view' && r.view === 'fiche' },
  { id: 'revise', label: 'Réviser (session terminée)', area: 'Études', match: r => r.name === 'revise.finish' },
  { id: 'share.image', label: 'Image de partage', area: 'Études', match: r => r.name === 'share.image' },
  { id: 'deck.share', label: 'Partager mon carnet', area: 'Études', match: r => r.name === 'deck.share' },
  { id: 'deck.import', label: 'Importer un carnet partagé', area: 'Études', match: r => r.name === 'deck.import' },
  { id: 'studies', label: 'Études (notes)', area: 'Études', match: r => r.name === 'view' && r.view === 'studies' },
  { id: 'edusign.open', label: 'Edusign (signer)', area: 'Études', match: r => r.name === 'edusign.open' },
  { id: 'campus', label: 'Campus', area: 'Campus & vie', match: r => r.name === 'view' && r.view === 'campus' },
  { id: 'booking.create', label: 'Réserver une salle', area: 'Campus & vie', match: r => r.name === 'booking.create' },
  { id: 'service.open', label: 'Services en ligne (liens)', area: 'Campus & vie', match: r => r.name === 'service.open' },
  { id: 'life', label: 'Vie étudiante', area: 'Campus & vie', match: r => r.name === 'view' && r.view === 'life' },
  { id: 'career', label: 'Carrière', area: 'Carrière', match: r => r.name === 'view' && r.view === 'career' },
  { id: 'jobs.search', label: 'Recherche d’offres', area: 'Carrière', match: r => r.name === 'jobs.search' },
  { id: 'tracker.add', label: 'Suivi de candidatures', area: 'Carrière', match: r => r.name === 'tracker.add' || r.name === 'tracker.status' },
  { id: 'settings', label: 'Paramètres', area: 'Compte', match: r => r.name === 'view' && r.view === 'settings' },
  { id: 'agenda.connect', label: 'Connecter son agenda', area: 'Compte', match: r => r.name === 'agenda.connect' },
  { id: 'notif.enable', label: 'Activer les notifications', area: 'Compte', match: r => r.name === 'notif.enable' },
  { id: 'pwa.install', label: 'Installer l’app', area: 'Compte', match: r => r.name === 'pwa.install' },
  { id: 'feedback.send', label: 'Avis et messages à l’équipe', area: 'Compte', match: r => r.name === 'feedback.send' },
  { id: 'pcsync.copy', label: 'Synchro depuis le PC', area: 'Compte', match: r => r.name === 'pcsync.copy' },
];

const FUNNELS = [
  { id: 'revise', label: 'Réviser', steps: [
    ['Ouvre Réviser', r => r.name === 'view' && r.view === 'revise'],
    ['Termine une session', r => r.name === 'revise.finish'],
    ['Partage son résultat', r => r.name === 'share.image'],
  ] },
  { id: 'assistant', label: 'Assistants', steps: [
    ['Ouvre Assistants', r => r.name === 'view' && r.view === 'assistant'],
    ['Envoie un message', r => r.name === 'assistant.send'],
    ['Revient un autre jour', null], // computed: assistant.send on ≥ 2 days
  ] },
  { id: 'courses', label: 'Cours', steps: [
    ['Ouvre Cours', r => r.name === 'view' && r.view === 'courses'],
    ['Ouvre un document ou une fiche', r => r.name === 'view' && (r.view === 'doc' || r.view === 'fiche')],
    ['Pose une question à Révisions', r => r.name === 'assistant.send' && r.p.bot === 'study'],
  ] },
  { id: 'career', label: 'Carrière', steps: [
    ['Ouvre Carrière', r => r.name === 'view' && r.view === 'career'],
    ['Cherche une offre', r => r.name === 'jobs.search'],
    ['Suit une candidature', r => r.name === 'tracker.add' || r.name === 'tracker.status'],
  ] },
];

/** Screen names (a screen is not the same thing as the service measured by an action). */
const VIEW_LABEL = {
  home: 'Accueil', schedule: 'Planning', assistant: 'Assistants', courses: 'Cours', studies: 'Études', revise: 'Réviser',
  campus: 'Campus', career: 'Carrière', life: 'Vie étudiante', settings: 'Paramètres', fiche: 'Fiche de cours', doc: 'Lecteur de PDF',
  partage: 'Carnet partagé', admin: 'Tableau de bord',
};
const fr = n => String(n).replace('.', ',');
const EVENT_LABEL = {
  view: r => `Ouvre ${VIEW_LABEL[r.view] || r.view || '?'}`,
  session_start: () => 'Ouvre le Hub',
  view_time: r => `Reste ${Math.round((r.p.ms || 0) / 1000)} s sur ${VIEW_LABEL[r.p.view] || r.p.view || '?'}`,
  error: r => `Erreur sur ${VIEW_LABEL[r.view] || r.view || '?'}`,
};
const describe = r => {
  if (EVENT_LABEL[r.name]) return EVENT_LABEL[r.name](r);
  const c = CATALOG.find(x => x.match(r));
  return c ? c.label : r.name;
};

const median = list => { if (!list.length) return 0; const s = [...list].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);


function build(rawRows, { days = 30, now = Date.now(), adminUid = null, feedback = null, dayOf } = {}) {
  const rows = rawRows.map(r => ({ ...r, p: r.props ? (typeof r.props === 'string' ? JSON.parse(r.props) : r.props) : {} }));
  const start = now - days * DAY;
  const inPeriod = rows.filter(r => r.ts >= start);
  const prevRows = rows.filter(r => r.ts >= start - days * DAY && r.ts < start);
  const usersIn = list => new Set(list.map(r => r.uid));
  const users = usersIn(inPeriod);
  const today = dayOf ? dayOf(now) : new Date(now).toISOString().slice(0, 10);

  // Sessions.
  const sessions = new Map();
  for (const r of inPeriod) {
    const s = sessions.get(r.sid) || { uid: r.uid, first: r.ts, last: r.ts, n: 0, device: r.device };
    s.first = Math.min(s.first, r.ts); s.last = Math.max(s.last, r.ts); s.n++;
    sessions.set(r.sid, s);
  }
  const sessionList = [...sessions.values()];
  const durations = sessionList.map(s => (s.last - s.first) / 60000);

  // Days active per user.
  const daysByUser = new Map();
  for (const r of inPeriod) { if (!daysByUser.has(r.uid)) daysByUser.set(r.uid, new Set()); daysByUser.get(r.uid).add(r.day); }

  const activeSince = ms => usersIn(inPeriod.filter(r => r.ts >= now - ms)).size;
  const kpis = {
    activeToday: usersIn(inPeriod.filter(r => r.day === today)).size,
    active7: activeSince(7 * DAY),
    activePeriod: users.size,
    activePrev: usersIn(prevRows).size,
    sessions: sessionList.length,
    sessionsPerUser: users.size ? Math.round((sessionList.length / users.size) * 10) / 10 : 0,
    medianSessionMin: Math.round(median(durations) * 10) / 10,
    returning: pct([...daysByUser.values()].filter(s => s.size >= 2).length, users.size),
    appShare: pct(sessionList.filter(s => /\|app$/.test(s.device || '')).length, sessionList.length),
    mobileShare: pct(sessionList.filter(s => /^mobile/.test(s.device || '')).length, sessionList.length),
    events: inPeriod.length,
  };

  // Daily active students and sessions.
  // Days in Paris time, like the rows.
  const toDay = dayOf || (ts => new Date(ts).toISOString().slice(0, 10));
  const daily = Array.from({ length: days }, (_, i) => toDay(now - (days - 1 - i) * DAY)).map(d => {
    const r = inPeriod.filter(x => x.day === d);
    return { day: d, users: usersIn(r).size, sessions: new Set(r.map(x => x.sid)).size };
  });

  // Services, most to least used.
  const half = start + (days * DAY) / 2;
  const features = CATALOG.map(c => {
    const hits = inPeriod.filter(c.match);
    const u = usersIn(hits);
    const first = hits.filter(r => r.ts < half).length;
    const second = hits.length - first;
    return {
      id: c.id, label: c.label, area: c.area, users: u.size, events: hits.length,
      reach: pct(u.size, users.size), trend: first + second ? Math.round(((second - first) / Math.max(first, 1)) * 100) : 0,
      last: hits.length ? Math.max(...hits.map(r => r.ts)) : null,
    };
  }).sort((a, b) => b.users - a.users || b.events - a.events);

  // Time spent per screen (median seconds).
  const viewTimes = {};
  for (const r of inPeriod.filter(x => x.name === 'view_time' && x.p.view && x.p.ms > 0 && x.p.ms < 3600000)) (viewTimes[r.p.view] ||= []).push(r.p.ms / 1000);
  const screens = Object.entries(viewTimes).map(([view, list]) => ({ view, label: VIEW_LABEL[view] || view, medianSec: Math.round(median(list)), visits: list.length }))
    .sort((a, b) => b.visits - a.visits);

  // Funnels (students who reached each step, cumulative).
  const funnels = FUNNELS.map(f => {
    let pool = [...users];
    const steps = f.steps.map(([label, test], i) => {
      if (test) {
        const did = usersIn(inPeriod.filter(test));
        pool = pool.filter(u => did.has(u));
      } else {
        const days2 = new Map();
        for (const r of inPeriod.filter(x => x.name === 'assistant.send')) { if (!days2.has(r.uid)) days2.set(r.uid, new Set()); days2.get(r.uid).add(r.day); }
        pool = pool.filter(u => (days2.get(u)?.size || 0) >= 2);
      }
      return { label, users: pool.length, index: i };
    });
    return { id: f.id, label: f.label, steps: steps.map((s, i) => ({ ...s, rate: i ? pct(s.users, steps[i - 1].users) : 100 })) };
  });

  // Weekly retention (cohort = first week seen in all data).
  const firstSeen = new Map();
  for (const r of rows) if (!firstSeen.has(r.uid) || r.ts < firstSeen.get(r.uid)) firstSeen.set(r.uid, r.ts);
  const weekOf = ts => Math.floor((ts - 4 * DAY) / (7 * DAY)); // weeks start on Monday
  const activeWeeks = new Map();
  for (const r of rows) { if (!activeWeeks.has(r.uid)) activeWeeks.set(r.uid, new Set()); activeWeeks.get(r.uid).add(weekOf(r.ts)); }
  const nowWeek = weekOf(now);
  const cohorts = [];
  for (let w = nowWeek - 7; w <= nowWeek; w++) {
    const members = [...firstSeen].filter(([, ts]) => weekOf(ts) === w).map(([u]) => u);
    if (!members.length) continue;
    const label = new Date((w * 7 + 4) * DAY).toISOString().slice(0, 10);
    const cells = [1, 2, 3, 4].map(k => (w + k > nowWeek ? null : pct(members.filter(u => activeWeeks.get(u).has(w + k)).length, members.length)));
    cohorts.push({ week: label, size: members.length, cells });
  }

  // Heatmap: events by weekday × hour (Paris).
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const r of inPeriod) if (r.name !== 'view_time') heat[r.wday][r.hour]++;

  // Devices (sessions).
  const devices = ['mobile|app', 'mobile|web', 'desktop|web', 'desktop|app'].map(d => ({ id: d, sessions: sessionList.filter(s => s.device === d).length }));
  const browsers = {};
  for (const r of inPeriod.filter(x => x.name === 'session_start')) { const b = r.p.browser || 'autre'; browsers[b] = (browsers[b] || 0) + 1; }
  const langs = {};
  for (const r of inPeriod.filter(x => x.name === 'session_start')) { const l = r.p.lang || '?'; langs[l] = (langs[l] || 0) + 1; }

  // Pseudonymous students (« Toi » for the admin).
  const order = [...firstSeen].sort((a, b) => a[1] - b[1]).map(([u]) => u);
  const pseudo = u => (u === adminUid ? 'Toi' : `Étudiant ${order.filter(x => x !== adminUid).indexOf(u) + 1}`);
  const students = [...users].map(u => {
    const mine = inPeriod.filter(r => r.uid === u);
    const counts = {};
    for (const c of CATALOG) { const n = mine.filter(c.match).length; if (n) counts[c.label] = n; }
    return {
      who: pseudo(u), me: u === adminUid, daysActive: daysByUser.get(u)?.size || 0,
      sessions: new Set(mine.map(r => r.sid)).size, last: Math.max(...mine.map(r => r.ts)), first: firstSeen.get(u),
      top: Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([label]) => label),
    };
  }).sort((a, b) => b.daysActive - a.daysActive || b.last - a.last);

  // The admin's own timeline.
  const me = adminUid ? inPeriod.filter(r => r.uid === adminUid && r.name !== 'view_time').slice(-80).reverse()
    .map(r => ({ ts: r.ts, what: describe(r), device: r.device })) : [];

  // Errors.
  const errors = {};
  for (const r of inPeriod.filter(x => x.name === 'error')) { const v = r.view || '?'; errors[v] = (errors[v] || 0) + 1; }

  // Insights (rules, never invented).
  const insights = [];
  const used = features.filter(f => f.users);
  const unused = features.filter(f => !f.users);
  if (users.size < 5) insights.push({ level: 'info', text: `Seulement ${users.size} étudiant${users.size > 1 ? 's' : ''} actif${users.size > 1 ? 's' : ''} sur la période : les pourcentages bougent beaucoup, lis les tendances avec prudence.` });
  if (used.length) insights.push({ level: 'good', text: `Le plus utilisé : ${used.slice(0, 3).map(f => `${f.label} (${f.users})`).join(', ')}.` });
  if (unused.length) insights.push({ level: 'warn', text: `Jamais utilisés sur la période : ${unused.slice(0, 6).map(f => f.label).join(', ')}${unused.length > 6 ? `, et ${unused.length - 6} autres` : ''}. À rendre plus visibles, à expliquer, ou à retirer.` });
  for (const f of funnels) {
    const worst = f.steps.slice(1).filter(s => f.steps[s.index - 1].users >= 3).sort((a, b) => a.rate - b.rate)[0];
    if (worst && worst.rate < 50) insights.push({ level: 'warn', text: `${f.label} : seulement ${fr(worst.rate)} % passent de « ${f.steps[worst.index - 1].label} » à « ${worst.label} ».` });
  }
  if (kpis.sessions >= 5 && kpis.appShare < 30) insights.push({ level: 'info', text: `${fr(kpis.appShare)} % des sessions viennent de l’app installée : mettre davantage en avant l’installation.` });
  if (kpis.activePrev && kpis.activePeriod < kpis.activePrev) insights.push({ level: 'warn', text: `Étudiants actifs en baisse : ${kpis.activePeriod} contre ${kpis.activePrev} sur la période précédente.` });
  const errTotal = Object.values(errors).reduce((a, b) => a + b, 0);
  if (errTotal) insights.push({ level: 'warn', text: `${errTotal} erreur${errTotal > 1 ? 's' : ''} du navigateur, surtout sur ${VIEW_LABEL[Object.entries(errors).sort((a, b) => b[1] - a[1])[0][0]] || Object.entries(errors).sort((a, b) => b[1] - a[1])[0][0]}.` });
  if (feedback?.count) insights.push({ level: feedback.avg >= 4.5 ? 'good' : 'info', text: `Satisfaction : ${String(feedback.avg).replace('.', ',')}/5 sur ${feedback.count} avis (objectif 4,5).` });

  return { period: { days, from: start, to: now }, kpis, daily, features, screens, funnels, cohorts, heat, devices, browsers, langs, students, me, errors, feedback, insights };
}

module.exports = { build, CATALOG };
