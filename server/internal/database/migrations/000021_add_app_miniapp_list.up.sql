-- 000021_add_app_miniapp_list.up.sql
-- 单应用多微信小程序凭据子表：请求以微信客户端 Referer 中的 appid 匹配条目。
-- 旧单组字段（000020）的数据由启动时 Go 迁移 MigrateLegacyMiniAppCredentials 幂等搬入。

CREATE TABLE IF NOT EXISTS application_miniapps (
    id VARCHAR(36) NOT NULL PRIMARY KEY,
    app_id VARCHAR(36) NOT NULL,
    wx_app_id VARCHAR(100) NOT NULL,
    wx_secret VARCHAR(255) NOT NULL DEFAULT '',
    remark VARCHAR(100) NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(app_id) REFERENCES applications(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_application_miniapps_wx_app_id ON application_miniapps(wx_app_id);
CREATE INDEX IF NOT EXISTS idx_application_miniapps_app_id ON application_miniapps(app_id);
