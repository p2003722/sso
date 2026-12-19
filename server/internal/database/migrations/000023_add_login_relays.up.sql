-- 000023_add_login_relays.up.sql
-- 跨端链接授权登录（Login Relay）：支持复制授权链接到微信 JSAPI 或其他应用/已登录浏览器确认登录，含服务端强制 3 秒冷静期。

CREATE TABLE IF NOT EXISTS login_relays (
    id VARCHAR(36) NOT NULL PRIMARY KEY,
    poll_token_hash VARCHAR(255) NOT NULL,
    confirm_token_hash VARCHAR(255) NOT NULL DEFAULT '',
    provider VARCHAR(50) NOT NULL DEFAULT 'any',
    auth_provider VARCHAR(50) NOT NULL DEFAULT '',
    status VARCHAR(24) NOT NULL DEFAULT 'pending',
    user_id VARCHAR(36) NOT NULL DEFAULT '',
    requester_ip VARCHAR(45) NOT NULL DEFAULT '',
    requester_ua TEXT NOT NULL DEFAULT '',
    requester_location VARCHAR(255) NOT NULL DEFAULT '',
    confirm_ready_at DATETIME,
    approved_at DATETIME,
    expires_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_login_relays_poll_token_hash ON login_relays(poll_token_hash);
CREATE INDEX IF NOT EXISTS idx_login_relays_status ON login_relays(status);
CREATE INDEX IF NOT EXISTS idx_login_relays_expires_at ON login_relays(expires_at);
