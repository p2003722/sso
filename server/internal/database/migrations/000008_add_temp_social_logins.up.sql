CREATE TABLE IF NOT EXISTS temp_social_logins (
    id               VARCHAR(36) PRIMARY KEY,
    provider         VARCHAR(50) NOT NULL,
    provider_user_id VARCHAR(255) NOT NULL,
    provider_email   VARCHAR(255) DEFAULT '',
    provider_name    VARCHAR(100) DEFAULT '',
    provider_avatar  VARCHAR(500) DEFAULT '',
    provider_data    TEXT DEFAULT '',
    expires_at       TIMESTAMP NOT NULL,
    created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
