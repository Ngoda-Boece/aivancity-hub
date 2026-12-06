-- « Mot de passe oublié » : liens de réinitialisation envoyés par e-mail.
-- Seule l'empreinte SHA-256 du jeton est gardée (le jeton n'existe que dans l'e-mail).
-- Un lien : usage unique, 30 minutes, lié à la version du mot de passe (invalide dès qu'il change).
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT    PRIMARY KEY,
  email      TEXT    NOT NULL,
  version    INTEGER NOT NULL,
  expires    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS password_resets_email ON password_resets (email);
CREATE INDEX IF NOT EXISTS password_resets_expires ON password_resets (expires);
