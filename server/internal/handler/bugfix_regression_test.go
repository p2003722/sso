package handler

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"
	"github.com/pquerna/otp/totp"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func setupRegressionEnv(t *testing.T) (*gorm.DB, *config.Config, *service.OAuthService, *service.TokenService, *service.AuthService, *service.AgentService) {
	t.Helper()
	dbFile := filepath.Join(t.TempDir(), "regression.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("打开测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	sqlDB, err := database.GetSQLDB(db)
	if err != nil {
		t.Fatalf("获取 sql.DB 失败: %v", err)
	}
	if _, err := database.RunMigrations(sqlDB); err != nil {
		t.Fatalf("执行迁移失败: %v", err)
	}

	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("生成测试 RSA 密钥失败: %v", err)
	}
	encKey := make([]byte, 32)
	_, _ = rand.Read(encKey)

	cfg := &config.Config{
		AppEnv:        "production",
		FrontendURL:   "https://sso.example.com",
		JWTPrivateKey: priv,
		JWTPublicKey:  &priv.PublicKey,
		JWTKeyID:      "test-kid",
		JWTExpiry:     15 * time.Minute,
		SessionExpiry: time.Hour,
		EncryptionKey: encKey,
	}
	_ = db.Create(&database.SystemSetting{Key: "frontend_url", Value: cfg.FrontendURL}).Error

	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, cfg.SessionExpiry, ipSvc)
	oauthSvc := service.NewOAuthService(db)
	tokenSvc := service.NewTokenService(db, cfg)
	agentSvc := service.NewAgentService(db, cfg)
	return db, cfg, oauthSvc, tokenSvc, authSvc, agentSvc
}

// 回归验证 P0-1：删除应用后，旧 refresh_token 绝不可刷新或退化为无 aud 第一方超管令牌。
func TestRegression_DeleteAppRevokesRefreshTokenAndBlocksRefresh(t *testing.T) {
	db, cfg, oauthSvc, tokenSvc, authSvc, _ := setupRegressionEnv(t)
	admin := &database.User{
		ID: uuid.New().String(), Username: "admin_reg", Email: "admin_reg@example.com",
		Role: "admin", IsActive: true,
	}
	if err := db.Create(admin).Error; err != nil {
		t.Fatal(err)
	}
	app, _, err := oauthSvc.CreateApplication("测试第三方应用", []string{"https://app.example.com/cb"}, []string{"openid", "profile"}, false, "", "", "", false, false, "universal", false)
	if err != nil {
		t.Fatal(err)
	}
	sess := &database.Session{
		ID: uuid.New().String(), UserID: admin.ID, TokenHash: uuid.New().String(),
		SessionType: service.SessionTypePortal, ExpiresAt: time.Now().Add(time.Hour),
	}
	if err := db.Create(sess).Error; err != nil {
		t.Fatal(err)
	}
	rawRT, err := tokenSvc.GenerateRefreshTokenWithSessionAndScope(admin, app.ID, sess.ID, "openid profile")
	if err != nil {
		t.Fatal(err)
	}

	// 删除应用应级联吊销关联 refresh_token
	if err := oauthSvc.DeleteApplication(app.ID); err != nil {
		t.Fatalf("删除应用失败: %v", err)
	}

	// 服务层拒绝刷新
	if _, _, _, rerr := tokenSvc.RefreshAccessTokenWithScope(rawRT, ""); rerr == nil {
		t.Fatal("删除应用后旧 refresh_token 刷新必须失败")
	}

	// 即使手动恢复 is_revoked=false 模拟存量孤儿记录，仍因应用不存在而被拒绝，绝不签出无 aud 令牌
	db.Model(&database.RefreshToken{}).Where("app_id = ?", app.ID).Update("is_revoked", false)
	if _, _, _, rerr := tokenSvc.RefreshAccessTokenWithScope(rawRT, ""); rerr == nil {
		t.Fatal("孤儿 refresh_token 在应用不存在时必须拒绝刷新")
	}

	oh := NewOAuthHandler(oauthSvc, tokenSvc, authSvc, db, cfg)
	form := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {rawRT}}
	req := httptest.NewRequest(http.MethodPost, "/api/oauth/token", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	w := httptest.NewRecorder()
	oh.Token(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("期望 /api/oauth/token 返回 400 拒绝孤儿 refresh_token，实际 %d: %s", w.Code, w.Body.String())
	}
}

