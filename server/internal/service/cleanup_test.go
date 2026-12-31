package service

import (
	"testing"
	"time"

	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func setupCleanupTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := db.AutoMigrate(
		&database.User{},
		&database.UserIdentity{},
		&database.Session{},
		&database.RefreshToken{},
		&database.AuthorizationCode{},
		&database.Consent{},
		&database.UserPasskey{},
		&database.PasswordResetToken{},
		&database.PasswordHistory{},
		&database.DeviceCode{},
		&database.AgentDelegation{},
		&database.LoginRelay{},
	); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return db
}

func TestPurgeExpiredCancelledUsers(t *testing.T) {
	db := setupCleanupTestDB(t)
	svc := NewCleanupService(db, nil)

	past := time.Now().Add(-1 * time.Hour)
	future := time.Now().Add(24 * time.Hour)

	expired := database.User{ID: uuid.New().String(), Username: "expired", Email: "e@x.com", DeletionScheduledAt: &past}
	active := database.User{ID: uuid.New().String(), Username: "pending", Email: "p@x.com", DeletionScheduledAt: &future}
	normal := database.User{ID: uuid.New().String(), Username: "normal", Email: "n@x.com"}
	for _, u := range []database.User{expired, active, normal} {
		if err := db.Create(&u).Error; err != nil {
			t.Fatalf("create user: %v", err)
		}
	}
	// 关联数据
	db.Create(&database.Session{ID: uuid.New().String(), UserID: expired.ID, TokenHash: "h"})
	db.Create(&database.RefreshToken{ID: uuid.New().String(), UserID: expired.ID, TokenHash: "h", FamilyID: "f"})

	deleted := svc.PurgeExpiredCancelledUsers()
	if deleted != 1 {
		t.Fatalf("应只删除 1 个到期注销账号，实际 %d", deleted)
	}

	var count int64
	db.Model(&database.User{}).Where("id = ?", expired.ID).Count(&count)
	if count != 0 {
		t.Fatal("到期注销账号应被物理删除")
	}
	db.Model(&database.Session{}).Where("user_id = ?", expired.ID).Count(&count)
	if count != 0 {
		t.Fatal("到期注销账号的会话应被级联删除")
	}
	db.Model(&database.RefreshToken{}).Where("user_id = ?", expired.ID).Count(&count)
	if count != 0 {
		t.Fatal("到期注销账号的 refresh token 应被级联删除")
	}
	db.Model(&database.User{}).Where("id IN ?", []string{active.ID, normal.ID}).Count(&count)
	if count != 2 {
		t.Fatal("冷静期内与正常账号不应被删除")
	}
}
