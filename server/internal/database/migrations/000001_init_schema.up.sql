-- 000001_init_schema.up.sql
-- Initial schema: creates all tables for the SSO system.

-- Users table
CREATE TABLE IF NOT EXISTS users (
    id              VARCHAR(36) PRIMARY KEY,
    email           VARCHAR(255) DEFAULT '',
    phone           VARCHAR(20)  DEFAULT '',
    username        VARCHAR(50)  NOT NULL,
    password_hash   VARCHAR(255) DEFAULT '',
    display_name    VARCHAR(100) DEFAULT '',
    avatar_url      VARCHAR(500) DEFAULT '',
    role            VARCHAR(20)  DEFAULT 'user',
    is_active       BOOLEAN DEFAULT TRUE,
    email_verified  BOOLEAN DEFAULT FALSE,
    phone_verified  BOOLEAN DEFAULT FALSE,
    failed_login_attempts INTEGER DEFAULT 0,
    locked_until           DATETIME,
    email_bound_at         DATETIME,
    phone_bound_at         DATETIME,
    username_updated_at    DATETIME,
    deletion_scheduled_at  DATETIME,
    two_factor_mode        VARCHAR(20) NOT NULL DEFAULT 'strict',
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email) WHERE email IS NOT NULL AND email != '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users(phone) WHERE phone IS NOT NULL AND phone != '';

-- User identities (social login links)
CREATE TABLE IF NOT EXISTS user_identities (
    id               VARCHAR(36) PRIMARY KEY,
    user_id          VARCHAR(36) NOT NULL,
    provider         VARCHAR(50)  NOT NULL,
    provider_user_id VARCHAR(255) NOT NULL,
    provider_email   VARCHAR(255) DEFAULT '',
    provider_name    VARCHAR(100) DEFAULT '',
    provider_avatar  VARCHAR(500) DEFAULT '',
    provider_data    TEXT DEFAULT '',
    created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_user_identities_user_id ON user_identities(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_provider_provider_user_id ON user_identities(provider, provider_user_id);

-- Sessions
CREATE TABLE IF NOT EXISTS sessions (
    id             VARCHAR(36) PRIMARY KEY,
    user_id        VARCHAR(36) NOT NULL,
    token_hash     VARCHAR(255) NOT NULL,
    ip_address     VARCHAR(45) DEFAULT '',
    user_agent     TEXT DEFAULT '',
    expires_at     DATETIME NOT NULL,
    last_active_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);

-- OAuth Applications
CREATE TABLE IF NOT EXISTS applications (
    id                 VARCHAR(36) PRIMARY KEY,
    name               VARCHAR(100) NOT NULL,
    client_id          VARCHAR(100) NOT NULL,
    client_secret_hash VARCHAR(255) DEFAULT '',
    redirect_uris      TEXT DEFAULT '[]',
    allowed_scopes     TEXT DEFAULT '[]',
    is_confidential    BOOLEAN DEFAULT TRUE,
    created_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_applications_client_id ON applications(client_id);

-- OAuth Authorization Codes
CREATE TABLE IF NOT EXISTS authorization_codes (
    id                    VARCHAR(36) PRIMARY KEY,
    code_hash             VARCHAR(255) NOT NULL,
    user_id               VARCHAR(36) NOT NULL,
    app_id                VARCHAR(36) NOT NULL,
    redirect_uri          VARCHAR(500) DEFAULT '',
    scopes                TEXT DEFAULT '',
    code_challenge        VARCHAR(255) DEFAULT '',
    code_challenge_method VARCHAR(10) DEFAULT '',
    expires_at            DATETIME NOT NULL,
    used                  BOOLEAN DEFAULT FALSE,
    created_at            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_authorization_codes_code_hash ON authorization_codes(code_hash);

-- OAuth Refresh Tokens
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id         VARCHAR(36) PRIMARY KEY,
    token_hash VARCHAR(255) NOT NULL,
    user_id    VARCHAR(36) NOT NULL,
    app_id     VARCHAR(36) DEFAULT '',
    family_id  VARCHAR(36) DEFAULT '',
    expires_at DATETIME NOT NULL,
    is_revoked BOOLEAN DEFAULT FALSE,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_refresh_tokens_token_hash ON refresh_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family_id ON refresh_tokens(family_id);

-- OAuth Consents
CREATE TABLE IF NOT EXISTS consents (
    id              VARCHAR(36) PRIMARY KEY,
    user_id         VARCHAR(36) NOT NULL,
    app_id          VARCHAR(36) NOT NULL,
    granted_scopes  TEXT DEFAULT '',
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_consent_user_app ON consents(user_id, app_id);

-- Verification Codes (email / SMS)
CREATE TABLE IF NOT EXISTS verification_codes (
    id         VARCHAR(36) PRIMARY KEY,
    target     VARCHAR(255) NOT NULL,
    code       VARCHAR(10) NOT NULL,
    type       VARCHAR(20) NOT NULL,
    used       BOOLEAN DEFAULT FALSE,
    expires_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_verification_target_type_used ON verification_codes(target, type, used);

-- Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
    id         VARCHAR(36) PRIMARY KEY,
    user_id    VARCHAR(36) NOT NULL,
    action     VARCHAR(50) NOT NULL,
    ip_address VARCHAR(45) DEFAULT '',
    location   VARCHAR(255) DEFAULT '',
    user_agent TEXT DEFAULT '',
    metadata   TEXT DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_user_id ON audit_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at);

-- Social OAuth Configs (per-provider)
CREATE TABLE IF NOT EXISTS social_configs (
    provider         VARCHAR(50) PRIMARY KEY,
    client_id        VARCHAR(255) DEFAULT '',
    client_secret    VARCHAR(255) DEFAULT '',
    redirect_url     VARCHAR(500) DEFAULT '',
    team_id          VARCHAR(100) DEFAULT '',
    key_id           VARCHAR(100) DEFAULT '',
    private_key_pem  TEXT DEFAULT '',
    private_key_path VARCHAR(500) DEFAULT '',
    is_active        BOOLEAN DEFAULT FALSE,
    updated_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- System Settings (key-value)
CREATE TABLE IF NOT EXISTS system_settings (
    key        VARCHAR(100) PRIMARY KEY,
    value      TEXT DEFAULT '',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Password Reset Tokens
CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id         VARCHAR(36) PRIMARY KEY,
    user_id    VARCHAR(36) NOT NULL,
    token_hash VARCHAR(255) NOT NULL,
    expires_at DATETIME NOT NULL,
    used       BOOLEAN DEFAULT FALSE,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id ON password_reset_tokens(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_password_reset_tokens_token_hash ON password_reset_tokens(token_hash);