// 回归验证 P0-2：Passkey Cookie 必须经过 HMAC 签名、绑定 purpose/user、禁止重放，并支持持久化 SignCount。
func TestRegression_PasskeySignedCookieAndSignCount(t *testing.T) {
	h, db := setupPasskeyHandlerTestEnv(t)
	h.cfg.EncryptionKey = bytes.Repeat([]byte{0x42}, 32)
	sess := &webauthn.SessionData{Challenge: "chal-123"}

	// 1. 裸 Base64 未签名 Cookie 必须被拒绝
	rawBytes, _ := json.Marshal(sess)
	forgedReq := httptest.NewRequest(http.MethodPost, "https://sso.example.com/api/auth/passkey/register/confirm", nil)
	forgedReq.AddCookie(&http.Cookie{Name: "passkey_reg_session", Value: base64.URLEncoding.EncodeToString(rawBytes)})
	if _, err := h.getSessionDataCookie(forgedReq, "passkey_reg_session", "register", "user-1"); err == nil {
		t.Fatal("未签名的伪造 Passkey Cookie 必须被拒绝")
	}

	// 2. 签名 Cookie 绑定 purpose 与 user_id：串用拒绝，正确消费 1 次后重放拒绝
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "https://sso.example.com/api/auth/passkey/register/init", nil)
	req.Host = "sso.example.com"
	if err := h.setSessionDataCookie(w, req, "passkey_reg_session", "register", "user-1", sess); err != nil {
		t.Fatal(err)
	}
	cookie := w.Result().Cookies()[0]

	wrongPurposeReq := httptest.NewRequest(http.MethodPost, "https://sso.example.com/", nil)
	wrongPurposeReq.AddCookie(cookie)
	if _, err := h.getSessionDataCookie(wrongPurposeReq, "passkey_reg_session", "login", ""); err == nil {
		t.Fatal("跨 purpose 串用 Passkey Cookie 必须被拒绝")
	}

	wrongUserReq := httptest.NewRequest(http.MethodPost, "https://sso.example.com/", nil)
	wrongUserReq.AddCookie(cookie)
	if _, err := h.getSessionDataCookie(wrongUserReq, "passkey_reg_session", "register", "user-2"); err == nil {
		t.Fatal("跨用户串用 Passkey Cookie 必须被拒绝")
	}

	okReq := httptest.NewRequest(http.MethodPost, "https://sso.example.com/", nil)
	okReq.AddCookie(cookie)
	if _, err := h.getSessionDataCookie(okReq, "passkey_reg_session", "register", "user-1"); err != nil {
		t.Fatalf("合法 Passkey Cookie 首次消费应成功: %v", err)
	}
	if _, err := h.getSessionDataCookie(okReq, "passkey_reg_session", "register", "user-1"); err == nil {
		t.Fatal("同一 Passkey Cookie 第二次重放必须被拒绝")
	}

	// 3. UpdatePasskeyCredential 应持久化递增后的 SignCount
	u := &database.User{ID: uuid.New().String(), Username: "pk_u", Email: "pk_u@example.com", IsActive: true}
	_ = db.Create(u).Error
	cred := &webauthn.Credential{ID: []byte("cred-raw-1"), Authenticator: webauthn.Authenticator{SignCount: 1}}
	if err := h.passkeyService.AddPasskey(context.Background(), u.ID, "测试钥匙", cred); err != nil {
		t.Fatal(err)
	}
	cred.Authenticator.SignCount = 9
	if err := h.passkeyService.UpdatePasskeyCredential(context.Background(), u.ID, cred); err != nil {
		t.Fatal(err)
	}
	creds, err := h.passkeyService.GetUserCredentials(context.Background(), u.ID)
	if err != nil || len(creds) != 1 || creds[0].Authenticator.SignCount != 9 {
		t.Fatalf("SignCount 持久化失败: err=%v creds=%+v", err, creds)
	}
}

