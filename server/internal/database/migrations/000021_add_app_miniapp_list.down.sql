-- 000021_add_app_miniapp_list.down.sql
-- 回滚仅删子表：旧单组字段列仍在 applications 上，旧版二进制可直接读回。

DROP TABLE IF EXISTS application_miniapps;
