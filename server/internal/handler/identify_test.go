package handler

import (
	"bytes"
	"encoding/json"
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

func setupIdentifyTestEnv(t *testing.T) (*AuthHandler, *gorm.DB) {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "test_identify.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("开启测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			sqlDB.Close()
		}
	})

	if err := db.AutoMigrate(&database.User{}, &database.UserPasskey{}, &database.SystemSetting{}); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, time.Hour, ipSvc)
	h := NewAuthHandler(authSvc, nil, nil, nil, db, &config.Config{})
	return h, db
}

func doIdentifyRequest(t *testing.T, h *AuthHandler, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/auth/identify", bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.Identify(rec, req)
	return rec
}

func TestIdentify(t *testing.T) {
	h, db := setupIdentifyTestEnv(t)
	hash, _ := bcrypt.GenerateFromPassword([]byte("StrongPass@2026"), bcrypt.MinCost)

	activeUser := &database.User{
		ID:           uuid.New().String(),
		Username:     "alice",
		Email:        "alice@example.com",
		Phone:        "13800138000",
		DisplayName:  "Alice",
		PasswordHash: string(hash),
		Role:         "user",
		IsActive:     true,
	}
	if err := db.Create(activeUser).Error; err != nil {
		t.Fatalf("创建正常测试用户失败: %v", err)
	}

	disabledUser := &database.User{
		ID:           uuid.New().String(),
		Username:     "blocked",
		Email:        "blocked@example.com",
		PasswordHash: string(hash),
		Role:         "user",
		IsActive:     true,
	}
	if err := db.Create(disabledUser).Error; err != nil {
		t.Fatalf("创建待停用测试用户失败: %v", err)
	}
	if err := db.Model(disabledUser).Update("is_active", false).Error; err != nil {
		t.Fatalf("停用测试用户失败: %v", err)
	}

	// 1. 空参数返回 400
	rec := doIdentifyRequest(t, h, `{"identifier":"   "}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("空标识期望 400，实际 %d body=%s", rec.Code, rec.Body.String())
	}

	// 2. 不存在的账号返回 exists: false
	rec = doIdentifyRequest(t, h, `{"identifier":"nobody_12345"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("不存在账号期望 200，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	var notFoundResp map[string]interface{}
	_ = json.Unmarshal(rec.Body.Bytes(), &notFoundResp)
	if exists, _ := notFoundResp["exists"].(bool); exists {
		t.Fatalf("不存在账号期望 exists=false，实际 %v", notFoundResp)
	}

	// 3. 正常账号（无 Passkey）：验证脱敏且不通过用户名泄露明文邮箱
	rec = doIdentifyRequest(t, h, `{"identifier":"alice"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("正常账号期望 200，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	var okResp map[string]interface{}
	_ = json.Unmarshal(rec.Body.Bytes(), &okResp)
	if okResp["exists"] != true || okResp["has_passkey"] != false || okResp["has_password"] != true {
		t.Fatalf("正常账号字段不符合预期: %v", okResp)
	}
	if okResp["display_label"] != "alice" {
		t.Fatalf("通过用户名查询时 display_label 应为用户名，实际 %v", okResp["display_label"])
	}
	if okResp["masked_email"] == "alice@example.com" || okResp["masked_email"] == "" {
		t.Fatalf("邮箱必须脱敏返回，实际 %v", okResp["masked_email"])
	}

	// 4. 绑定 Passkey 后应返回 has_passkey: true
	pk := &database.UserPasskey{
		ID:             "cred_" + uuid.New().String(),
		UserID:         activeUser.ID,
		DisplayName:    "MacBook Touch ID",
		CredentialData: "{}",
	}
	if err := db.Create(pk).Error; err != nil {
		t.Fatalf("创建 Passkey 失败: %v", err)
	}
	rec = doIdentifyRequest(t, h, `{"identifier":"ALICE@example.com"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("绑定 Passkey 后查询期望 200，实际 %d", rec.Code)
	}
	var pkResp map[string]interface{}
	_ = json.Unmarshal(rec.Body.Bytes(), &pkResp)
	if pkResp["has_passkey"] != true || pkResp["display_label"] != "alice@example.com" {
		t.Fatalf("Passkey 状态或规范邮箱返回异常: %v", pkResp)
	}

	// 5. 停用账号返回 403
	rec = doIdentifyRequest(t, h, `{"identifier":"blocked"}`)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("停用账号期望 403，实际 %d body=%s", rec.Code, rec.Body.String())
	}
}
