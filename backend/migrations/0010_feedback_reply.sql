-- Réponse de l'équipe à un message « Écrire à l'équipe ».
-- reply_notified = 1 une fois l'étudiant prévenu par notification (tâche planifiée),
-- reply_seen = 1 une fois la réponse ouverte dans l'app.
ALTER TABLE feedback ADD COLUMN reply TEXT;
ALTER TABLE feedback ADD COLUMN replied INTEGER;
ALTER TABLE feedback ADD COLUMN reply_notified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feedback ADD COLUMN reply_seen INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS feedback_email ON feedback (email);
