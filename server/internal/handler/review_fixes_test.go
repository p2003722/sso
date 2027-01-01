package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/crypto"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func setupReviewFixesEnv(t *testing.T) (*AuthHandler, *AdminHandler, *service.AuthService, *gorm.DB, *config.Config) {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "review_fixes.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("打开测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			_ = sqlDB.Close()
		}
	})

	if err := db.AutoMigrate(
		&database.User{},
		&database.UserPasskey{},
		&database.Session{},
		&database.RefreshToken{},
		&database.AuditLog{},
		&database.SystemSetting{},
		&database.VerificationCode{},
		&database.PasswordResetToken{},
		&database.PasswordHistory{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	cfg := &config.Config{
		EncryptionKey: crypto.DeriveKey("review-fixes-test-key-2026"),
		SessionExpiry: 24 * time.Hour,
		JWTExpiry:     15 * time.Minute,
		FrontendURL:   "http://localhost:3000",
	}
	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, time.Hour, ipSvc)
	userSvc := service.NewUserService(db, ipSvc)
	emailSvc := service.NewEmailService(db, newMockSMTPConfig(t))
	emailSvc.SetEncryptionKey(cfg.EncryptionKey)
	smsSvc := newMockSMSService(t, db)
	smsSvc.SetEncryptionKey(cfg.EncryptionKey)

	authHandler := NewAuthHandler(authSvc, nil, emailSvc, smsSvc, db, cfg)
	adminHandler := NewAdminHandler(userSvc, nil, nil, db, cfg, ipSvc, nil, authSvc)
	adminHandler.SetEmailService(emailSvc)
	adminHandler.SetSMSService(smsSvc)
	return authHandler, adminHandler, authSvc, db, cfg
}

