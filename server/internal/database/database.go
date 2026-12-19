package database

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// New opens a SQLite database at the given path and returns a *gorm.DB.
// Parent directories are created automatically.
func New(dbPath string) (*gorm.DB, error) {
	dir := filepath.Dir(dbPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create database directory: %w", err)
	}

	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Warn),
	})
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}

	// Enable WAL mode for better concurrency
	if err := db.Exec("PRAGMA journal_mode=WAL").Error; err != nil {
		return nil, fmt.Errorf("set WAL mode: %w", err)
	}

	// Enable foreign keys
	if err := db.Exec("PRAGMA foreign_keys=ON").Error; err != nil {
		return nil, fmt.Errorf("enable foreign keys: %w", err)
	}

	return db, nil
}

// GetSQLDB extracts the underlying *sql.DB from a GORM instance.
// This is needed for golang-migrate which works with database/sql.
func GetSQLDB(gormDB *gorm.DB) (*sql.DB, error) {
	sqlDB, err := gormDB.DB()
	if err != nil {
		return nil, fmt.Errorf("get underlying sql.DB: %w", err)
	}
	return sqlDB, nil
}

// GetSetting returns the value of a system setting, or the fallback if not found.
func GetSetting(db *gorm.DB, key, fallback string) string {
	var setting SystemSetting
	err := db.First(&setting, "key = ?", key).Error
	if err == nil && setting.Value != "" {
		return setting.Value
	}
	return fallback
}

// GetSettingInt returns the value of a system setting parsed as an integer, or the fallback if not found/invalid.
func GetSettingInt(db *gorm.DB, key string, fallback int) int {
	var setting SystemSetting
	err := db.First(&setting, "key = ?", key).Error
	if err == nil && setting.Value != "" {
		var n int
		if _, err := fmt.Sscanf(setting.Value, "%d", &n); err == nil {
			return n
		}
	}
	return fallback
}
