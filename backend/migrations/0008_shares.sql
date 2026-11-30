-- « Partager mon carnet » : copie figée d'un carnet (cartes + fiches), lien valable 30 jours, révocable.
CREATE TABLE IF NOT EXISTS shares (
  token   TEXT    PRIMARY KEY,       -- 22 caractères aléatoires
  email   TEXT    NOT NULL,          -- auteur du partage
  name    TEXT    NOT NULL,          -- prénom affiché au destinataire
  deck    TEXT    NOT NULL,
  title   TEXT    NOT NULL,
  payload TEXT    NOT NULL,          -- { cards, fiches }
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  uses    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS shares_owner ON shares (email, expires);
