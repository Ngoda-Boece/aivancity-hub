-- Compteurs partagés entre toutes les instances du Worker (limites de débit,
-- verrouillage après des échecs de connexion). Une ligne par clé, fenêtre fixe.
CREATE TABLE IF NOT EXISTS counters (
  key     TEXT    PRIMARY KEY,
  win     INTEGER NOT NULL,
  count   INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS counters_expires ON counters (expires);
