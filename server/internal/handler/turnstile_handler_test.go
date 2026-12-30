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
	"sso-server/internal/crypto"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func setupTurnstileHandlerTestEnv(t *testing.T) (*AuthHandler, *AdminHandler, *gorm.DB, *config.Config) {
	t.Helper()
	dbFile := filepath.Join(t.TempDir(), "turnstile_handler_test.db")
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
		&database.VerificationCode{},
		&database.AuditLog{},
		&database.SystemSetting{},
		&database.Application{},
	); err != nil {
		t.Fatalf("迁移测试表失败: %v", err)
	}

	encKey := crypto.DeriveKey("turnstile-handler-key-2026")
	cfg := &config.Config{
		EncryptionKey: encKey,
		FrontendURL:   "http://localhost:3100",
		SessionExpiry: 24 * time.Hour,
		JWTExpiry:     15 * time.Minute,
		AppEnv:        "development",
	}

	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, time.Hour, ipSvc)
	emailSvc := service.NewEmailService(db, config.SMTPConfig{})
	smsSvc := service.NewSMSService(db, config.SMSConfig{})
	tsSvc := service.NewTurnstileService(db, cfg.Turnstile, cfg.FrontendURL, true)
	tsSvc.SetEncryptionKey(encKey)

	ah := NewAuthHandler(authSvc, nil, emailSvc, smsSvc, db, cfg)
	ah.SetTurnstileService(tsSvc)
	adm := NewAdminHandler(nil, nil, nil, db, cfg, ipSvc, nil, authSvc)

	// 创建测试用户 alice（已验证邮箱与手机号）
	hash, _ := bcrypt.GenerateFromPassword([]byte("Passw0rd!"), bcrypt.MinCost)
	now := time.Now()
	db.Create(&database.User{
		ID:            "user-alice",
		Username:      "alice",
		Email:         "alice@example.com",
		Phone:         "18179870149",
		PasswordHash:  string(hash),
		DisplayName:   "Alice",
		IsActive:      true,
		EmailVerified: true,
		PhoneVerified: true,
		EmailBoundAt:  &now,
		PhoneBoundAt:  &now,
	})

	return ah, adm, db, cfg
}

func TestTurnstileConfigAndSendCodeAuthGuard(t *testing.T) {
	ah, adm, db, cfg := setupTurnstileHandlerTestEnv(t)

	// 1. 管理员开启 smart 模式（使用官方 Dummy 密钥）
	putReq := httptest.NewRequest(http.MethodPut, "/api/admin/system-settings", strings.NewReader(`{
		"turnstile_mode": "smart",
		"turnstile_appearance": "interaction-only",
		"turnstile_site_key": "1x00000000000000000000AA",
		"turnstile_secret_key": "1x0000000000000000000000000000000AA"
	}`))
	putReq.Header.Set("Content-Type", "application/json")
	wPut := httptest.NewRecorder()
	adm.UpdateSystemSettings(wPut, putReq)
	if wPut.Code != http.StatusOK {
		t.Fatalf("保存 Turnstile 设置失败: %d %s", wPut.Code, wPut.Body.String())
	}

	var stored database.SystemSetting
	db.First(&stored, "key = ?", service.SettingTurnstileSecretKey)
	if !service.IsEncryptedSecret(stored.Value) {
		t.Fatalf("turnstile_secret_key 应以 ENC: 密文存储，实际 %q", stored.Value)
	}
	if got := service.DecryptSecretWithKey(cfg.EncryptionKey, stored.Value); got != "1x0000000000000000000000000000000AA" {
		t.Fatalf("解密 turnstile_secret_key 不符: %q", got)
	}

	// 2. 公开查询 /api/auth/captcha-config 不得包含 secret
	wCfg := httptest.NewRecorder()
	ah.GetCaptchaConfig(wCfg, httptest.NewRequest(http.MethodGet, "/api/auth/captcha-config", nil))
	if wCfg.Code != http.StatusOK {
		t.Fatalf("captcha-config 返回非 200: %d", wCfg.Code)
	}
	if strings.Contains(wCfg.Body.String(), "00000000000000000000000AA") {
		t.Fatalf("公开接口绝不得泄露 secret: %s", wCfg.Body.String())
	}
	var pubCfg service.PublicTurnstileConfig
	if err := json.Unmarshal(wCfg.Body.Bytes(), &pubCfg); err != nil {
		t.Fatalf("解析 captcha-config 失败: %v", err)
	}
	if !pubCfg.Enabled || pubCfg.Mode != service.TurnstileModeSmart || pubCfg.SiteKey != "1x00000000000000000000AA" {
		t.Fatalf("公开配置不符合预期: %+v", pubCfg)
	}

	// 3. 未登录请求 phone_bind 类型必须被 401 拒绝（封堵借绑定类型盗刷短信）
	bindBody, _ := json.Marshal(map[string]string{
		"target": "13800138000",
		"type":   "phone_bind",
	})
	wBindUnauth := httptest.NewRecorder()
	ah.SendCode(wBindUnauth, httptest.NewRequest(http.MethodPost, "/api/auth/send-code", bytes.NewReader(bindBody)))
	if wBindUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("未登录请求 phone_bind 期望 401，实际 %d: %s", wBindUnauth.Code, wBindUnauth.Body.String())
	}

	// 4. 已登录用户请求 phone_bind 允许免 Turnstile 正常发送
	var alice database.User
	db.First(&alice, "id = ?", "user-alice")
	authReq := httptest.NewRequest(http.MethodPost, "/api/auth/send-code", bytes.NewReader(bindBody))
	authReq = authReq.WithContext(context.WithValue(authReq.Context(), middleware.UserContextKey, &alice))
	wBindAuth := httptest.NewRecorder()
	ah.SendCode(wBindAuth, authReq)
	if wBindAuth.Code != http.StatusOK {
		t.Fatalf("已登录请求 phone_bind 期望 200，实际 %d: %s", wBindAuth.Code, wBindAuth.Body.String())
	}

	// 5. 未登录请求 sms_login 与 /register 未携带 turnstile_token 必须返回 403 CAPTCHA_REQUIRED
	smsLoginBody, _ := json.Marshal(map[string]string{
		"target":     "18179870149",
		"type":       "sms_login",
		"identifier": "alice",
	})
	wSmsNoTok := httptest.NewRecorder()
	ah.SendCode(wSmsNoTok, httptest.NewRequest(http.MethodPost, "/api/auth/send-code", bytes.NewReader(smsLoginBody)))
	if wSmsNoTok.Code != http.StatusForbidden || !strings.Contains(wSmsNoTok.Body.String(), "CAPTCHA_REQUIRED") {
		t.Fatalf("未带 token 发送 sms_login 期望 403 CAPTCHA_REQUIRED，实际 %d: %s", wSmsNoTok.Code, wSmsNoTok.Body.String())
	}

	regBody, _ := json.Marshal(map[string]string{
		"username": "newbotuser",
		"password": "StrongPassword123!",
	})
	wRegNoTok := httptest.NewRecorder()
	ah.Register(wRegNoTok, httptest.NewRequest(http.MethodPost, "/api/auth/register", bytes.NewReader(regBody)))
	if wRegNoTok.Code != http.StatusForbidden || !strings.Contains(wRegNoTok.Body.String(), "CAPTCHA_REQUIRED") {
		t.Fatalf("未带 token 注册期望 403 CAPTCHA_REQUIRED，实际 %d: %s", wRegNoTok.Code, wRegNoTok.Body.String())
	}
}

