-- Mesure d'usage du Hub (amélioration du produit). Pseudonyme : uid = empreinte HMAC de l'adresse,
-- jamais l'adresse ni aucun contenu (messages, notes, tâches). Conservation : 180 jours.
CREATE TABLE IF NOT EXISTS usage_events (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  ts     INTEGER NOT NULL,
  day    TEXT    NOT NULL,   -- AAAA-MM-JJ (Paris)
  hour   INTEGER NOT NULL,   -- 0-23 (Paris)
  wday   INTEGER NOT NULL,   -- 0 = dimanche (Paris)
  uid    TEXT    NOT NULL,
  sid    TEXT    NOT NULL,   -- session (30 min d'inactivité)
  name   TEXT    NOT NULL,   -- view, session_start, revise.finish…
  view   TEXT,
  props  TEXT,               -- petit JSON sans texte libre
  device TEXT                -- mobile|desktop · app|web
);
CREATE INDEX IF NOT EXISTS usage_ts ON usage_events (ts);
CREATE INDEX IF NOT EXISTS usage_uid ON usage_events (uid, ts);
