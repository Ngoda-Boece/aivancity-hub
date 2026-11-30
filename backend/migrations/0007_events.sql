-- Événements du campus (annonces BDE / école), importés par l'administrateur (npm run import:events).
-- Communs à tous les étudiants ; aucune donnée personnelle.
CREATE TABLE IF NOT EXISTS events (
  id          TEXT    PRIMARY KEY,
  title       TEXT    NOT NULL,
  start       TEXT    NOT NULL,   -- ISO 8601
  end         TEXT,
  location    TEXT,
  description TEXT,
  all_day     INTEGER NOT NULL DEFAULT 0,  -- 1 : horaires non précisés (affiché « toute la journée »)
  tag         TEXT,               -- bde | ecole | career | tech | talk | sport | autre
  organizer   TEXT,
  url         TEXT,
  source      TEXT,               -- d'où vient l'info (ex. « Annonce e-mail du BDE, 24/11 »)
  updated     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_start ON events (start);
