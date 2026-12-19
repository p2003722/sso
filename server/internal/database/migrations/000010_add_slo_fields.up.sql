ALTER TABLE applications ADD COLUMN backchannel_logout_uri VARCHAR(500) DEFAULT '';
ALTER TABLE authorization_codes ADD COLUMN session_id VARCHAR(36) DEFAULT '';
ALTER TABLE authorization_codes ADD COLUMN nonce VARCHAR(255) DEFAULT '';

CREATE TABLE IF NOT EXISTS session_clients (
    id         VARCHAR(36) PRIMARY KEY,
    session_id VARCHAR(36) NOT NULL,
    client_id  VARCHAR(100) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_session_clients_session_client ON session_clients(session_id, client_id);
