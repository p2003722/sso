-- 000019_username_case_insensitive.up.sql
-- Drop old binary unique index and create lower-cased expression unique index for username.

DROP INDEX IF EXISTS idx_users_username;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username));
