package database

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func isMemorySQLite(dbPath string) bool {
	return dbPath == "" || dbPath == ":memory:" || strings.Contains(dbPath, "mode=memory")
}

// buildSQLiteDSN 生成包含每连接级 PRAGMA 的 SQLite DSN，确保连接池内每条新建连接自动生效。
func buildSQLiteDSN(dbPath string) string {
	sep := "?"
	if strings.Contains(dbPath, "?") {
		sep = "&"
	}
	if isMemorySQLite(dbPath) {
		return dbPath + sep + "_pragma=busy_timeout(5000)&_pragma=foreign_keys(ON)"
	}
	return dbPath + sep + "_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(ON)&_txlock=immediate"
}

// New opens a SQLite database at the given path and returns a *gorm.DB.
// Parent directories are created automatically.
func New(dbPath string) (*gorm.DB, error) {
	if !isMemorySQLite(dbPath) {
		dir := filepath.Dir(dbPath)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, fmt.Errorf("create database directory: %w", err)
		}
	}

	db, err := gorm.Open(sqlite.Open(buildSQLiteDSN(dbPath)), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Warn),
	})
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}

	sqlDB, err := db.DB()
	if err != nil {
		return nil, fmt.Errorf("get underlying sql.DB: %w", err)
	}
	if isMemorySQLite(dbPath) {
		sqlDB.SetMaxOpenConns(1)
		sqlDB.SetMaxIdleConns(1)
	} else {
		sqlDB.SetMaxOpenConns(16)
		sqlDB.SetMaxIdleConns(4)
		sqlDB.SetConnMaxLifetime(30 * time.Minute)
	}

	// Enable WAL mode for file-backed databases
	if !isMemorySQLite(dbPath) {
		if err := db.Exec("PRAGMA journal_mode=WAL").Error; err != nil {
			return nil, fmt.Errorf("set WAL mode: %w", err)
		}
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
