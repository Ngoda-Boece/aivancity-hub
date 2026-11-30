'use strict';

const path = require('path');
const config = require('../config');
const { JsonStore } = require('./store');

/**
 * Real academic data imported by the administrator for one student
 * (`npm run import -- <file.json>`), keyed by school e-mail:
 *   { importedAt, sources: [..], courses: [], grades: [], attendance, deadlines: [], documents: [], icsSnapshot }
 * It replaces the demo data for that student only. Never sent to other users.
 */
const academics = new JsonStore(path.join(config.dataDir, 'academics.json'), 'academics');

function academicsFor(email) {
  return academics.get(String(email || '').toLowerCase());
}

module.exports = { academics, academicsFor };
