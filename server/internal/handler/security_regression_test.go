package handler

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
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
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func setupSecurityRegressionEnv(t *testing.T) (*gorm.DB, *config.Config, *service.AuthService, *service.TokenService, *service.UserService, *service.OAuthService, *AuthHandler, *middleware.AuthMiddleware) {
	t.Helper()
	dbFile := filepath.Join(t.TempDir(), "sec_reg.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("打开测试库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	if err := db.AutoMigrate(
		&database.User{},
		&database.Session{},
		&database.SessionIPHistory{},
		&database.SessionClient{},
		&database.RefreshToken{},
		&database.Application{},
		&database.Consent{},
		&database.SystemSetting{},
		&database.AuditLog{},
		&database.VerificationCode{},
		&database.UserPasskey{},
		&database.UserIdentity{},
	); err != nil {
		t.Fatalf("迁移失败: %v", err)
	}

	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("生成 RSA 密钥失败: %v", err)
	}
	cfg := &config.Config{
		JWTPrivateKey: priv,
		JWTPublicKey:  &priv.PublicKey,
		JWTKeyID:      "kid-sec-reg",
		JWTExpiry:     time.Hour,
		SessionExpiry: 24 * time.Hour,
		FrontendURL:   "https://sso.example.com",
	}
	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, cfg.SessionExpiry, ipSvc)
	tokenSvc := service.NewTokenService(db, cfg)
	userSvc := service.NewUserService(db, ipSvc)
	userSvc.SetOnSessionsRevoked(tokenSvc.TriggerBackchannelLogout)
	oauthSvc := service.NewOAuthService(db)
	emailSvc := service.NewEmailService(db, config.SMTPConfig{})
	smsSvc := service.NewSMSService(db, config.SMSConfig{})
	authH := NewAuthHandler(authSvc, tokenSvc, emailSvc, smsSvc, db, cfg)
	authMW := middleware.NewAuthMiddleware(authSvc, tokenSvc, db)
	return db, cfg, authSvc, tokenSvc, userSvc, oauthSvc, authH, authMW
}

func TestSecurityRegression_2FAUnauthAndPurposeIsolation(t *testing.T) {
	db, _, authSvc, _, _, _, authH, _ := setupSecurityRegressionEnv(t)
	hash, _ := bcrypt.GenerateFromPassword([]byte("Passw0rd!234"), bcrypt.MinCost)
	u := &database.User{
		ID:               uuid.New().String(),
		Username:         "victim_2fa",
		Email:            "victim@example.com",
		EmailVerified:    true,
		PasswordHash:     string(hash),
		Role:             "user",
		IsActive:         true,
		TwoFactorEnabled: true,
		TwoFactorMode:    "strict",
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建用户失败: %v", err)
	}

	// P0-1：未登录且无 temp_token 调用 setup-init / setup-confirm 必须被 401 拒绝
	initBody, _ := json.Marshal(map[string]string{"user_id": u.ID})
	wInit := httptest.NewRecorder()
	authH.Init2FASetup(wInit, httptest.NewRequest(http.MethodPost, "/api/auth/2fa/setup-init", bytes.NewReader(initBody)))
	if wInit.Code != http.StatusUnauthorized {
		t.Fatalf("未登录调用 Init2FASetup 期望 401，实际 %d: %s", wInit.Code, wInit.Body.String())
	}

	confirmBody, _ := json.Marshal(map[string]string{"user_id": u.ID, "code": "123456"})
	wConfirm := httptest.NewRecorder()
	authH.Confirm2FASetup(wConfirm, httptest.NewRequest(http.MethodPost, "/api/auth/2fa/setup-confirm", bytes.NewReader(confirmBody)))
	if wConfirm.Code != http.StatusUnauthorized {
		t.Fatalf("未登录调用 Confirm2FASetup 期望 401，实际 %d: %s", wConfirm.Code, wConfirm.Body.String())
	}

	// P0-2：登录获得 verify 用途的 temp_token 后，不得用于 enable / setup-init / setup-confirm/phone
	deviceID := "dev-p02"
	signedDev := authSvc.SignDeviceID(deviceID)
	_, _, loginErr := authSvc.Login("victim_2fa", "Passw0rd!234", "127.0.0.1", "TestUA", deviceID)
	var tfErr *service.TwoFactorError
	if !errors.As(loginErr, &tfErr) || tfErr.Type != "verify" {
		t.Fatalf("期望返回 verify 类型 TwoFactorError，实际 %v", loginErr)
	}

	enBody, _ := json.Marshal(map[string]string{"user_id": u.ID, "temp_token": tfErr.TempToken})
	enReq := httptest.NewRequest(http.MethodPost, "/api/auth/2fa/enable", bytes.NewReader(enBody))
	enReq.AddCookie(&http.Cookie{Name: "device_id", Value: signedDev})
	wEn := httptest.NewRecorder()
	authH.Enable2FA(wEn, enReq)
	if wEn.Code != http.StatusUnauthorized {
		t.Fatalf("持 verify temp_token 调用 Enable2FA 期望 401，实际 %d: %s", wEn.Code, wEn.Body.String())
	}

	siReq := httptest.NewRequest(http.MethodPost, "/api/auth/2fa/setup-init", bytes.NewReader(enBody))
	siReq.AddCookie(&http.Cookie{Name: "device_id", Value: signedDev})
	wSI := httptest.NewRecorder()
	authH.Init2FASetup(wSI, siReq)
	if wSI.Code != http.StatusUnauthorized {
		t.Fatalf("持 verify temp_token 调用 Init2FASetup 期望 401，实际 %d: %s", wSI.Code, wSI.Body.String())
	}

	phBody, _ := json.Marshal(map[string]string{"user_id": u.ID, "temp_token": tfErr.TempToken, "phone": "13800138000", "code": "123456"})
	phReq := httptest.NewRequest(http.MethodPost, "/api/auth/2fa/setup-confirm/phone", bytes.NewReader(phBody))
	phReq.AddCookie(&http.Cookie{Name: "device_id", Value: signedDev})
	wPH := httptest.NewRecorder()
	authH.ConfirmPhone2FASetup(wPH, phReq)
	if wPH.Code != http.StatusUnauthorized {
		t.Fatalf("持 verify temp_token 调用 ConfirmPhone2FASetup 期望 401，实际 %d: %s", wPH.Code, wPH.Body.String())
	}
}

