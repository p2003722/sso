-- 000019_username_case_insensitive.down.sql
-- Revert to original binary unique index on username.

DROP INDEX IF EXISTS idx_users_username_lower;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username);
