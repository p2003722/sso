package handler

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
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
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func setupPasskeyHandlerTestEnv(t *testing.T) (*PasskeyHandler, *gorm.DB) {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "test_passkey_handler.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("开启测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			sqlDB.Close()
		}
	})

	sqlDB, err := database.GetSQLDB(db)
	if err != nil {
		t.Fatalf("获取 sql.DB 失败: %v", err)
	}
	if _, err := database.RunMigrations(sqlDB); err != nil {
		t.Fatalf("执行数据库迁移失败: %v", err)
	}

	cfg := &config.Config{
		SessionExpiry: time.Hour,
		FrontendURL:   "https://sso.example.com",
	}
	if err := db.Create(&database.SystemSetting{Key: "frontend_url", Value: cfg.FrontendURL}).Error; err != nil {
		t.Fatalf("写入 frontend_url 测试配置失败: %v", err)
	}

	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, cfg.SessionExpiry, ipSvc)
	passkeySvc := service.NewPasskeyService(db)
	return NewPasskeyHandler(passkeySvc, authSvc, db, cfg), db
}

func TestPasskeyCookie_SecureFollowsOrigin(t *testing.T) {
	h, _ := setupPasskeyHandlerTestEnv(t)
	sess := &webauthn.SessionData{Challenge: "test-challenge"}

	// 非 localhost 请求（含反向代理场景）必须携带 Secure: true 与 SameSite=Lax
	prodReq := httptest.NewRequest(http.MethodPost, "http://sso.example.com/api/auth/passkey/login/init", nil)
	prodReq.Host = "sso.example.com"
	prodW := httptest.NewRecorder()
	if err := h.setSessionDataCookie(prodW, prodReq, "passkey_auth_session", "login", "", sess); err != nil {
		t.Fatalf("setSessionDataCookie 失败: %v", err)
	}
	cookies := prodW.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].Secure || cookies[0].SameSite != http.SameSiteLaxMode || !cookies[0].HttpOnly {
		t.Fatalf("生产域名 Passkey Cookie 属性不安全: %+v", cookies)
	}

	// 本地 localhost 调试请求允许 Secure: false
	localReq := httptest.NewRequest(http.MethodPost, "http://localhost:3000/api/auth/passkey/login/init", nil)
	localReq.Host = "localhost:3000"
	localW := httptest.NewRecorder()
	if err := h.setSessionDataCookie(localW, localReq, "passkey_auth_session", "login", "", sess); err != nil {
		t.Fatalf("本地 setSessionDataCookie 失败: %v", err)
	}
	localCookies := localW.Result().Cookies()
	if len(localCookies) != 1 || localCookies[0].Secure {
		t.Fatalf("localhost Passkey Cookie 应允许非 Secure 以便本地调试: %+v", localCookies)
	}
}

