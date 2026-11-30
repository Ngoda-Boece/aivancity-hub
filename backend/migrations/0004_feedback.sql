-- Avis (note de 1 à 5 + commentaire) et messages « Écrire à l'équipe ».
-- notified = 1 une fois l'administrateur prévenu par la tâche planifiée.
CREATE TABLE IF NOT EXISTS feedback (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  kind     TEXT    NOT NULL,          -- rating | idea | bug | other
  email    TEXT    NOT NULL,
  rating   INTEGER,                   -- 1..5 pour kind = rating
  message  TEXT    NOT NULL DEFAULT '',
  meta     TEXT    NOT NULL DEFAULT '{}', -- version, appareil, page
  created  INTEGER NOT NULL,
  notified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS feedback_created ON feedback (created);
CREATE INDEX IF NOT EXISTS feedback_notified ON feedback (notified);
