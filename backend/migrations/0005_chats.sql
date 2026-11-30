-- Conversations avec les assistants : une ligne par conversation, par étudiant.
CREATE TABLE IF NOT EXISTS chats (
  email    TEXT    NOT NULL,
  id       TEXT    NOT NULL,
  bot      TEXT    NOT NULL,
  title    TEXT    NOT NULL DEFAULT '',
  course   TEXT,                       -- carnet choisi (Révisions)
  messages TEXT    NOT NULL DEFAULT '[]',
  updated  INTEGER NOT NULL,
  PRIMARY KEY (email, id)
);
CREATE INDEX IF NOT EXISTS chats_list ON chats (email, bot, updated);