func TestSecurityRegression_TokenIsolationAndDisabledUser(t *testing.T) {
	db, _, authSvc, tokenSvc, userSvc, _, _, authMW := setupSecurityRegressionEnv(t)
	admin := &database.User{
		ID:       uuid.New().String(),
		Username: "admin_reg",
		Email:    "admin_reg@example.com",
		Role:     "admin",
		IsActive: true,
	}
	if err := db.Create(admin).Error; err != nil {
		t.Fatalf("创建管理员失败: %v", err)
	}
	sess, err := authSvc.CreateSessionWithOptions(admin.ID, "127.0.0.1", "TestUA", "dev-admin", service.SessionCreateOptions{SessionType: service.SessionTypePortal})
	if err != nil {
		t.Fatalf("创建会话失败: %v", err)
	}

	r := chi.NewRouter()
	okHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	r.With(authMW.Authenticate, authMW.AdminOnly).Get("/api/admin/users", okHandler)
	r.With(authMW.Authenticate, authMW.FirstPartyOnly).Post("/api/user/password", okHandler)
	r.With(authMW.Authenticate).Get("/api/oauth/userinfo", okHandler)
	r.With(authMW.Authenticate).Get("/api/user/profile", okHandler)

	// 第三方 aud 令牌
	oauthAT, err := tokenSvc.GenerateAccessToken(admin, sess.ID, "third-party-client")
	if err != nil {
		t.Fatalf("签发 OAuth AT 失败: %v", err)
	}
	// Agent act 令牌
	agentAT, _, err := tokenSvc.GenerateAgentAccessToken(service.AgentTokenOptions{
		User:      admin,
		SessionID: sess.ID,
		Audience:  "agent-client",
		Scope:     "openid",
		Act:       &service.ActorClaim{Sub: "agent-client", ClientID: "agent-client", Type: "agent"},
	})
	if err != nil {
		t.Fatalf("签发 Agent AT 失败: %v", err)
	}
	// OIDC ID Token
	idTok, err := tokenSvc.GenerateIDToken(admin, "third-party-client", sess.ID, "n1")
	if err != nil {
		t.Fatalf("签发 ID Token 失败: %v", err)
	}

	check := func(method, path, bearer string, want int) {
		req := httptest.NewRequest(method, path, nil)
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s 期望 %d，实际 %d: %s", method, path, want, w.Code, w.Body.String())
		}
	}

	// P0-3 隔离检查
	check(http.MethodGet, "/api/admin/users", oauthAT, http.StatusForbidden)
	check(http.MethodPost, "/api/user/password", oauthAT, http.StatusForbidden)
	check(http.MethodGet, "/api/admin/users", agentAT, http.StatusForbidden)
	check(http.MethodPost, "/api/user/password", agentAT, http.StatusForbidden)
	check(http.MethodGet, "/api/oauth/userinfo", idTok, http.StatusUnauthorized)
	check(http.MethodGet, "/api/admin/users", idTok, http.StatusUnauthorized)
	// 合法 OAuth AT 仍可调用 userinfo / profile
	check(http.MethodGet, "/api/oauth/userinfo", oauthAT, http.StatusOK)
	check(http.MethodGet, "/api/user/profile", oauthAT, http.StatusOK)

	// 第一方无 aud JWT 正常通过
	firstPartyAT, _ := tokenSvc.GenerateAccessToken(admin, sess.ID, "")
	check(http.MethodGet, "/api/admin/users", firstPartyAT, http.StatusOK)

	// P0-4 禁用用户后原有 Cookie 与 JWT 立即返回 401
	if err := userSvc.SetUserStatus(admin.ID, false); err != nil {
		t.Fatalf("禁用用户失败: %v", err)
	}
	check(http.MethodGet, "/api/admin/users", firstPartyAT, http.StatusUnauthorized)
	cookieReq := httptest.NewRequest(http.MethodGet, "/api/user/profile", nil)
	cookieReq.AddCookie(&http.Cookie{Name: "sso_session", Value: sess.RawToken})
	cookieW := httptest.NewRecorder()
	r.ServeHTTP(cookieW, cookieReq)
	if cookieW.Code != http.StatusUnauthorized {
		t.Fatalf("禁用用户后原有 sso_session Cookie 期望 401，实际 %d", cookieW.Code)
	}
	// 断言 SameSite 属性为 Lax（通过 context 校验 ClearCookie）
	for _, ck := range cookieW.Result().Cookies() {
		if ck.Name == "sso_session" && ck.SameSite != http.SameSiteLaxMode {
			t.Fatalf("sso_session SameSite 期望 Lax，实际 %v", ck.SameSite)
		}
	}
}

