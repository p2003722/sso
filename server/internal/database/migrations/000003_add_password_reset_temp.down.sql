-- 000003_add_password_reset_temp.down.sql
-- Rollback password reset temp columns from users table.

DROP INDEX IF EXISTS idx_users_password_reset_temp_token;
