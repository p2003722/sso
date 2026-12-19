-- 000022_add_agent_identity.up.sql
-- AI Agent 身份接入：OAuth 2.0 Device Authorization Grant (RFC 8628) 与 Agent 委托授权表。

CREATE TABLE IF NOT EXISTS device_codes (
    id VARCHAR(36) NOT NULL PRIMARY KEY,
    device_code_hash VARCHAR(255) NOT NULL,
    user_code VARCHAR(16) NOT NULL,
    app_id VARCHAR(36) NOT NULL DEFAULT '',
    client_id VARCHAR(100) NOT NULL DEFAULT '',
    scopes TEXT NOT NULL DEFAULT '',
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    user_id VARCHAR(36) NOT NULL DEFAULT '',
    session_id VARCHAR(36) NOT NULL DEFAULT '',
    nonce VARCHAR(255) NOT NULL DEFAULT '',
    last_polled_at DATETIME,
    interval_sec INTEGER NOT NULL DEFAULT 5,
    expires_at DATETIME NOT NULL,
    consumed BOOLEAN NOT NULL DEFAULT FALSE,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_device_codes_device_hash ON device_codes(device_code_hash);
CREATE UNIQUE INDEX IF NOT EXISTS idx_device_codes_user_code ON device_codes(user_code);
CREATE INDEX IF NOT EXISTS idx_device_codes_client_id ON device_codes(client_id);

CREATE TABLE IF NOT EXISTS agent_delegations (
    id VARCHAR(36) NOT NULL PRIMARY KEY,
    client_id VARCHAR(100) NOT NULL DEFAULT '',
    app_id VARCHAR(36) NOT NULL DEFAULT '',
    user_id VARCHAR(36) NOT NULL DEFAULT '',
    target_email VARCHAR(255) NOT NULL DEFAULT '',
    target_phone VARCHAR(20) NOT NULL DEFAULT '',
    action VARCHAR(255) NOT NULL DEFAULT '',
    scopes TEXT NOT NULL DEFAULT '',
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    confirm_code VARCHAR(10) NOT NULL DEFAULT '',
    confirm_code_hash VARCHAR(255) NOT NULL DEFAULT '',
    delegation_token_hash VARCHAR(255) NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_polled_at DATETIME,
    interval_sec INTEGER NOT NULL DEFAULT 5,
    expires_at DATETIME NOT NULL,
    confirmed_at DATETIME,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_agent_delegations_user_id ON agent_delegations(user_id);
CREATE INDEX IF NOT EXISTS idx_agent_delegations_client_id ON agent_delegations(client_id);
CREATE INDEX IF NOT EXISTS idx_agent_delegations_status ON agent_delegations(status);