func TestSecurityRegression_CookieCSRFAndRedirectURI(t *testing.T) {
	_, _, _, _, _, oauthSvc, _, _ := setupSecurityRegressionEnv(t)

	// P0-5：CookieCSRFGuard 拦截跨站 Origin 与 text/plain 表单
	guard := middleware.CookieCSRFGuard(func() string { return "https://sso.example.com" }, true)
	h := guard(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	reqCross := httptest.NewRequest(http.MethodPost, "/api/oauth/device/approve", bytes.NewReader([]byte(`{"user_code":"ABCD"}`)))
	reqCross.Header.Set("Content-Type", "application/json")
	reqCross.Header.Set("Origin", "https://evil.example")
	reqCross.AddCookie(&http.Cookie{Name: "sso_session", Value: "sess-tok"})
	wCross := httptest.NewRecorder()
	h.ServeHTTP(wCross, reqCross)
	if wCross.Code != http.StatusForbidden {
		t.Fatalf("跨站 Origin 期望 403，实际 %d", wCross.Code)
	}

	reqPlain := httptest.NewRequest(http.MethodPost, "/api/oauth/device/approve", bytes.NewReader([]byte(`{"user_code":"ABCD"}`)))
	reqPlain.Header.Set("Content-Type", "text/plain")
	reqPlain.Header.Set("Origin", "https://sso.example.com")
	reqPlain.AddCookie(&http.Cookie{Name: "sso_session", Value: "sess-tok"})
	wPlain := httptest.NewRecorder()
	h.ServeHTTP(wPlain, reqPlain)
	if wPlain.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("text/plain 跨站表单期望 415，实际 %d", wPlain.Code)
	}

	// P1-1：ValidateRedirectURI 拦截 http://localhost:@evil.com 与 Lax 模式下的 javascript://
	app := &database.Application{
		RedirectURIs:  `["https://app.example.com/cb"]`,
		IsLaxRedirect: true,
	}
	if oauthSvc.ValidateRedirectURI(app, "http://localhost:@evil.com/cb") {
		t.Fatal("不应允许带 userinfo 的 http://localhost:@evil.com/cb")
	}
	if oauthSvc.ValidateRedirectURI(app, "javascript://app.example.com/%0aalert(1)") {
		t.Fatal("Lax 模式不应允许 javascript:// 伪协议")
	}
	if !oauthSvc.ValidateRedirectURI(app, "https://app.example.com/other/path") {
		t.Fatal("Lax 模式应继续允许同 Host 的 https 回调")
	}

	// 消除未使用导入告警
	_ = context.Background()
}