type deadlineFlusherRecorder struct {
	*httptest.ResponseRecorder
	flushed       bool
	readDeadline  time.Time
	writeDeadline time.Time
}

func (d *deadlineFlusherRecorder) Flush() { d.flushed = true }
func (d *deadlineFlusherRecorder) SetReadDeadline(t time.Time) error {
	d.readDeadline = t
	return nil
}
func (d *deadlineFlusherRecorder) SetWriteDeadline(t time.Time) error {
	d.writeDeadline = t
	return nil
}

// 回归验证 P0-3：MetricsCollector.Middleware 必须透传 Flush 与 SetReadDeadline。
func TestRegression_MetricsMiddlewarePreservesFlusherAndUnwrap(t *testing.T) {
	mc := NewMetricsCollector(nil)
	base := &deadlineFlusherRecorder{ResponseRecorder: httptest.NewRecorder()}
	req := httptest.NewRequest(http.MethodGet, "/api/admin/ai/chat", nil)

	var flushErr, rdErr error
	h := mc.Middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		rc := http.NewResponseController(w)
		rdErr = rc.SetReadDeadline(time.Now().Add(time.Minute))
		flushErr = rc.Flush()
		_, _ = w.Write([]byte("data: ok\n\n"))
	}))
	h.ServeHTTP(base, req)

	if rdErr != nil {
		t.Fatalf("SetReadDeadline 穿透失败: %v", rdErr)
	}
	if flushErr != nil || !base.flushed {
		t.Fatalf("Flush 穿透失败: err=%v flushed=%v", flushErr, base.flushed)
	}
}

