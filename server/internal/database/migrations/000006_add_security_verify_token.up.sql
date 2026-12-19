ALTER TABLE users ADD COLUMN security_verify_token VARCHAR(255);
ALTER TABLE users ADD COLUMN security_verify_token_expires_at TIMESTAMP;
