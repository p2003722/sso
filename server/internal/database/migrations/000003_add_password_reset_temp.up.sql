-- 000003_add_password_reset_temp.up.sql
-- Add password reset temp token columns to users table.

ALTER TABLE users ADD COLUMN password_reset_temp_token VARCHAR(255) DEFAULT '';
ALTER TABLE users ADD COLUMN password_reset_temp_token_expires_at DATETIME;

CREATE INDEX IF NOT EXISTS idx_users_password_reset_temp_token ON users(password_reset_temp_token);
