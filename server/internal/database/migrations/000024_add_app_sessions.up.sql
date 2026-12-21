-- 000024_add_app_sessions.up.sql
-- 双轨会话模型（portal 门户会话 vs app 应用独立会话）及应用级并发策略配置

ALTER TABLE sessions ADD COLUMN session_type VARCHAR(16) NOT NULL DEFAULT 'portal';
ALTER TABLE sessions ADD COLUMN client_id VARCHAR(100) NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN client_platform VARCHAR(32) NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_sessions_user_type_client ON sessions(user_id, session_type, client_id);

ALTER TABLE applications ADD COLUMN session_mode VARCHAR(16) NOT NULL DEFAULT 'portal';
ALTER TABLE applications ADD COLUMN max_app_sessions_per_user INTEGER NOT NULL DEFAULT 5;
ALTER TABLE applications ADD COLUMN app_session_ttl_hours INTEGER NOT NULL DEFAULT 0;

ALTER TABLE refresh_tokens ADD COLUMN session_id VARCHAR(36) NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_session_id ON refresh_tokens(session_id);