func TestResetPassword_CrossDeviceMailToken(t *testing.T) {
	_, _, authSvc, db, _ := setupReviewFixesEnv(t)
	hash, _ := bcrypt.GenerateFromPassword([]byte("OldPass@2026"), bcrypt.MinCost)

	u := &database.User{
		ID:            uuid.New().String(),
		Username:      "resetuser",
		Email:         "reset@example.com",
		EmailVerified: true,
		PasswordHash:  string(hash),
		Role:          "user",
		IsActive:      true,
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	rawToken, err := authSvc.ForgotPassword(u.Email)
	if err != nil || rawToken == "" {
		t.Fatalf("生成重置令牌失败: token=%q err=%v", rawToken, err)
	}
	if strings.Contains(rawToken, ".") {
		t.Fatalf("邮件跨设备重置令牌不应包含设备签名点号: %q", rawToken)
	}

	// 模拟另一台设备（不同 deviceID）完成重置
	if err := authSvc.ResetPassword(rawToken, "NewPass@2026", "another-device-id"); err != nil {
		t.Fatalf("跨设备邮件重置令牌校验失败: %v", err)
	}

	// 令牌只能使用一次
	if err := authSvc.ResetPassword(rawToken, "NewPass2@2026", "another-device-id"); err == nil {
		t.Fatalf("重复使用已消耗的重置令牌应失败")
	}

	// 伪造带点号但签名无效的设备绑定令牌应被拒绝
	if err := authSvc.ResetPassword("fake.invalid-sig", "NewPass3@2026", "another-device-id"); err == nil {
		t.Fatalf("无效签名令牌应被拒绝")
	}
}

func TestTwoFAMethods_TempTokenOverridesCurrentUserCookie(t *testing.T) {
	authH, _, authSvc, db, _ := setupReviewFixesEnv(t)
	hash, _ := bcrypt.GenerateFromPassword([]byte("StrongPass@2026"), bcrypt.MinCost)

	userA := &database.User{
		ID:            uuid.New().String(),
		Username:      "account_a",
		Email:         "a@example.com",
		EmailVerified: true,
		PasswordHash:  string(hash),
		Role:          "user",
		IsActive:      true,
	}
	userB := &database.User{
		ID:               uuid.New().String(),
		Username:         "account_b",
		Email:            "b@example.com",
		EmailVerified:    true,
		PasswordHash:     string(hash),
		Role:             "user",
		IsActive:         true,
		TwoFactorEnabled: true,
		TwoFactorMode:    "strict",
	}
	if err := db.Create(userA).Error; err != nil {
		t.Fatalf("创建账号 A 失败: %v", err)
	}
	if err := db.Create(userB).Error; err != nil {
		t.Fatalf("创建账号 B 失败: %v", err)
	}

	deviceID := "dev-multi-account"
	signedDeviceID := authSvc.SignDeviceID(deviceID)
	_, _, err := authSvc.Login("account_b", "StrongPass@2026", "127.0.0.1", "TestUA", deviceID)
	var tfErr *service.TwoFactorError
	if !errors.As(err, &tfErr) {
		t.Fatalf("期望账号 B 登录触发 TwoFactorError，实际 %v", err)
	}

	// 模拟已登录账号 A 的上下文（add_account=1 场景），携带账号 B 的 temp_token 请求 Get2FAMethods
	req := httptest.NewRequest(http.MethodGet, "/api/auth/2fa/methods?user_id="+tfErr.UserID+"&temp_token="+tfErr.TempToken, nil)
	req.AddCookie(&http.Cookie{Name: "device_id", Value: signedDeviceID})
	req = req.WithContext(context.WithValue(req.Context(), middleware.UserContextKey, userA))
	w := httptest.NewRecorder()
	authH.Get2FAMethods(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("Get2FAMethods 期望 200，实际 %d body=%s", w.Code, w.Body.String())
	}
	var resp map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if resp["account_label"] != "account_b" {
		t.Fatalf("存在 temp_token 时必须锁定账号 B，禁止串号到账号 A，实际 account_label=%v", resp["account_label"])
	}
}

func TestSendCode_Bind2FAWithTempToken(t *testing.T) {
	authH, _, authSvc, db, _ := setupReviewFixesEnv(t)
	hash, _ := bcrypt.GenerateFromPassword([]byte("StrongPass@2026"), bcrypt.MinCost)

	u := &database.User{
		ID:               uuid.New().String(),
		Username:         "force2fa",
		PasswordHash:     string(hash),
		Role:             "user",
		IsActive:         true,
		TwoFactorEnabled: true,
		TwoFactorMode:    "strict",
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建用户失败: %v", err)
	}
	// 通过登录触发真实的 TwoFactorError 并取得签名的临时凭证
	deviceID := "dev-bind-2fa"
	signedDeviceID := authSvc.SignDeviceID(deviceID)
	_, _, err := authSvc.Login("force2fa", "StrongPass@2026", "127.0.0.1", "TestUA", deviceID)
	var tfErr *service.TwoFactorError
	if !errors.As(err, &tfErr) || tfErr.TempToken == "" {
		t.Fatalf("期望登录触发 TwoFactorError 并生成 temp_token，实际 err=%v", err)
	}
	tempToken := tfErr.TempToken

	// 1. 未登录无 temp_token 申请 email_bind_2fa 必须被 401 拒绝
	noTokBody := `{"target":"bind@example.com","type":"email_bind_2fa"}`
	req1 := httptest.NewRequest(http.MethodPost, "/api/auth/send-code", strings.NewReader(noTokBody))
	req1.Header.Set("Content-Type", "application/json")
	w1 := httptest.NewRecorder()
	authH.SendCode(w1, req1)
	if w1.Code != http.StatusUnauthorized {
		t.Fatalf("无 temp_token 的未登录绑定发码期望 401，实际 %d body=%s", w1.Code, w1.Body.String())
	}

	// 2. 携带合法 temp_token 申请 email_bind_2fa 应放行返回 200
	okBody, _ := json.Marshal(map[string]string{
		"target":     "bind@example.com",
		"type":       "email_bind_2fa",
		"user_id":    u.ID,
		"temp_token": tempToken,
	})
	req2 := httptest.NewRequest(http.MethodPost, "/api/auth/send-code", bytes.NewReader(okBody))
	req2.Header.Set("Content-Type", "application/json")
	req2.AddCookie(&http.Cookie{Name: "device_id", Value: signedDeviceID})
	w2 := httptest.NewRecorder()
	authH.SendCode(w2, req2)
	if w2.Code != http.StatusOK {
		t.Fatalf("携带合法 temp_token 的绑定发码期望 200，实际 %d body=%s", w2.Code, w2.Body.String())
	}
}

func TestAdminSystemSettings_SecretPreservationAndUserStats(t *testing.T) {
	_, adminH, _, db, cfg := setupReviewFixesEnv(t)

	put := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPut, "/api/admin/system-settings", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		adminH.UpdateSystemSettings(w, req)
		return w
	}

	// 非法 smtp_logo_url 拒绝
	if w := put(`{"smtp_logo_url":"javascript:alert(1)"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("非法 smtp_logo_url 期望 400，实际 %d body=%s", w.Code, w.Body.String())
	}

	// 写入四类敏感密钥
	w1 := put(`{
		"smtp_password":"SMTP_SECRET_VALUE",
		"wechat_miniapp_app_secret":"MINI_SECRET_VALUE",
		"llm_api_key":"LLM_SECRET_VALUE",
		"paygate_query_secret":"PAY_SECRET_VALUE"
	}`)
	if w1.Code != http.StatusOK {
		t.Fatalf("保存敏感密钥失败: %d %s", w1.Code, w1.Body.String())
	}
	var resp1 map[string]string
	_ = json.Unmarshal(w1.Body.Bytes(), &resp1)
	if strings.Contains(resp1["smtp_password"], "SMTP_SECRET_VALUE") || !strings.Contains(resp1["smtp_password"], "*") {
		t.Fatalf("smtp_password 返回应掩码，实际 %q", resp1["smtp_password"])
	}

	// 数据库内均应以 ENC: 密文落库
	for _, k := range []string{"smtp_password", service.SettingMiniAppSecret, service.SettingLLMAPIKey, service.SettingPayGateSecret} {
		var row database.SystemSetting
		if err := db.First(&row, "key = ?", k).Error; err != nil {
			t.Fatalf("未落库 %s: %v", k, err)
		}
		if !service.IsEncryptedSecret(row.Value) {
			t.Fatalf("%s 应加密落库，实际 %q", k, row.Value)
		}
	}

	// 留空字符串不得清空已有密钥
	w2 := put(`{
		"smtp_password":"",
		"wechat_miniapp_app_secret":"",
		"llm_api_key":"",
		"paygate_query_secret":""
	}`)
	if w2.Code != http.StatusOK {
		t.Fatalf("留空更新失败: %d %s", w2.Code, w2.Body.String())
	}
	checkVal := func(k, want string) {
		t.Helper()
		var row database.SystemSetting
		db.First(&row, "key = ?", k)
		if got := service.DecryptSecretWithKey(cfg.EncryptionKey, row.Value); got != want {
			t.Fatalf("留空后 %s 不应被清空，期望 %q，实际 %q", k, want, got)
		}
	}
	checkVal("smtp_password", "SMTP_SECRET_VALUE")
	checkVal(service.SettingMiniAppSecret, "MINI_SECRET_VALUE")
	checkVal(service.SettingLLMAPIKey, "LLM_SECRET_VALUE")
	checkVal(service.SettingPayGateSecret, "PAY_SECRET_VALUE")

	// ListUsers 返回全局统计 stats（不受 search 影响）
	_ = db.Create(&database.User{ID: uuid.New().String(), Username: "u1", IsActive: true, TwoFactorEnabled: true}).Error
	u2 := &database.User{ID: uuid.New().String(), Username: "u2", IsActive: true, TwoFactorEnabled: false}
	_ = db.Create(u2).Error
	_ = db.Model(u2).Update("is_active", false).Error
	req := httptest.NewRequest(http.MethodGet, "/api/admin/users?search=u1", nil)
	w := httptest.NewRecorder()
	adminH.ListUsers(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("ListUsers 期望 200，实际 %d %s", w.Code, w.Body.String())
	}
	var listResp struct {
		Total int64            `json:"total"`
		Stats map[string]int64 `json:"stats"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &listResp)
	if listResp.Total != 1 {
		t.Fatalf("搜索命中 total 期望 1，实际 %d", listResp.Total)
	}
	if listResp.Stats["total"] != 2 || listResp.Stats["with_2fa"] != 1 || listResp.Stats["active"] != 1 || listResp.Stats["disabled"] != 1 {
		t.Fatalf("全局 stats 不符预期: %+v", listResp.Stats)
	}
}