// 回归验证 P0-4：Device Token 必须验证调用方客户端归属；Delegation 轮询防先消费后鉴权；CreateDelegation 防枚举。
func TestRegression_AgentClientBindingAndDelegationIsolation(t *testing.T) {
	db, cfg, oauthSvc, tokenSvc, authSvc, agentSvc := setupRegressionEnv(t)
	appA, secretA, err := oauthSvc.CreateApplication("应用A", []string{"https://a.example.com/cb"}, []string{"openid", "profile"}, true, "", "", "", false, false, "universal", false)
	if err != nil {
		t.Fatal(err)
	}
	appB, secretB, err := oauthSvc.CreateApplication("应用B", []string{"https://b.example.com/cb"}, []string{"openid", "profile"}, true, "", "", "", false, false, "universal", false)
	if err != nil {
		t.Fatal(err)
	}
	user := &database.User{ID: uuid.New().String(), Username: "agent_target", Email: "target@example.com", IsActive: true}
	_ = db.Create(user).Error
	sess := &database.Session{ID: uuid.New().String(), UserID: user.ID, TokenHash: uuid.New().String(), ExpiresAt: time.Now().Add(time.Hour)}
	_ = db.Create(sess).Error

	ah := NewAgentHandler(agentSvc, oauthSvc, tokenSvc, authSvc, nil, nil, db, cfg)

	// 1. Device Flow 必须验证 client_id/client_secret 且匹配设备码归属
	dcResp, _ := agentSvc.CreateDeviceCode(appA, "openid", cfg.FrontendURL, "")
	_ = agentSvc.ApproveDeviceCode(dcResp.UserCode, user.ID, sess.ID)

	noClientReq := httptest.NewRequest(http.MethodPost, "/api/oauth/token", strings.NewReader(url.Values{"device_code": {dcResp.DeviceCode}}.Encode()))
	noClientReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	noClientW := httptest.NewRecorder()
	ah.HandleDeviceTokenGrant(noClientW, noClientReq)
	if noClientW.Code != http.StatusUnauthorized {
		t.Fatalf("未认证客户端调 Device Token 期望 401，实际 %d", noClientW.Code)
	}

	wrongClientReq := httptest.NewRequest(http.MethodPost, "/api/oauth/token", strings.NewReader(url.Values{
		"device_code":   {dcResp.DeviceCode},
		"client_id":     {appB.ClientID},
		"client_secret": {secretB},
	}.Encode()))
	wrongClientReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	wrongClientW := httptest.NewRecorder()
	ah.HandleDeviceTokenGrant(wrongClientW, wrongClientReq)
	if wrongClientW.Code != http.StatusBadRequest {
		t.Fatalf("他方应用 B 冒领应用 A 设备码期望 400，实际 %d", wrongClientW.Code)
	}

	// 应用 A 随后仍能正常领取（未被 B 消费）
	rightClientReq := httptest.NewRequest(http.MethodPost, "/api/oauth/token", strings.NewReader(url.Values{
		"device_code":   {dcResp.DeviceCode},
		"client_id":     {appA.ClientID},
		"client_secret": {secretA},
	}.Encode()))
	rightClientReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rightClientW := httptest.NewRecorder()
	ah.HandleDeviceTokenGrant(rightClientW, rightClientReq)
	if rightClientW.Code != http.StatusOK {
		t.Fatalf("应用 A 正常领取设备令牌失败: %d %s", rightClientW.Code, rightClientW.Body.String())
	}

	// 2. Delegation：应用 B 越权轮询应用 A 的委托单时必须返回 403 且绝不置为 consumed
	d, confirmCode, err := agentSvc.CreateDelegationRequest(appA, user.ID, user.Email, "", "测试操作", "openid")
	if err != nil {
		t.Fatal(err)
	}
	if err := agentSvc.ConfirmDelegation(d.ID, user.ID, confirmCode); err != nil {
		t.Fatal(err)
	}
	pollBBody, _ := json.Marshal(map[string]string{"delegation_id": d.ID})
	pollBReq := httptest.NewRequest(http.MethodPost, "/api/agent-auth/poll", bytes.NewReader(pollBBody))
	pollBReq.SetBasicAuth(appB.ClientID, secretB)
	pollBReq.Header.Set("Content-Type", "application/json")
	pollBW := httptest.NewRecorder()
	ah.PollDelegation(pollBW, pollBReq)
	if pollBW.Code != http.StatusForbidden {
		t.Fatalf("应用 B 越权轮询期望 403，实际 %d", pollBW.Code)
	}

	pollAReq := httptest.NewRequest(http.MethodPost, "/api/agent-auth/poll", bytes.NewReader(pollBBody))
	pollAReq.SetBasicAuth(appA.ClientID, secretA)
	pollAReq.Header.Set("Content-Type", "application/json")
	pollAW := httptest.NewRecorder()
	ah.PollDelegation(pollAW, pollAReq)
	if pollAW.Code != http.StatusOK {
		t.Fatalf("应用 A 正常领取委托令牌失败（可能已被 B 错误消费）: %d %s", pollAW.Code, pollAW.Body.String())
	}

	// 3. CreateDelegation 对不存在目标返回统一 invalid_target
	missingBody, _ := json.Marshal(map[string]string{"target_email": "nobody@example.com", "action": "test"})
	missingReq := httptest.NewRequest(http.MethodPost, "/api/agent-auth/request", bytes.NewReader(missingBody))
	missingReq.SetBasicAuth(appA.ClientID, secretA)
	missingReq.Header.Set("Content-Type", "application/json")
	missingW := httptest.NewRecorder()
	ah.CreateDelegation(missingW, missingReq)
	if missingW.Code != http.StatusBadRequest || !strings.Contains(missingW.Body.String(), "invalid_target") {
		t.Fatalf("不存在用户应返回统一 400 invalid_target 防枚举，实际 %d %s", missingW.Code, missingW.Body.String())
	}
}

