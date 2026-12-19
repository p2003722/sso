-- 000002_add_2fa.up.sql
-- Add TOTP 2FA fields and temp tokens to users table.

ALTER TABLE users ADD COLUMN two_factor_enabled BOOLEAN DEFAULT FALSE;
ALTER TABLE users ADD COLUMN two_factor_secret VARCHAR(255) DEFAULT '';
ALTER TABLE users ADD COLUMN two_factor_backup_codes TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN two_factor_temp_token VARCHAR(255) DEFAULT '';
ALTER TABLE users ADD COLUMN two_factor_temp_token_expires_at DATETIME;

CREATE INDEX IF NOT EXISTS idx_users_two_factor_temp_token ON users(two_factor_temp_token);
