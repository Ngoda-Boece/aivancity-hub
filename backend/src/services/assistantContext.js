'use strict';

/**
 * Short text summary of the student's day for Boece: courses (today and
 * tomorrow), open tasks, upcoming deadlines and events. Built from what the Hub
 * already knows; never more than ~2 500 characters; demo data is labelled.
 */
const { getSchedule } = require('./schedule');
const { store } = require('./store');
const { academicsFor } = require('./academics');
const { upcomingEvents } = require('./events');

const TZ = 'Europe/Paris';
const DAY = 86400000;
const fmtDay = d => new Date(d).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ });
const fmtTime = d => new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: TZ });

const withTimeout = (p, ms) => Promise.race([p, new Promise(resolve => setTimeout(() => resolve(null), ms))]);

async function studentContext(req, now = Date.now()) {
  const lines = [];
  // Courses: today and tomorrow.
  try {
    const start = new Date(now - (now % DAY) - 2 * 3600 * 1000);
    const sched = await withTimeout(getSchedule(req, start, new Date(start.getTime() + 2.5 * DAY)), 4000);
    if (sched) {
      const demo = sched.source === 'demo' || sched.demo;
      const events = (sched.events || []).filter(e => new Date(e.end).getTime() > now).slice(0, 8);
      lines.push(`Courses (${demo ? 'DEMO data, not the real timetable' : `source: ${sched.source}`}):`);
      if (!events.length) lines.push('- none left today or tomorrow');
      for (const e of events) lines.push(`- ${fmtDay(e.start)} ${fmtTime(e.start)}-${fmtTime(e.end)} · ${e.title}${e.room || e.location ? ` · room ${e.room || e.location}` : ''}`);
    }
  } catch { lines.push('Courses: unavailable right now.'); }

  const todos = (store.get(req.user.email)?.todos || []).filter(t => !t.done).slice(0, 8);
  lines.push('Open tasks (the student\'s own list):');
  if (!todos.length) lines.push('- none');
  for (const t of todos) lines.push(`- ${t.title}${t.due ? ` (due ${t.due})` : ''}`);

  const deadlines = (academicsFor(req.user.email)?.deadlines || []).filter(d => new Date(d.due || d.date).getTime() > now).slice(0, 5);
  if (deadlines.length) {
    lines.push('Deadlines:');
    for (const d of deadlines) lines.push(`- ${d.title || d.course} · ${fmtDay(d.due || d.date)}`);
  }

  const { events: all, demo } = await upcomingEvents(now);
  const events = all.slice(0, 5);
  if (events.length) {
    lines.push(demo ? 'Campus events (DEMO examples, not confirmed):' : 'Campus events (announced by the school or the BDE):');
    for (const e of events) lines.push(`- ${fmtDay(e.start)} ${fmtTime(e.start)} · ${typeof e.title === 'object' ? e.title.fr : e.title}${e.location ? ` · ${e.location}` : ''}`);
  }
  return lines.join('\n').slice(0, 2500);
}

module.exports = { studentContext };