func TestPasskeyLoginConfirm_UnknownCredentialReturns404(t *testing.T) {
	h, _ := setupPasskeyHandlerTestEnv(t)

	// 1. 先走 LoginInit 获取合法的 passkey_auth_session Cookie 与 challenge
	initReq := httptest.NewRequest(http.MethodPost, "https://sso.example.com/api/auth/passkey/login/init", nil)
	initReq.Host = "sso.example.com"
	initReq.Header.Set("Origin", "https://sso.example.com")
	initW := httptest.NewRecorder()
	h.LoginInit(initW, initReq)
	if initW.Code != http.StatusOK {
		t.Fatalf("LoginInit 失败: %d %s", initW.Code, initW.Body.String())
	}

	var initResp struct {
		PublicKey struct {
			Challenge string `json:"challenge"`
			RPID      string `json:"rpId"`
		} `json:"publicKey"`
	}
	if err := json.Unmarshal(initW.Body.Bytes(), &initResp); err != nil {
		t.Fatalf("解析 LoginInit 响应失败: %v", err)
	}

	var authCookie *http.Cookie
	for _, c := range initW.Result().Cookies() {
		if c.Name == "passkey_auth_session" {
			authCookie = c
		}
	}
	if authCookie == nil {
		t.Fatalf("LoginInit 未写入 passkey_auth_session Cookie")
	}

	// 2. 构造结构合法但数据库不存在该凭证 ID 的 WebAuthn assertion
	clientDataJSON, _ := json.Marshal(map[string]interface{}{
		"type":      string(protocol.AssertCeremony),
		"challenge": initResp.PublicKey.Challenge,
		"origin":    "https://sso.example.com",
	})
	rpHash := sha256.Sum256([]byte(initResp.PublicKey.RPID))
	authData := make([]byte, 37)
	copy(authData[:32], rpHash[:])
	authData[32] = 0x05 // UP + UV

	unknownID := base64.RawURLEncoding.EncodeToString([]byte("missing-credential-id-123456"))
	payload, _ := json.Marshal(map[string]interface{}{
		"id":    unknownID,
		"rawId": unknownID,
		"type":  "public-key",
		"response": map[string]string{
			"clientDataJSON":    base64.RawURLEncoding.EncodeToString(clientDataJSON),
			"authenticatorData": base64.RawURLEncoding.EncodeToString(authData),
			"signature":         base64.RawURLEncoding.EncodeToString([]byte{0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01}),
			"userHandle":        base64.RawURLEncoding.EncodeToString([]byte("nonexistent-user-id")),
		},
	})

	confirmReq := httptest.NewRequest(http.MethodPost, "https://sso.example.com/api/auth/passkey/login/confirm", bytes.NewReader(payload))
	confirmReq.Host = "sso.example.com"
	confirmReq.Header.Set("Origin", "https://sso.example.com")
	confirmReq.Header.Set("Content-Type", "application/json")
	confirmReq.AddCookie(authCookie)

	confirmW := httptest.NewRecorder()
	h.LoginConfirm(confirmW, confirmReq)

	if confirmW.Code != http.StatusNotFound {
		t.Fatalf("不存在的 Passkey 凭证应返回 404 以支持 Signal API，实际 %d: %s", confirmW.Code, confirmW.Body.String())
	}

	var errResp map[string]string
	if err := json.Unmarshal(confirmW.Body.Bytes(), &errResp); err != nil {
		t.Fatalf("响应非 JSON: %v", err)
	}
	if errResp["code"] != "credential_not_found" {
		t.Errorf("期望 code=credential_not_found，实际 %q", errResp["code"])
	}
}

func TestPasskeyRegisterInit_RequiresDiscoverableCredential(t *testing.T) {
	h, db := setupPasskeyHandlerTestEnv(t)

	pwHash, err := bcrypt.GenerateFromPassword([]byte("Passw0rd!234"), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("生成测试密码哈希失败: %v", err)
	}
	user := &database.User{
		ID:           "passkey-reg-test-user",
		Username:     "passkeytester",
		DisplayName:  "Passkey 测试用户",
		PasswordHash: string(pwHash),
		Role:         "user",
		IsActive:     true,
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	req := httptest.NewRequest(
		http.MethodPost,
		"https://sso.example.com/api/user/passkey/register/init",
		bytes.NewReader([]byte(`{"password":"Passw0rd!234"}`)),
	)
	req.Host = "sso.example.com"
	req.Header.Set("Origin", "https://sso.example.com")
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(context.WithValue(req.Context(), middleware.UserContextKey, user))

	w := httptest.NewRecorder()
	h.RegisterInit(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("RegisterInit 期望 200，实际 %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		PublicKey struct {
			AuthenticatorSelection struct {
				RequireResidentKey *bool  `json:"requireResidentKey"`
				ResidentKey        string `json:"residentKey"`
				UserVerification   string `json:"userVerification"`
			} `json:"authenticatorSelection"`
		} `json:"publicKey"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析 RegisterInit 响应失败: %v", err)
	}

	sel := resp.PublicKey.AuthenticatorSelection
	if sel.ResidentKey != string(protocol.ResidentKeyRequirementRequired) {
		t.Errorf("期望 residentKey=required，实际 %q", sel.ResidentKey)
	}
	if sel.RequireResidentKey == nil || !*sel.RequireResidentKey {
		t.Errorf("期望 requireResidentKey=true，实际 %v", sel.RequireResidentKey)
	}
	if sel.UserVerification != string(protocol.VerificationRequired) {
		t.Errorf("期望 userVerification=required，实际 %q", sel.UserVerification)
	}
}
