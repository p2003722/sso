-- 000002_add_2fa.down.sql
-- Rollback TOTP 2FA fields and temp tokens from users table.

DROP INDEX IF EXISTS idx_users_two_factor_temp_token;
ALTER TABLE users DROP COLUMN two_factor_enabled;
ALTER TABLE users DROP COLUMN two_factor_secret;
ALTER TABLE users DROP COLUMN two_factor_backup_codes;
ALTER TABLE users DROP COLUMN two_factor_temp_token;
ALTER TABLE users DROP COLUMN two_factor_temp_token_expires_at;
