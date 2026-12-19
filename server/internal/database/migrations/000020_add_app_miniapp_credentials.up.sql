-- 000020_add_app_miniapp_credentials.up.sql
-- Add wechat miniapp credentials to applications table for native phone binding.

ALTER TABLE applications ADD COLUMN wechat_miniapp_app_id VARCHAR(100) DEFAULT '';
ALTER TABLE applications ADD COLUMN wechat_miniapp_app_secret VARCHAR(255) DEFAULT '';
