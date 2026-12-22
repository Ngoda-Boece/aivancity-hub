'use strict';

const { HttpError } = require('./http');

/** Collects field errors and throws a single 400 with all of them. */
class Validator {
  constructor() { this.errors = {}; }

  check(condition, field, message) {
    if (!condition && !this.errors[field]) this.errors[field] = message;
    return this;
  }

  done() {
    if (Object.keys(this.errors).length) {
      throw new HttpError(400, 'validation', 'Certains champs sont invalides.', this.errors);
    }
  }
}

/** A real calendar day (Date.parse alone turns 2027-02-31 into 3 March). */
const isDate = v => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const isTime = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const toMinutes = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const isEmail = v => typeof v === 'string' && v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

/** School naming scheme: prenom.nom@domaine (hyphenated names and a trailing number allowed). */
const NAME_PART = '[a-z]+(?:-[a-z]+)*';
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isSchoolEmail = (v, domains) => isEmail(v) &&
  new RegExp(`^${NAME_PART}\\.${NAME_PART}\\d*@(?:${domains.map(escapeRe).join('|')})$`).test(v);

module.exports = { Validator, isDate, isTime, toMinutes, isEmail, isSchoolEmail };
