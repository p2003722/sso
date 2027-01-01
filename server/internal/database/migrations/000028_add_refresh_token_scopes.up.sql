ALTER TABLE refresh_tokens ADD COLUMN scopes TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_sessions_type_expires ON sessions(session_type, expires_at);