func TestTurnstileSmartMode_LoginEscalation(t *testing.T) {
	ah, _, db, _ := setupTurnstileHandlerTestEnv(t)

	db.Create(&database.SystemSetting{Key: service.SettingTurnstileMode, Value: service.TurnstileModeSmart})
	db.Create(&database.SystemSetting{Key: service.SettingTurnstileSiteKey, Value: "1x00000000000000000000AA"})
	db.Create(&database.SystemSetting{Key: service.SettingTurnstileSecretKey, Value: "1x0000000000000000000000000000000AA"})

	// 第 1 次错误密码：不要求 captcha，返回 401 且 captcha_required=false
	wrongBody := `{"email":"alice","password":"wrong"}`
	req1 := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(wrongBody))
	req1.RemoteAddr = "192.0.2.10:1234"
	w1 := httptest.NewRecorder()
	ah.Login(w1, req1)
	if w1.Code != http.StatusUnauthorized {
		t.Fatalf("第 1 次错密期望 401，实际 %d: %s", w1.Code, w1.Body.String())
	}
	if strings.Contains(w1.Body.String(), `"captcha_required":true`) {
		t.Fatalf("第 1 次错密不应立即触发 captcha: %s", w1.Body.String())
	}

	// 第 2 次错误密码：返回 401 且 captcha_required=true（提示前端展开 Turnstile）
	req2 := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(wrongBody))
	req2.RemoteAddr = "192.0.2.10:1234"
	w2 := httptest.NewRecorder()
	ah.Login(w2, req2)
	if w2.Code != http.StatusUnauthorized {
		t.Fatalf("第 2 次错密期望 401，实际 %d: %s", w2.Code, w2.Body.String())
	}
	if !strings.Contains(w2.Body.String(), `"captcha_required":true`) {
		t.Fatalf("第 2 次错密应返回 captcha_required=true，实际: %s", w2.Body.String())
	}

	// 第 3 次不带 token 登录：直接被 403 CAPTCHA_REQUIRED 拦截
	req3 := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(wrongBody))
	req3.RemoteAddr = "192.0.2.10:1234"
	w3 := httptest.NewRecorder()
	ah.Login(w3, req3)
	if w3.Code != http.StatusForbidden || !strings.Contains(w3.Body.String(), "CAPTCHA_REQUIRED") {
		t.Fatalf("第 3 次未带 token 登录期望 403 CAPTCHA_REQUIRED，实际 %d: %s", w3.Code, w3.Body.String())
	}
}
