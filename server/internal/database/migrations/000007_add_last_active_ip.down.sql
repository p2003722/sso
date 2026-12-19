-- SQLite doesn't easily support dropping columns in older versions, but GORM and SQLite 3.35.0+ can use it
ALTER TABLE sessions DROP COLUMN last_active_ip;