// 回归验证 P0-5 与 P1 工具函数：默认 Logo/Favicon、掩码判定、URL 校验、动态注册 scope 白名单。
func TestRegression_BrandingMasksAndAppURLs(t *testing.T) {
	b := service.ResolveEnvBranding(&config.Config{})
	if b.LogoURL != "/logo.svg" || b.FaviconURL != "/favicon.svg" {
		t.Fatalf("默认品牌资源路径应为 /logo.svg 和 /favicon.svg，实际 logo=%q favicon=%q", b.LogoURL, b.FaviconURL)
	}

	if !IsMaskedSecretPlaceholder("****") || !IsMaskedSecretPlaceholder(MaskSecret("abcdefghijklmno")) {
		t.Fatal("MaskSecret 生成的占位符必须被识别")
	}
	if IsMaskedSecretPlaceholder("MyP*ssword123!") || IsMaskedSecretPlaceholder("sk*abc99") {
		t.Fatal("包含单个 '*' 的真实密码/密钥不得被误判为掩码")
	}

	if _, err := service.ValidateAppWebURL("javascript:alert(1)", "homepage_url"); err == nil {
		t.Fatal("javascript: 协议必须被拦截")
	}
	if _, err := service.ValidateAppLogoURL("data:image/svg+xml;base64,PHN2Zz4="); err == nil {
		t.Fatal("data: 协议 logo_url 必须被拦截")
	}
	if got, err := service.ValidateAppLogoURL("/uploads/logo_1.png"); err != nil || got != "/uploads/logo_1.png" {
		t.Fatalf("合法 /uploads/ logo 应放行，实际 %q err=%v", got, err)
	}
}

// 回归验证：冷静期 + TOTP 2FA 账号恢复闭环。
// 仅持密码触发 2FA 时绝不能提前清除 deletion_scheduled_at；通过 2FA 验证后必须同步清除并签发有效会话。
func TestRegression_RecoverAccountWith2FAGracePeriodClosure(t *testing.T) {
	db, _, _, _, authSvc, _ := setupRegressionEnv(t)

	pw := "StrongP@ss123!"
	hash, err := bcrypt.GenerateFromPassword([]byte(pw), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	totpKey, err := totp.Generate(totp.GenerateOpts{Issuer: "SSO", AccountName: "recover@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	scheduled := time.Now().Add(7 * 24 * time.Hour)
	u := &database.User{
		ID:                  uuid.New().String(),
		Username:            "recover_2fa_user",
		Email:               "recover@example.com",
		PasswordHash:        string(hash),
		IsActive:            true,
		TwoFactorEnabled:    true,
		TwoFactorSecret:     totpKey.Secret(),
		DeletionScheduledAt: &scheduled,
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatal(err)
	}

	// 1. 仅提交密码发起恢复：应要求 2FA 且 DB 中 deletion_scheduled_at 仍非空
	_, _, rerr := authSvc.RecoverAccount(u.ID, pw, "203.0.113.10", "test-ua", "dev-1")
	var tfErr *service.TwoFactorError
	if !errors.As(rerr, &tfErr) || tfErr.Type != "verify" {
		t.Fatalf("期望返回 TwoFactorError(verify)，实际: %v", rerr)
	}
	var afterPw database.User
	if err := db.First(&afterPw, "id = ?", u.ID).Error; err != nil {
		t.Fatal(err)
	}
	if afterPw.DeletionScheduledAt == nil {
		t.Fatal("未通过 2FA 前严禁清除 deletion_scheduled_at")
	}

	// 2. 通过 TOTP 2FA 验证后，deletion_scheduled_at 应被清除且会话有效
	code, err := totp.GenerateCode(totpKey.Secret(), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	recoveredUser, sess, verr := authSvc.VerifyTwoFactorCode(u.ID, "totp", code, tfErr.TempToken, "203.0.113.10", "test-ua", "dev-1")
	if verr != nil {
		t.Fatalf("VerifyTwoFactorCode 失败: %v", verr)
	}
	if recoveredUser.DeletionScheduledAt != nil || sess == nil {
		t.Fatalf("2FA 通过后应清除冷静期并返回会话，user=%v sess=%v", recoveredUser.DeletionScheduledAt, sess)
	}
	var after2FA database.User
	if err := db.First(&after2FA, "id = ?", u.ID).Error; err != nil {
		t.Fatal(err)
	}
	if after2FA.DeletionScheduledAt != nil {
		t.Fatal("数据库中 deletion_scheduled_at 未清除")
	}
}
