-- 000024_add_app_sessions.down.sql
DROP INDEX IF EXISTS idx_refresh_tokens_session_id;
DROP INDEX IF EXISTS idx_sessions_user_type_client;
