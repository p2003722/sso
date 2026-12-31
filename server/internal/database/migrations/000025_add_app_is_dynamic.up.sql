-- 000025_add_app_is_dynamic.up.sql
-- 为动态注册客户端（RFC 7591）增加标记列，防止其回调域自动污染全局中继或登出白名单

ALTER TABLE applications ADD COLUMN is_dynamic INTEGER NOT NULL DEFAULT 0;
