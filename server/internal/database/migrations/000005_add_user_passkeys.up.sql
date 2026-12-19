-- 000005_add_user_passkeys.up.sql
-- Create table for storing WebAuthn (Passkey) credentials.

CREATE TABLE IF NOT EXISTS user_passkeys (
    id VARCHAR(255) NOT NULL PRIMARY KEY,
    user_id VARCHAR(36) NOT NULL,
    display_name VARCHAR(100) NOT NULL DEFAULT '',
    credential_data TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_passkeys_user_id ON user_passkeys(user_id);
