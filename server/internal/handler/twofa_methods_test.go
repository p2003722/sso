package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func setupTwoFAMethodsTestEnv(t *testing.T) (*AuthHandler, *service.AuthService, *gorm.DB) {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "test_twofa_methods.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("开启测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			sqlDB.Close()
		}
	})

	if err := db.AutoMigrate(
		&database.User{},
		&database.UserPasskey{},
		&database.Session{},
		&database.AuditLog{},
		&database.SystemSetting{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, time.Hour, ipSvc)
	h := NewAuthHandler(authSvc, nil, nil, nil, db, &config.Config{})
	return h, authSvc, db
}

func TestGet2FAMethods(t *testing.T) {
	h, authSvc, db := setupTwoFAMethodsTestEnv(t)
	hash, _ := bcrypt.GenerateFromPassword([]byte("StrongPass@2026"), bcrypt.MinCost)

	deviceID := "dev-2fa-test"
	signedDeviceID := authSvc.SignDeviceID(deviceID)

	loginAndGetMethods := func(username string) map[string]interface{} {
		_, _, err := authSvc.Login(username, "StrongPass@2026", "127.0.0.1", "TestUA", deviceID)
		var tfErr *service.TwoFactorError
		if !errors.As(err, &tfErr) {
			t.Fatalf("期望用户 %s 登录触发 TwoFactorError，实际 err=%v", username, err)
		}

		req := httptest.NewRequest(
			http.MethodGet,
			"/api/auth/2fa/methods?user_id="+tfErr.UserID+"&temp_token="+tfErr.TempToken,
			nil,
		)
		req.AddCookie(&http.Cookie{Name: "device_id", Value: signedDeviceID})
		rec := httptest.NewRecorder()
		h.Get2FAMethods(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("Get2FAMethods 期望 200，实际 %d body=%s", rec.Code, rec.Body.String())
		}
		var resp map[string]interface{}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("解析响应失败: %v", err)
		}
		return resp
	}

	// 1. 仅绑定已验证邮箱，无 TOTP 与备份码
	emailOnlyUser := &database.User{
		ID:               uuid.New().String(),
		Username:         "mailuser",
		Email:            "admin@sso.local",
		EmailVerified:    true,
		PasswordHash:     string(hash),
		DisplayName:      "管理员",
		Role:             "admin",
		IsActive:         true,
		TwoFactorEnabled: true,
		TwoFactorMode:    "strict",
	}
	if err := db.Create(emailOnlyUser).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	resp1 := loginAndGetMethods("mailuser")
	methods1, _ := resp1["methods"].([]interface{})
	if len(methods1) != 1 || methods1[0] != "email" {
		t.Fatalf("仅绑定邮箱用户 methods 期望 [email]，实际 %v", resp1["methods"])
	}
	if resp1["has_backup_codes"] != false {
		t.Fatalf("无备份码用户期望 has_backup_codes=false，实际 %v", resp1["has_backup_codes"])
	}
	if resp1["account_label"] != "admin@sso.local" {
		t.Fatalf("account_label 期望邮箱，实际 %v", resp1["account_label"])
	}
	if resp1["masked_email"] == "" || resp1["masked_email"] == "admin@sso.local" {
		t.Fatalf("masked_email 必须脱敏，实际 %v", resp1["masked_email"])
	}

	// 2. 绑定 TOTP 且存在可用备份恢复码
	totpUser := &database.User{
		ID:                   uuid.New().String(),
		Username:             "totpuser",
		Email:                "totp@example.com",
		EmailVerified:        true,
		PasswordHash:         string(hash),
		DisplayName:          "TOTP 用户",
		Role:                 "user",
		IsActive:             true,
		TwoFactorEnabled:     true,
		TwoFactorMode:        "strict",
		TwoFactorSecret:      "JBSWY3DPEHPK3PXP",
		TwoFactorBackupCodes: `["code1","code2"]`,
	}
	if err := db.Create(totpUser).Error; err != nil {
		t.Fatalf("创建 TOTP 测试用户失败: %v", err)
	}

	resp2 := loginAndGetMethods("totpuser")
	if resp2["has_backup_codes"] != true {
		t.Fatalf("有备份码用户期望 has_backup_codes=true，实际 %v", resp2["has_backup_codes"])
	}

	// 3. 备份码全部消耗完（[]）后应返回 has_backup_codes=false
	if err := db.Model(totpUser).Update("two_factor_backup_codes", "[]").Error; err != nil {
		t.Fatalf("更新备份码失败: %v", err)
	}
	resp3 := loginAndGetMethods("totpuser")
	if resp3["has_backup_codes"] != false {
		t.Fatalf("备份码已耗尽期望 has_backup_codes=false，实际 %v", resp3["has_backup_codes"])
	}
}
