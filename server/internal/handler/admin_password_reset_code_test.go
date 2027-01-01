package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func setupHandlerResetCodeTestEnv(t *testing.T) (*AdminHandler, *AuthHandler, *gorm.DB) {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "test_handler_reset_code.db")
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
		&database.Session{},
		&database.RefreshToken{},
		&database.PasswordResetToken{},
		&database.PasswordHistory{},
		&database.AuditLog{},
		&database.SystemSetting{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	cfg := &config.Config{}
	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, time.Hour, ipSvc)
	userSvc := service.NewUserService(db, ipSvc)

	adminHandler := NewAdminHandler(userSvc, nil, nil, db, cfg, ipSvc, nil, authSvc)
	authHandler := NewAuthHandler(authSvc, nil, nil, nil, db, cfg)
	return adminHandler, authHandler, db
}

func seedHandlerTestUser(t *testing.T, db *gorm.DB, username, role string) *database.User {
	t.Helper()
	hash, _ := bcrypt.GenerateFromPassword([]byte("InitPass@2026"), bcrypt.MinCost)
	u := &database.User{
		ID:           uuid.New().String(),
		Username:     username,
		Email:        username + "@sso.local",
		DisplayName:  username,
		PasswordHash: string(hash),
		Role:         role,
		IsActive:     true,
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建测试用户 %s 失败: %v", username, err)
	}
	return u
}

