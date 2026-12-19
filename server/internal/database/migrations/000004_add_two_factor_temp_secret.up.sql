-- 000004_add_two_factor_temp_secret.up.sql
-- Add temporary 2FA secret and backup codes columns to users table.

ALTER TABLE users ADD COLUMN two_factor_temp_secret VARCHAR(255) DEFAULT '';
ALTER TABLE users ADD COLUMN two_factor_temp_backup_codes TEXT DEFAULT '';
