CREATE TABLE IF NOT EXISTS session_ip_histories (
    id         VARCHAR(36) PRIMARY KEY,
    session_id VARCHAR(36) NOT NULL,
    ip_address VARCHAR(45) NOT NULL,
    location   VARCHAR(255) DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_session_ip_histories_session_id ON session_ip_histories(session_id);
