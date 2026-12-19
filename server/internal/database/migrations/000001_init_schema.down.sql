-- 000001_init_schema.down.sql
-- Rollback: drop all tables in reverse dependency order.

DROP TABLE IF EXISTS password_reset_tokens;
DROP TABLE IF EXISTS system_settings;
DROP TABLE IF EXISTS social_configs;
DROP TABLE IF EXISTS audit_logs;
DROP TABLE IF EXISTS verification_codes;
DROP TABLE IF EXISTS consents;
DROP TABLE IF EXISTS refresh_tokens;
DROP TABLE IF EXISTS authorization_codes;
DROP TABLE IF EXISTS applications;
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS user_identities;
DROP TABLE IF EXISTS users;
