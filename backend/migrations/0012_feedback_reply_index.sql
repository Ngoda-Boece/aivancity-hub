-- La tâche planifiée (toutes les 5 min) cherche les réponses de l'équipe pas encore notifiées :
-- index partiel pour ne lire que celles-ci au lieu de parcourir toute la table feedback.
CREATE INDEX IF NOT EXISTS feedback_reply_pending ON feedback (id) WHERE reply IS NOT NULL AND reply_notified = 0;
