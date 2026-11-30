-- Documents de cours (PDF) d'un étudiant : l'index ici, le fichier dans KV (binding DOCS, clé « file »).
CREATE TABLE IF NOT EXISTS docs (
  email   TEXT    NOT NULL,
  id      TEXT    NOT NULL,          -- empreinte courte du chemin relatif
  deck    TEXT    NOT NULL,          -- carnet (mlops, data-governance…)
  session TEXT,                      -- M04, D01… si le dossier l'indique
  title   TEXT    NOT NULL,
  kind    TEXT    NOT NULL DEFAULT 'document', -- support | tp | document
  file    TEXT    NOT NULL,          -- clé KV
  size    INTEGER NOT NULL,
  sha     TEXT    NOT NULL,          -- empreinte du contenu (synchro : ne renvoie que ce qui a changé)
  source  TEXT,                      -- nom du fichier d'origine
  updated INTEGER NOT NULL,
  PRIMARY KEY (email, id)
);
CREATE INDEX IF NOT EXISTS docs_deck ON docs (email, deck);
