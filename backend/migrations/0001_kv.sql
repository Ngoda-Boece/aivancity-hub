-- Données par utilisateur, une ligne par (espace, clé) : préférences, comptes, sessions révoquées,
-- abonnements push, données importées. La valeur est du JSON.
CREATE TABLE IF NOT EXISTS kv (
  ns      TEXT    NOT NULL,
  key     TEXT    NOT NULL,
  value   TEXT    NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (ns, key)
);