// TestAdminPasswordResetCode_PermissionsAndAuditFlow 验证权限隔离、接口响应、强度校验与审计零明文泄漏。
func TestAdminPasswordResetCode_PermissionsAndAuditFlow(t *testing.T) {
	adminHandler, authHandler, db := setupHandlerResetCodeTestEnv(t)

	superAdmin := seedHandlerTestUser(t, db, "admin", "admin")
	subAdmin := seedHandlerTestUser(t, db, "subadmin", "admin")
	normalUser := seedHandlerTestUser(t, db, "member01", "user")

	r := chi.NewRouter()
	r.Post("/api/admin/users/{id}/password-reset-code", adminHandler.GenerateUserPasswordResetCode)
	r.Post("/api/auth/reset-password/code", authHandler.ResetPasswordWithCode)

	// 1. 普通管理员尝试为超级管理员生成重置码，必须返回 403
	reqForbidden := httptest.NewRequest(
		http.MethodPost,
		"/api/admin/users/"+superAdmin.ID+"/password-reset-code",
		bytes.NewBufferString(`{"expires_in_minutes":30}`),
	)
	reqForbidden = reqForbidden.WithContext(context.WithValue(reqForbidden.Context(), middleware.UserContextKey, subAdmin))
	recForbidden := httptest.NewRecorder()
	r.ServeHTTP(recForbidden, reqForbidden)
	if recForbidden.Code != http.StatusForbidden {
		t.Fatalf("普通管理员操作超级管理员应返回 403，实为 %d: %s", recForbidden.Code, recForbidden.Body.String())
	}

	// 2. 超级管理员为普通用户生成 60 分钟有效期重置码
	reqGen := httptest.NewRequest(
		http.MethodPost,
		"/api/admin/users/"+normalUser.ID+"/password-reset-code",
		bytes.NewBufferString(`{"expires_in_minutes":60}`),
	)
	reqGen = reqGen.WithContext(context.WithValue(reqGen.Context(), middleware.UserContextKey, superAdmin))
	recGen := httptest.NewRecorder()
	r.ServeHTTP(recGen, reqGen)
	if recGen.Code != http.StatusOK {
		t.Fatalf("生成重置码应返回 200，实为 %d: %s", recGen.Code, recGen.Body.String())
	}

	var genResp struct {
		Code             string `json:"code"`
		ExpiresAt        string `json:"expires_at"`
		ExpiresInMinutes int    `json:"expires_in_minutes"`
		ResetPath        string `json:"reset_path"`
	}
	if err := json.Unmarshal(recGen.Body.Bytes(), &genResp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if genResp.Code == "" || genResp.ExpiresInMinutes != 60 || genResp.ResetPath != "/reset-password?code="+genResp.Code {
		t.Fatalf("响应字段不符合预期: %+v", genResp)
	}
	if strings.Contains(genResp.ResetPath, normalUser.Username) || strings.Contains(genResp.ResetPath, normalUser.Email) {
		t.Fatalf("reset_path 不应包含用户名或邮箱，须由用户手动输入: %s", genResp.ResetPath)
	}

	// 3. 缺少 identifier 应返回 400 且不消耗重置码
	reqMissingID := httptest.NewRequest(
		http.MethodPost,
		"/api/auth/reset-password/code",
		bytes.NewBufferString(`{"code":"`+genResp.Code+`","new_password":"StrongUser@2026"}`),
	)
	recMissingID := httptest.NewRecorder()
	r.ServeHTTP(recMissingID, reqMissingID)
	if recMissingID.Code != http.StatusBadRequest {
		t.Fatalf("缺少 identifier 应返回 400，实为 %d: %s", recMissingID.Code, recMissingID.Body.String())
	}

	// 4. 错误 identifier 应返回 400 且不消耗重置码
	reqWrongID := httptest.NewRequest(
		http.MethodPost,
		"/api/auth/reset-password/code",
		bytes.NewBufferString(`{"identifier":"other_member","code":"`+genResp.Code+`","new_password":"StrongUser@2026"}`),
	)
	recWrongID := httptest.NewRecorder()
	r.ServeHTTP(recWrongID, reqWrongID)
	if recWrongID.Code != http.StatusBadRequest {
		t.Fatalf("错误 identifier 应返回 400，实为 %d: %s", recWrongID.Code, recWrongID.Body.String())
	}

	// 5. 弱密码请求应被 ValidatePasswordStrength 拦截且不消耗重置码
	reqWeak := httptest.NewRequest(
		http.MethodPost,
		"/api/auth/reset-password/code",
		bytes.NewBufferString(`{"identifier":"member01","code":"`+genResp.Code+`","new_password":"weak"}`),
	)
	recWeak := httptest.NewRecorder()
	r.ServeHTTP(recWeak, reqWeak)
	if recWeak.Code != http.StatusBadRequest {
		t.Fatalf("弱密码应返回 400，实为 %d", recWeak.Code)
	}

	// 6. 正确 identifier + 合法强密码调用 /api/auth/reset-password/code 重置成功
	reqReset := httptest.NewRequest(
		http.MethodPost,
		"/api/auth/reset-password/code",
		bytes.NewBufferString(`{"identifier":"member01","code":"`+genResp.Code+`","new_password":"StrongUser@2026"}`),
	)
	recReset := httptest.NewRecorder()
	r.ServeHTTP(recReset, reqReset)
	if recReset.Code != http.StatusOK {
		t.Fatalf("凭码重置密码应返回 200，实为 %d: %s", recReset.Code, recReset.Body.String())
	}

	// 7. 校验两条审计日志均已落库且均不含重置码明文
	var audits []database.AuditLog
	if err := db.Where("action IN ?", []string{"admin_generate_password_reset_code", "reset_password_by_admin_code"}).Find(&audits).Error; err != nil {
		t.Fatalf("查询审计日志失败: %v", err)
	}
	if len(audits) != 2 {
		t.Fatalf("期望写入 2 条审计日志，实为 %d", len(audits))
	}
	cleanCode := strings.ReplaceAll(genResp.Code, "-", "")
	for _, logItem := range audits {
		if strings.Contains(logItem.Metadata, genResp.Code) || strings.Contains(logItem.Metadata, cleanCode) {
			t.Fatalf("审计日志 %s 泄露了重置码明文: %s", logItem.Action, logItem.Metadata)
		}
	}
}
