DROP INDEX IF EXISTS idx_sessions_type_expires;
ALTER TABLE refresh_tokens DROP COLUMN scopes;
