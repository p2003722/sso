package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func setupPasskeyEnrollTestEnv(t *testing.T) (*AuthHandler, *PasskeyHandler, *gorm.DB) {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "test_passkey_enroll.db")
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

	if err := db.Create(&database.SystemSetting{
		Key:   "frontend_url",
		Value: "http://localhost:3100",
	}).Error; err != nil {
		t.Fatalf("写入 frontend_url 设置失败: %v", err)
	}

	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, time.Hour, ipSvc)
	passkeySvc := service.NewPasskeyService(db)
	cfg := &config.Config{FrontendURL: "http://localhost:3100"}
	authH := NewAuthHandler(authSvc, nil, nil, nil, db, cfg)
	pkH := NewPasskeyHandler(passkeySvc, authSvc, db, cfg)
	return authH, pkH, db
}

func TestMeIncludesHasPasskey(t *testing.T) {
	authH, _, db := setupPasskeyEnrollTestEnv(t)
	hash, _ := bcrypt.GenerateFromPassword([]byte("StrongPass@2026"), bcrypt.MinCost)

	u := &database.User{
		ID:           uuid.New().String(),
		Username:     "me_user",
		Email:        "me@example.com",
		PasswordHash: string(hash),
		Role:         "user",
		IsActive:     true,
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	callMe := func() map[string]interface{} {
		req := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
		ctx := context.WithValue(req.Context(), middleware.UserContextKey, u)
		rec := httptest.NewRecorder()
		authH.Me(rec, req.WithContext(ctx))
		if rec.Code != http.StatusOK {
			t.Fatalf("Me 期望 200，实际 %d body=%s", rec.Code, rec.Body.String())
		}
		var resp map[string]interface{}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("解析 Me 响应失败: %v", err)
		}
		return resp
	}

	resp1 := callMe()
	if resp1["has_passkey"] != false {
		t.Fatalf("无 Passkey 用户期望 has_passkey=false，实际 %v", resp1["has_passkey"])
	}

	pk := &database.UserPasskey{
		ID:             "cred_" + uuid.New().String(),
		UserID:         u.ID,
		DisplayName:    "测试设备",
		CredentialData: "{}",
	}
	if err := db.Create(pk).Error; err != nil {
		t.Fatalf("创建 Passkey 失败: %v", err)
	}

	resp2 := callMe()
	if resp2["has_passkey"] != true {
		t.Fatalf("有 Passkey 用户期望 has_passkey=true，实际 %v", resp2["has_passkey"])
	}
}

func TestPasskeyPostLoginEnroll(t *testing.T) {
	_, pkH, db := setupPasskeyEnrollTestEnv(t)
	hash, _ := bcrypt.GenerateFromPassword([]byte("StrongPass@2026"), bcrypt.MinCost)

	u := &database.User{
		ID:           uuid.New().String(),
		Username:     "pk_user",
		Email:        "pk@example.com",
		DisplayName:  "PK 用户",
		PasswordHash: string(hash),
		Role:         "user",
		IsActive:     true,
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	callRegisterInit := func(sess *database.Session, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "http://localhost:3100/api/auth/passkey/register/init", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		ctx := context.WithValue(req.Context(), middleware.UserContextKey, u)
		if sess != nil {
			ctx = context.WithValue(ctx, middleware.SessionContextKey, sess)
		}
		rec := httptest.NewRecorder()
		pkH.RegisterInit(rec, req.WithContext(ctx))
		return rec
	}

	freshSess := &database.Session{
		ID:        uuid.New().String(),
		UserID:    u.ID,
		CreatedAt: time.Now(),
	}
	staleSess := &database.Session{
		ID:        uuid.New().String(),
		UserID:    u.ID,
		CreatedAt: time.Now().Add(-10 * time.Minute),
	}

	// 1. 新鲜会话 + 无 Passkey + post_login_enroll: true -> 200
	rec := callRegisterInit(freshSess, `{"post_login_enroll":true}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("新鲜会话无 Passkey 快捷注册期望 200，实际 %d body=%s", rec.Code, rec.Body.String())
	}

	// 2. 陈旧会话（10 分钟前）-> 必须被 VerifySecurityAction 拦截返回 400
	rec = callRegisterInit(staleSess, `{"post_login_enroll":true}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("陈旧会话快捷注册期望 400，实际 %d body=%s", rec.Code, rec.Body.String())
	}

	// 3. 普通调用（未传 post_login_enroll）-> 仍须走 VerifySecurityAction 返回 400
	rec = callRegisterInit(freshSess, `{}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("普通注册未验证密码期望 400，实际 %d body=%s", rec.Code, rec.Body.String())
	}

	// 4. 新鲜会话但已有 1 条 Passkey -> 必须拦截返回 400
	pk := &database.UserPasskey{
		ID:             "cred_" + uuid.New().String(),
		UserID:         u.ID,
		DisplayName:    "已有设备",
		CredentialData: `{"id":"Y3JlZA==","publicKey":"cGs="}`,
	}
	if err := db.Create(pk).Error; err != nil {
		t.Fatalf("创建已有 Passkey 失败: %v", err)
	}
	rec = callRegisterInit(freshSess, `{"post_login_enroll":true}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("已有 Passkey 账号快捷注册期望 400，实际 %d body=%s", rec.Code, rec.Body.String())
	}
}
