-- Sauvegarde quotidienne de la table kv (faite par le cron du Worker, 7 jours gardés).
-- Complète le « Time Travel » de D1 (restauration à la minute près sur les 7 derniers jours)
-- et l'export hors ligne (npm run backup).
CREATE TABLE IF NOT EXISTS kv_backup (
  day     TEXT    NOT NULL,
  ns      TEXT    NOT NULL,
  key     TEXT    NOT NULL,
  value   TEXT    NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (day, ns, key)
);
