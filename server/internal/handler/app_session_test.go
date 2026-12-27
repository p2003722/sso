package handler

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"github.com/go-chi/chi/v5"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

type appSessionTestEnv struct {
	db             *gorm.DB
	cfg            *config.Config
	authService    *service.AuthService
	oauthService   *service.OAuthService
	tokenService   *service.TokenService
	sessionService *service.SessionService
	userService    *service.UserService
	authHandler    *AuthHandler
	oauthHandler   *OAuthHandler
	userHandler    *UserHandler
	adminHandler   *AdminHandler
	router         chi.Router
	publicKey      *rsa.PublicKey
}

func setupAppSessionTestEnv(t *testing.T) *appSessionTestEnv {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "app_session_test.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("开启测试 SQLite 数据库失败: %v", err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatalf("获取底层 sql.DB 失败: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	// 真实执行全部嵌入 SQL 迁移（含 v24 add_app_sessions）
	ver, err := database.RunMigrations(sqlDB)
	if err != nil {
		t.Fatalf("执行数据库迁移失败: %v", err)
	}
	if ver < 24 {
		t.Fatalf("期望迁移版本 >= 24，实际为 %d", ver)
	}

	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("生成测试 RS256 密钥对失败: %v", err)
	}

	cfg := &config.Config{
		FrontendURL:   "http://localhost:3000",
		SessionExpiry: 24 * time.Hour,
		JWTExpiry:     1 * time.Hour,
		JWTKeyID:      "test-kid-v1",
		JWTPrivateKey: privKey,
		JWTPublicKey:  &privKey.PublicKey,
		EncryptionKey: []byte("0123456789abcdef0123456789abcdef"),
	}

	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, cfg.SessionExpiry, ipSvc)
	oauthSvc := service.NewOAuthService(db)
	tokenSvc := service.NewTokenService(db, cfg)
	sessSvc := service.NewSessionService(db, cfg.SessionExpiry)
	userSvc := service.NewUserService(db, ipSvc)
	authSvc.SetOnSessionsRevoked(tokenSvc.TriggerBackchannelLogout)

	authHandler := NewAuthHandler(authSvc, tokenSvc, nil, nil, db, cfg)
	oauthHandler := NewOAuthHandler(oauthSvc, tokenSvc, authSvc, db, cfg)
	userHandler := NewUserHandler(userSvc, sessSvc, nil, nil, authSvc, ipSvc, tokenSvc, db, cfg)
	adminHandler := NewAdminHandler(userSvc, oauthSvc, nil, db, cfg, ipSvc, tokenSvc, authSvc)

	authMW := middleware.NewAuthMiddleware(authSvc, tokenSvc, db)

	r := chi.NewRouter()
	r.Get("/.well-known/openid-configuration", oauthHandler.OIDCDiscovery)
	r.Post("/api/auth/login", authHandler.Login)
	r.With(authMW.OptionalAuth).Get("/api/auth/logout", authHandler.Logout)
	r.With(authMW.OptionalAuth).Post("/api/auth/logout", authHandler.Logout)
	r.With(authMW.OptionalAuth).Get("/api/oauth/authorize", oauthHandler.Authorize)
	r.With(authMW.OptionalAuth).Post("/api/oauth/consent", oauthHandler.ApproveConsent)
	r.Post("/api/oauth/token", oauthHandler.Token)
	r.Post("/api/oauth/introspect", oauthHandler.TokenIntrospection)
	r.Post("/api/oauth/token/revoke", oauthHandler.RevokeToken)
	r.Get("/api/user/sessions", userHandler.GetSessions)
	r.Delete("/api/user/sessions/{id}", userHandler.RevokeSession)
	r.Delete("/api/user/sessions/apps/{clientId}", userHandler.RevokeAppSessions)
	r.Delete("/api/admin/users/{id}/sessions/{sessionId}", adminHandler.RevokeUserSession)
	r.Delete("/api/admin/users/{id}/sessions/apps/{clientId}", adminHandler.RevokeUserAppSessions)

	return &appSessionTestEnv{
		db:             db,
		cfg:            cfg,
		authService:    authSvc,
		oauthService:   oauthSvc,
		tokenService:   tokenSvc,
		sessionService: sessSvc,
		userService:    userSvc,
		authHandler:    authHandler,
		oauthHandler:   oauthHandler,
		userHandler:    userHandler,
		adminHandler:   adminHandler,
		router:         r,
		publicKey:      &privKey.PublicKey,
	}
}

func (e *appSessionTestEnv) createTestUser(t *testing.T, username, email, role, rawPass string) *database.User {
	t.Helper()
	hash, err := bcrypt.GenerateFromPassword([]byte(rawPass), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("生成密码哈希失败: %v", err)
	}
	u := &database.User{
		ID:            uuid.New().String(),
		Username:      username,
		Email:         email,
		DisplayName:   "用户_" + username,
		PasswordHash:  string(hash),
		Role:          role,
		IsActive:      true,
		EmailVerified: true,
	}
	if err := e.db.Create(u).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}
	return u
}

func (e *appSessionTestEnv) createTestApp(
	t *testing.T,
	name string,
	redirectURI string,
	backchannelURI string,
	sessionMode string,
	maxAppSessions int,
	ttlHours int,
) (*database.Application, string) {
	t.Helper()
	app, secret, err := e.oauthService.CreateApplication(
		name,
		[]string{redirectURI},
		[]string{"openid", "profile", "email"},
		true,
		backchannelURI,
		"",
		"",
		false,
		false,
		"universal",
		false,
	)
	if err != nil {
		t.Fatalf("创建测试应用失败: %v", err)
	}
	if _, err := e.oauthService.UpdateApplicationSessionPolicy(app.ID, sessionMode, maxAppSessions, ttlHours); err != nil {
		t.Fatalf("更新应用会话策略失败: %v", err)
	}
	if err := e.db.First(app, "id = ?", app.ID).Error; err != nil {
		t.Fatalf("重读测试应用失败: %v", err)
	}
	return app, secret
}

func (e *appSessionTestEnv) grantConsent(t *testing.T, userID, appID string) {
	t.Helper()
	if err := e.oauthService.SaveConsent(userID, appID, "openid profile email"); err != nil {
		t.Fatalf("保存测试授权同意失败: %v", err)
	}
}

func (e *appSessionTestEnv) issueTokensViaAuthorize(
	t *testing.T,
	portalCookie *http.Cookie,
	app *database.Application,
	clientSecret string,
	redirectURI string,
	extraParams url.Values,
) (tokenResp map[string]interface{}, authCookies []*http.Cookie) {
	t.Helper()
	q := url.Values{
		"client_id":     {app.ClientID},
		"redirect_uri":  {redirectURI},
		"response_type": {"code"},
		"scope":         {"openid profile email"},
		"state":         {"st-" + uuid.New().String()[:8]},
	}
	for k, vals := range extraParams {
		for _, v := range vals {
			q.Add(k, v)
		}
	}
	req := httptest.NewRequest(http.MethodGet, "http://localhost:8080/api/oauth/authorize?"+q.Encode(), nil)
	if portalCookie != nil {
		req.AddCookie(portalCookie)
	}
	rec := httptest.NewRecorder()
	e.router.ServeHTTP(rec, req)
	if rec.Code != http.StatusFound {
		t.Fatalf("授权端点期望 302，实际 %d: %s", rec.Code, rec.Body.String())
	}
	loc := rec.Header().Get("Location")
	parsed, err := url.Parse(loc)
	if err != nil {
		t.Fatalf("解析授权重定向失败 (%s): %v", loc, err)
	}
	code := parsed.Query().Get("code")
	if code == "" {
		t.Fatalf("静默授权未返回 code，Location=%s", loc)
	}
	authCookies = rec.Result().Cookies()

	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {redirectURI},
		"client_id":     {app.ClientID},
		"client_secret": {clientSecret},
	}
	tokenReq := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/oauth/token", strings.NewReader(form.Encode()))
	tokenReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	tokenRec := httptest.NewRecorder()
	e.router.ServeHTTP(tokenRec, tokenReq)
	if tokenRec.Code != http.StatusOK {
		t.Fatalf("换取令牌期望 200，实际 %d: %s", tokenRec.Code, tokenRec.Body.String())
	}
	if err := json.Unmarshal(tokenRec.Body.Bytes(), &tokenResp); err != nil {
		t.Fatalf("解析令牌响应失败: %v", err)
	}
	return tokenResp, authCookies
}

func (e *appSessionTestEnv) introspect(t *testing.T, clientID, clientSecret, token string) map[string]interface{} {
	t.Helper()
	form := url.Values{
		"client_id":     {clientID},
		"client_secret": {clientSecret},
		"token":         {token},
	}
	req := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/oauth/introspect", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	e.router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("introspect 期望 200，实际 %d: %s", rec.Code, rec.Body.String())
	}
	var resp map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析 introspect 响应失败: %v", err)
	}
	return resp
}

func parseTestJWT(t *testing.T, pub *rsa.PublicKey, raw string) jwt.MapClaims {
	t.Helper()
	tok, err := jwt.Parse(raw, func(token *jwt.Token) (interface{}, error) {
		if _, ok := token.Method.(*jwt.SigningMethodRSA); !ok {
			return nil, fmt.Errorf("unexpected alg: %v", token.Header["alg"])
		}
		return pub, nil
	})
	if err != nil || !tok.Valid {
		t.Fatalf("JWT 验签失败: %v", err)
	}
	claims, ok := tok.Claims.(jwt.MapClaims)
	if !ok {
		t.Fatalf("无法断言 JWT claims")
	}
	return claims
}

func withUserAndSession(req *http.Request, user *database.User, sess *database.Session) *http.Request {
	ctx := context.WithValue(req.Context(), middleware.UserContextKey, user)
	if sess != nil {
		ctx = context.WithValue(ctx, middleware.SessionContextKey, sess)
	}
	return req.WithContext(ctx)
}

func findCookie(cookies []*http.Cookie, name string) *http.Cookie {
	for _, c := range cookies {
		if c.Name == name {
			return c
		}
	}
	return nil
}

// 场景 1：门户会话配额满载绝不阻塞应用独立会话签发，且双轨分区查询正确。
func TestAppSession_PortalFullDoesNotBlockApp(t *testing.T) {
	env := setupAppSessionTestEnv(t)
	env.db.Save(&database.SystemSetting{Key: "max_user_sessions", Value: "2"})

	u := env.createTestUser(t, "alice", "alice@example.invalid", "user", "Pass@2026")
	p1, err := env.authService.CreateSessionWithOptions(u.ID, "10.0.0.1", "Portal/1", "dev-1", service.SessionCreateOptions{SessionType: service.SessionTypePortal})
	if err != nil {
		t.Fatalf("创建门户会话 1 失败: %v", err)
	}
	p2, err := env.authService.CreateSessionWithOptions(u.ID, "10.0.0.2", "Portal/2", "dev-2", service.SessionCreateOptions{SessionType: service.SessionTypePortal})
	if err != nil {
		t.Fatalf("创建门户会话 2 失败: %v", err)
	}

	app, secret := env.createTestApp(t, "混合流媒体应用", "https://stream.example.invalid/cb", "", "hybrid", 3, 24)
	env.grantConsent(t, u.ID, app.ID)

	portalCookie := &http.Cookie{Name: "sso_session", Value: p2.TokenHash}
	tokens, _ := env.issueTokensViaAuthorize(t, portalCookie, app, secret, "https://stream.example.invalid/cb", url.Values{
		"session_scope":   {"app"},
		"client_platform": {"android"},
	})
	claims := parseTestJWT(t, env.publicKey, tokens["id_token"].(string))
	appSID, _ := claims["sid"].(string)
	if appSID == "" || appSID == p1.ID || appSID == p2.ID {
		t.Fatalf("应用独立会话 sid 异常: %q (portal=%s,%s)", appSID, p1.ID, p2.ID)
	}

	// 验证原 2 条门户会话一条未丢
	var portalCount, appCount int64
	env.db.Model(&database.Session{}).Where("user_id = ? AND session_type = ?", u.ID, service.SessionTypePortal).Count(&portalCount)
	env.db.Model(&database.Session{}).Where("user_id = ? AND session_type = ? AND client_id = ?", u.ID, service.SessionTypeApp, app.ClientID).Count(&appCount)
	if portalCount != 2 || appCount != 1 {
		t.Fatalf("期望 portal=2, app=1，实际 portal=%d, app=%d", portalCount, appCount)
	}

	// 验证 /api/user/sessions 双轨返回结构
	req := withUserAndSession(httptest.NewRequest(http.MethodGet, "/api/user/sessions", nil), u, p2)
	rec := httptest.NewRecorder()
	env.router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("获取会话列表失败: %d %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		PortalLimit    int `json:"portal_limit"`
		PortalCount    int `json:"portal_count"`
		PortalSessions []struct {
			ID string `json:"id"`
		} `json:"portal_sessions"`
		AppGroups []struct {
			ClientID    string `json:"client_id"`
			MaxSessions int    `json:"max_sessions"`
			ActiveCount int    `json:"active_count"`
			Sessions    []struct {
				ID             string `json:"id"`
				ClientPlatform string `json:"client_platform"`
			} `json:"sessions"`
		} `json:"app_groups"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("解析会话分区响应失败: %v", err)
	}
	if payload.PortalLimit != 2 || payload.PortalCount != 2 || len(payload.AppGroups) != 1 ||
		payload.AppGroups[0].ActiveCount != 1 || payload.AppGroups[0].MaxSessions != 3 ||
		payload.AppGroups[0].Sessions[0].ClientPlatform != "android" {
		t.Fatalf("会话分区结构不符合预期: %+v", payload)
	}
}

// 场景 2：应用上限独立淘汰（按 last_active_at ASC 仅淘汰本应用最旧会话，且 0 表示不限）。
func TestAppSession_PerAppLimitEvictsOnlyOldestInSameApp(t *testing.T) {
	env := setupAppSessionTestEnv(t)
	u := env.createTestUser(t, "bob", "bob@example.invalid", "user", "Pass@2026")
	portalSess, err := env.authService.CreateSessionWithOptions(u.ID, "10.0.0.9", "Portal", "dev-p", service.SessionCreateOptions{SessionType: service.SessionTypePortal})
	if err != nil {
		t.Fatalf("创建门户会话失败: %v", err)
	}

	appA, secretA := env.createTestApp(t, "应用A", "https://a.example.invalid/cb", "", "app", 2, 12)
	appB, secretB := env.createTestApp(t, "应用B", "https://b.example.invalid/cb", "", "app", 0, 12) // 0 = 不限
	env.grantConsent(t, u.ID, appA.ID)
	env.grantConsent(t, u.ID, appB.ID)

	portalCookie := &http.Cookie{Name: "sso_session", Value: portalSess.TokenHash}
	tokA1, _ := env.issueTokensViaAuthorize(t, portalCookie, appA, secretA, "https://a.example.invalid/cb", url.Values{"client_platform": {"ios"}})
	sidA1 := parseTestJWT(t, env.publicKey, tokA1["id_token"].(string))["sid"].(string)
	env.db.Model(&database.Session{}).Where("id = ?", sidA1).Update("last_active_at", time.Now().Add(-3*time.Hour))

	tokA2, _ := env.issueTokensViaAuthorize(t, portalCookie, appA, secretA, "https://a.example.invalid/cb", url.Values{"client_platform": {"android"}})
	sidA2 := parseTestJWT(t, env.publicKey, tokA2["id_token"].(string))["sid"].(string)
	env.db.Model(&database.Session{}).Where("id = ?", sidA2).Update("last_active_at", time.Now().Add(-2*time.Hour))

	tokA3, _ := env.issueTokensViaAuthorize(t, portalCookie, appA, secretA, "https://a.example.invalid/cb", url.Values{"client_platform": {"windows"}})
	if sidA3, _ := parseTestJWT(t, env.publicKey, tokA3["id_token"].(string))["sid"].(string); sidA3 == "" || sidA3 == sidA1 || sidA3 == sidA2 {
		t.Fatalf("会话 A3 sid 异常: %q", sidA3)
	}

	// 断言 A1 被淘汰、其 RT introspect 返回 active=false；A2、A3 仍有效
	var count int64
	env.db.Model(&database.Session{}).Where("id = ?", sidA1).Count(&count)
	if count != 0 {
		t.Fatalf("应用 A 最旧会话 %s 应被淘汰", sidA1)
	}
	if active, _ := env.introspect(t, appA.ClientID, secretA, tokA1["refresh_token"].(string))["active"].(bool); active {
		t.Fatalf("被淘汰会话的 refresh_token 必须失效")
	}
	if active, _ := env.introspect(t, appA.ClientID, secretA, tokA2["access_token"].(string))["active"].(bool); !active {
		t.Fatalf("会话 A2 应保持有效")
	}
	if active, _ := env.introspect(t, appA.ClientID, secretA, tokA3["access_token"].(string))["active"].(bool); !active {
		t.Fatalf("会话 A3 应保持有效")
	}

	// 应用 B 设置上限为 0（不限），连续创建 7 个全部保留
	for i := 0; i < 7; i++ {
		_, _ = env.issueTokensViaAuthorize(t, portalCookie, appB, secretB, "https://b.example.invalid/cb", nil)
	}
	var countB int64
	env.db.Model(&database.Session{}).Where("user_id = ? AND client_id = ?", u.ID, appB.ClientID).Count(&countB)
	if countB != 7 {
		t.Fatalf("应用 B 上限为 0（不限）时应保留全部 7 个会话，实际 %d", countB)
	}
	// 门户会话毫发无损
	env.db.Model(&database.Session{}).Where("id = ?", portalSess.ID).Count(&count)
	if count != 1 {
		t.Fatalf("门户会话不应被应用上限淘汰")
	}
}

// 场景 3：应用退出（id_token_hint 或 client_id + session_scope=app）绝不影响门户与其他应用。
func TestAppSession_AppLogoutDoesNotAffectPortalOrOtherApps(t *testing.T) {
	env := setupAppSessionTestEnv(t)
	u := env.createTestUser(t, "carol", "carol@example.invalid", "user", "Pass@2026")
	portalSess, _ := env.authService.CreateSessionWithOptions(u.ID, "10.0.0.3", "Portal", "dev-p", service.SessionCreateOptions{SessionType: service.SessionTypePortal})

	appA, secretA := env.createTestApp(t, "应用A", "myapp://logout-done", "", "hybrid", 5, 24)
	appB, secretB := env.createTestApp(t, "应用B", "https://b.example.invalid/cb", "", "app", 5, 24)
	env.grantConsent(t, u.ID, appA.ID)
	env.grantConsent(t, u.ID, appB.ID)

	portalCookie := &http.Cookie{Name: "sso_session", Value: portalSess.TokenHash}
	tokA1, _ := env.issueTokensViaAuthorize(t, portalCookie, appA, secretA, "myapp://logout-done", url.Values{"session_scope": {"app"}})
	tokA2, _ := env.issueTokensViaAuthorize(t, portalCookie, appA, secretA, "myapp://logout-done", url.Values{"session_scope": {"app"}})
	tokB, _ := env.issueTokensViaAuthorize(t, portalCookie, appB, secretB, "https://b.example.invalid/cb", nil)

	// 1. GET + id_token_hint 精确退出 A1，支持自定义 Scheme 并透传 state，且绝不清 sso_session
	logoutURL := fmt.Sprintf("/api/auth/logout?id_token_hint=%s&post_logout_redirect_uri=%s&state=xyz123",
		url.QueryEscape(tokA1["id_token"].(string)),
		url.QueryEscape("myapp://logout-done"),
	)
	req := httptest.NewRequest(http.MethodGet, "http://localhost:8080"+logoutURL, nil)
	req.AddCookie(portalCookie)
	rec := httptest.NewRecorder()
	env.router.ServeHTTP(rec, req)
	if rec.Code != http.StatusFound {
		t.Fatalf("GET logout 期望 302，实际 %d: %s", rec.Code, rec.Body.String())
	}
	if loc := rec.Header().Get("Location"); !strings.HasPrefix(loc, "myapp://logout-done") || !strings.Contains(loc, "state=xyz123") {
		t.Fatalf("post_logout_redirect_uri 或 state 异常: %s", loc)
	}
	if c := findCookie(rec.Result().Cookies(), "sso_session"); c != nil {
		t.Fatalf("独立应用退出绝不应发送 Set-Cookie: sso_session，实际: %+v", c)
	}
	if active, _ := env.introspect(t, appA.ClientID, secretA, tokA1["access_token"].(string))["active"].(bool); active {
		t.Fatalf("A1 应已注销失效")
	}
	if active, _ := env.introspect(t, appA.ClientID, secretA, tokA2["access_token"].(string))["active"].(bool); !active {
		t.Fatalf("同应用另一台设备 A2 不应受 id_token_hint 退出影响")
	}

	// 2. POST client_id + session_scope=app 精确退出当前用户应用 A 的全部独立会话，不影响门户与应用 B
	body, _ := json.Marshal(map[string]string{"client_id": appA.ClientID, "session_scope": "app"})
	postReq := withUserAndSession(httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/auth/logout", bytes.NewReader(body)), u, portalSess)
	postReq.Header.Set("Content-Type", "application/json")
	postReq.AddCookie(portalCookie)
	postRec := httptest.NewRecorder()
	env.router.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusOK {
		t.Fatalf("POST app logout 期望 200，实际 %d: %s", postRec.Code, postRec.Body.String())
	}
	if c := findCookie(postRec.Result().Cookies(), "sso_session"); c != nil {
		t.Fatalf("POST app logout 绝不应清除 sso_session")
	}
	if active, _ := env.introspect(t, appA.ClientID, secretA, tokA2["access_token"].(string))["active"].(bool); active {
		t.Fatalf("A2 应被按应用退出")
	}
	if active, _ := env.introspect(t, appB.ClientID, secretB, tokB["access_token"].(string))["active"].(bool); !active {
		t.Fatalf("应用 B 会话不应受影响")
	}
	var portalCount int64
	env.db.Model(&database.Session{}).Where("id = ?", portalSess.ID).Count(&portalCount)
	if portalCount != 1 {
		t.Fatalf("门户主会话不应受影响")
	}
}

// 场景 4：单条强退 / 按应用强退仅向目标 client_id 精准推送包含精确 sub+aud+sid 的 Back-channel Logout。
func TestAppSession_RevokeSendsTargetedBackchannelLogout(t *testing.T) {
	env := setupAppSessionTestEnv(t)

	var mu sync.Mutex
	var receivedA []string
	var receivedB []string

	srvA := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		mu.Lock()
		receivedA = append(receivedA, r.FormValue("logout_token"))
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer srvA.Close()

	srvB := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		mu.Lock()
		receivedB = append(receivedB, r.FormValue("logout_token"))
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer srvB.Close()

	env.tokenService.SetHTTPClient(srvA.Client())

	superAdmin := env.createTestUser(t, "admin", "admin@sso.local", "admin", "Pass@2026")
	subAdmin := env.createTestUser(t, "subadmin", "subadmin@example.invalid", "admin", "Pass@2026")
	member := env.createTestUser(t, "dave", "dave@example.invalid", "user", "Pass@2026")
	memberPortal, _ := env.authService.CreateSessionWithOptions(member.ID, "10.0.0.4", "Portal", "dev-p", service.SessionCreateOptions{SessionType: service.SessionTypePortal})

	appA, secretA := env.createTestApp(t, "应用A", "https://a.example.invalid/cb", srvA.URL, "app", 5, 24)
	appB, secretB := env.createTestApp(t, "应用B", "https://b.example.invalid/cb", srvB.URL, "app", 5, 24)
	env.grantConsent(t, member.ID, appA.ID)
	env.grantConsent(t, member.ID, appB.ID)
	env.grantConsent(t, superAdmin.ID, appA.ID)

	portalCookie := &http.Cookie{Name: "sso_session", Value: memberPortal.TokenHash}
	tokA1, _ := env.issueTokensViaAuthorize(t, portalCookie, appA, secretA, "https://a.example.invalid/cb", nil)
	tokA2, _ := env.issueTokensViaAuthorize(t, portalCookie, appA, secretA, "https://a.example.invalid/cb", nil)
	_, _ = env.issueTokensViaAuthorize(t, portalCookie, appB, secretB, "https://b.example.invalid/cb", nil)

	sidA1 := parseTestJWT(t, env.publicKey, tokA1["id_token"].(string))["sid"].(string)
	sidA2 := parseTestJWT(t, env.publicKey, tokA2["id_token"].(string))["sid"].(string)

	// 1. 用户侧单条强退 A1（携带有效 sudo Cookie 免二次输密码）
	sudoCookie := &http.Cookie{Name: "revoke_sudo_token", Value: signSudoToken(memberPortal.ID, time.Now().Unix())}
	delReq := withUserAndSession(httptest.NewRequest(http.MethodDelete, "/api/user/sessions/"+sidA1, nil), member, memberPortal)
	delReq.AddCookie(sudoCookie)
	delRec := httptest.NewRecorder()
	env.router.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("用户单条强退失败: %d %s", delRec.Code, delRec.Body.String())
	}

	// 2. 管理员按应用强退 member 在应用 A 下的剩余会话 A2
	admReq := withUserAndSession(httptest.NewRequest(http.MethodDelete, "/api/admin/users/"+member.ID+"/sessions/apps/"+appA.ClientID, nil), subAdmin, nil)
	admRec := httptest.NewRecorder()
	env.router.ServeHTTP(admRec, admReq)
	if admRec.Code != http.StatusOK {
		t.Fatalf("管理员按应用强退失败: %d %s", admRec.Code, admRec.Body.String())
	}

	// 3. 验证普通管理员无权强退超管的独立应用会话
	forbiddenReq := withUserAndSession(httptest.NewRequest(http.MethodDelete, "/api/admin/users/"+superAdmin.ID+"/sessions/apps/"+appA.ClientID, nil), subAdmin, nil)
	forbiddenRec := httptest.NewRecorder()
	env.router.ServeHTTP(forbiddenRec, forbiddenReq)
	if forbiddenRec.Code != http.StatusForbidden {
		t.Fatalf("普通管理员强退超管应用会话应返回 403，实际 %d", forbiddenRec.Code)
	}

	// 等待异步 SLO 投递完成
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		n := len(receivedA)
		mu.Unlock()
		if n >= 2 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	mu.Lock()
	gotA := append([]string(nil), receivedA...)
	gotB := append([]string(nil), receivedB...)
	mu.Unlock()

	if len(gotB) != 0 {
		t.Fatalf("应用 B 不应收到任何 Back-channel Logout，实际收到 %d 次", len(gotB))
	}
	if len(gotA) != 2 {
		t.Fatalf("应用 A 期望收到 2 次精确推送，实际 %d 次", len(gotA))
	}
	seenSIDs := map[string]bool{}
	for _, rawTok := range gotA {
		claims := parseTestJWT(t, env.publicKey, rawTok)
		if claims["sub"] != member.ID {
			t.Fatalf("logout_token sub 不匹配: %v", claims["sub"])
		}
		audMatch := false
		switch aud := claims["aud"].(type) {
		case string:
			audMatch = aud == appA.ClientID
		case []interface{}:
			audMatch = len(aud) == 1 && aud[0] == appA.ClientID
		}
		if !audMatch {
			t.Fatalf("logout_token aud 不匹配: %v", claims["aud"])
		}
		sid, _ := claims["sid"].(string)
		seenSIDs[sid] = true
	}
	if !seenSIDs[sidA1] || !seenSIDs[sidA2] {
		t.Fatalf("logout_token sid 集合不完整: %+v (期望 %s, %s)", seenSIDs, sidA1, sidA2)
	}
}

// 场景 5：已登录浏览器与未登录浏览器在独立应用授权流中均零污染 sso_session Cookie。
func TestAppSession_BrowserPortalCookieZeroPollution(t *testing.T) {
	env := setupAppSessionTestEnv(t)
	u := env.createTestUser(t, "eve", "eve@example.invalid", "user", "Pass@2026")
	portalSess, _ := env.authService.CreateSessionWithOptions(u.ID, "10.0.0.5", "Chrome/130", "dev-p", service.SessionCreateOptions{SessionType: service.SessionTypePortal})
	portalCookie := &http.Cookie{Name: "sso_session", Value: portalSess.TokenHash}

	// 5a. 静默授权（已 consent）
	silentApp, silentSecret := env.createTestApp(t, "静默应用", "https://silent.example.invalid/cb", "", "app", 5, 24)
	env.grantConsent(t, u.ID, silentApp.ID)
	_, silentCookies := env.issueTokensViaAuthorize(t, portalCookie, silentApp, silentSecret, "https://silent.example.invalid/cb", nil)
	if c := findCookie(silentCookies, "sso_session"); c != nil {
		t.Fatalf("静默授权不应写入或覆写 sso_session: %+v", c)
	}

	// 5b. 首次 Consent 授权
	consentApp, consentSecret := env.createTestApp(t, "首授应用", "https://first.example.invalid/cb", "", "hybrid", 5, 24)
	authReq := httptest.NewRequest(http.MethodGet, "http://localhost:8080/api/oauth/authorize?"+url.Values{
		"client_id":       {consentApp.ClientID},
		"redirect_uri":    {"https://first.example.invalid/cb"},
		"response_type":   {"code"},
		"scope":           {"openid profile email"},
		"state":           {"st-consent-1"},
		"session_scope":   {"app"},
		"client_platform": {"macos"},
	}.Encode(), nil)
	authReq.AddCookie(portalCookie)
	authRec := httptest.NewRecorder()
	env.router.ServeHTTP(authRec, authReq)
	if authRec.Code != http.StatusFound {
		t.Fatalf("首次授权期望跳 /consent (302)，实际 %d: %s", authRec.Code, authRec.Body.String())
	}
	if c := findCookie(authRec.Result().Cookies(), "sso_session"); c != nil {
		t.Fatalf("进入 Consent 页时不应修改 sso_session: %+v", c)
	}
	oauthReqCookie := findCookie(authRec.Result().Cookies(), "oauth_auth_request")
	if oauthReqCookie == nil {
		t.Fatalf("未设置 oauth_auth_request Cookie")
	}

	approveBody, _ := json.Marshal(map[string]interface{}{
		"client_id": consentApp.ClientID,
		"state":     "st-consent-1",
		"scopes":    []string{"openid", "profile", "email"},
	})
	approveReq := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/oauth/consent", bytes.NewReader(approveBody))
	approveReq.Header.Set("Content-Type", "application/json")
	approveReq.AddCookie(portalCookie)
	approveReq.AddCookie(oauthReqCookie)
	approveRec := httptest.NewRecorder()
	env.router.ServeHTTP(approveRec, approveReq)
	if approveRec.Code != http.StatusOK {
		t.Fatalf("确认授权失败: %d %s", approveRec.Code, approveRec.Body.String())
	}
	if c := findCookie(approveRec.Result().Cookies(), "sso_session"); c != nil {
		t.Fatalf("ApproveConsent 不应写入或覆写 sso_session: %+v", c)
	}
	var approveResp struct {
		Data struct {
			RedirectURL string `json:"redirect_url"`
		} `json:"data"`
	}
	_ = json.Unmarshal(approveRec.Body.Bytes(), &approveResp)
	parsedRedir, _ := url.Parse(approveResp.Data.RedirectURL)
	code := parsedRedir.Query().Get("code")
	if code == "" {
		t.Fatalf("ApproveConsent 未返回 code: %+v", approveResp)
	}
	tokenForm := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {"https://first.example.invalid/cb"},
		"client_id":     {consentApp.ClientID},
		"client_secret": {consentSecret},
	}
	tokReq := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/oauth/token", strings.NewReader(tokenForm.Encode()))
	tokReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	tokRec := httptest.NewRecorder()
	env.router.ServeHTTP(tokRec, tokReq)
	var tokResp map[string]interface{}
	_ = json.Unmarshal(tokRec.Body.Bytes(), &tokResp)
	sid := parseTestJWT(t, env.publicKey, tokResp["id_token"].(string))["sid"].(string)
	var appSess database.Session
	if err := env.db.First(&appSess, "id = ?", sid).Error; err != nil {
		t.Fatalf("未找到独立应用会话 %s: %v", sid, err)
	}
	if appSess.SessionType != service.SessionTypeApp || appSess.ClientID != consentApp.ClientID || appSess.ClientPlatform != "macos" {
		t.Fatalf("会话属性不正确: %+v", appSess)
	}

	// 5c. 未登录用户走独立应用登录流：返回 app_auth_flow=true，只写 sso_app_auth，绝不写 sso_session
	redirectParam := "/api/oauth/authorize?" + url.Values{
		"client_id":       {silentApp.ClientID},
		"redirect_uri":    {"https://silent.example.invalid/cb"},
		"response_type":   {"code"},
		"scope":           {"openid profile email"},
		"client_platform": {"ios"},
	}.Encode()
	loginBody, _ := json.Marshal(map[string]string{
		"email":    "eve",
		"password": "Pass@2026",
		"redirect": redirectParam,
	})
	loginReq := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/auth/login", bytes.NewReader(loginBody))
	loginReq.Header.Set("Content-Type", "application/json")
	// 复用用户已建立会话的授信设备指纹，模拟同一浏览器独立应用登录流（避免触发新设备严格自适应 2FA）
	loginReq.AddCookie(&http.Cookie{Name: "device_id", Value: env.authService.SignDeviceID("dev-p")})
	loginRec := httptest.NewRecorder()
	env.router.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("独立应用流登录失败: %d %s", loginRec.Code, loginRec.Body.String())
	}
	var loginResp map[string]interface{}
	_ = json.Unmarshal(loginRec.Body.Bytes(), &loginResp)
	if isFlow, _ := loginResp["app_auth_flow"].(bool); !isFlow {
		t.Fatalf("期望 app_auth_flow=true，实际: %+v", loginResp)
	}
	if findCookie(loginRec.Result().Cookies(), "sso_session") != nil {
		t.Fatalf("未登录独立应用登录绝不应写入门户 sso_session")
	}
	appAuthCookie := findCookie(loginRec.Result().Cookies(), appAuthSessionCookieName)
	if appAuthCookie == nil {
		t.Fatalf("未登录独立应用登录应写入短时 sso_app_auth Cookie")
	}

	// 携带 sso_app_auth 回跳 /api/oauth/authorize，应静默签发 code、不写入 sso_session 且清除 sso_app_auth
	resumeReq := httptest.NewRequest(http.MethodGet, "http://localhost:8080"+redirectParam, nil)
	resumeReq.AddCookie(appAuthCookie)
	resumeRec := httptest.NewRecorder()
	env.router.ServeHTTP(resumeRec, resumeReq)
	if resumeRec.Code != http.StatusFound {
		t.Fatalf("携带 sso_app_auth 回跳授权期望 302，实际 %d: %s", resumeRec.Code, resumeRec.Body.String())
	}
	resumeLoc, err := url.Parse(resumeRec.Header().Get("Location"))
	if err != nil || resumeLoc.Query().Get("code") == "" {
		t.Fatalf("携带 sso_app_auth 回跳授权未拿到 code，Location=%s", resumeRec.Header().Get("Location"))
	}
	if c := findCookie(resumeRec.Result().Cookies(), "sso_session"); c != nil {
		t.Fatalf("携带 sso_app_auth 完成授权绝不应写入 sso_session: %+v", c)
	}
	if c := findCookie(resumeRec.Result().Cookies(), appAuthSessionCookieName); c == nil || c.MaxAge >= 0 {
		t.Fatalf("授权完成后应清除 sso_app_auth Cookie (MaxAge < 0)，实际: %+v", c)
	}
}

// 场景 6：老客户端向后兼容、Discovery 元数据完整、Revoke 与 Introspect 会话联动。
func TestAppSession_LegacyPortalClientBackwardCompatible(t *testing.T) {
	env := setupAppSessionTestEnv(t)

	// 1. Discovery 声明校验
	discReq := httptest.NewRequest(http.MethodGet, "http://localhost:8080/.well-known/openid-configuration", nil)
	discRec := httptest.NewRecorder()
	env.router.ServeHTTP(discRec, discReq)
	if discRec.Code != http.StatusOK {
		t.Fatalf("Discovery 失败: %d", discRec.Code)
	}
	var disc map[string]interface{}
	_ = json.Unmarshal(discRec.Body.Bytes(), &disc)
	if endSess, _ := disc["end_session_endpoint"].(string); !strings.HasSuffix(endSess, "/api/auth/logout") {
		t.Fatalf("Discovery 缺少合法 end_session_endpoint: %v", disc["end_session_endpoint"])
	}
	if b, _ := disc["backchannel_logout_supported"].(bool); !b {
		t.Fatalf("Discovery 缺少 backchannel_logout_supported=true")
	}
	if b, _ := disc["backchannel_logout_session_supported"].(bool); !b {
		t.Fatalf("Discovery 缺少 backchannel_logout_session_supported=true")
	}
	claimsSupported, _ := disc["claims_supported"].([]interface{})
	hasSID := false
	for _, c := range claimsSupported {
		if c == "sid" {
			hasSID = true
			break
		}
	}
	if !hasSID {
		t.Fatalf("Discovery claims_supported 应包含 sid: %v", claimsSupported)
	}

	// 2. 老客户端（portal 模式 + 不传任何新参数）继续使用门户主会话
	u := env.createTestUser(t, "frank", "frank@example.invalid", "user", "Pass@2026")
	portalSess, _ := env.authService.CreateSessionWithOptions(u.ID, "10.0.0.6", "LegacyBrowser", "dev-l", service.SessionCreateOptions{SessionType: service.SessionTypePortal})
	legacyApp, legacySecret := env.createTestApp(t, "老Web应用", "https://legacy.example.invalid/cb", "", "portal", 5, 0)
	env.grantConsent(t, u.ID, legacyApp.ID)

	portalCookie := &http.Cookie{Name: "sso_session", Value: portalSess.TokenHash}
	legacyTok, _ := env.issueTokensViaAuthorize(t, portalCookie, legacyApp, legacySecret, "https://legacy.example.invalid/cb", url.Values{
		"session_scope": {"app"}, // portal 模式下应被安全忽略，保持向后兼容
	})
	legacySID := parseTestJWT(t, env.publicKey, legacyTok["id_token"].(string))["sid"].(string)
	if legacySID != portalSess.ID {
		t.Fatalf("portal 模式应继续复用门户会话 %s，实际 %s", portalSess.ID, legacySID)
	}

	// 3. /api/oauth/token/revoke 吊销独立应用 RT 应联动销毁 app 会话并让 AT/RT introspect 均为 false
	modernApp, modernSecret := env.createTestApp(t, "现代独立应用", "https://modern.example.invalid/cb", "", "app", 5, 24)
	env.grantConsent(t, u.ID, modernApp.ID)
	modernTok, _ := env.issueTokensViaAuthorize(t, portalCookie, modernApp, modernSecret, "https://modern.example.invalid/cb", nil)
	modernSID := parseTestJWT(t, env.publicKey, modernTok["id_token"].(string))["sid"].(string)

	revokeForm := url.Values{
		"client_id":     {modernApp.ClientID},
		"client_secret": {modernSecret},
		"token":         {modernTok["refresh_token"].(string)},
	}
	revReq := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/oauth/token/revoke", strings.NewReader(revokeForm.Encode()))
	revReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	revRec := httptest.NewRecorder()
	env.router.ServeHTTP(revRec, revReq)
	if revRec.Code != http.StatusOK {
		t.Fatalf("revoke 失败: %d %s", revRec.Code, revRec.Body.String())
	}

	if active, _ := env.introspect(t, modernApp.ClientID, modernSecret, modernTok["refresh_token"].(string))["active"].(bool); active {
		t.Fatalf("吊销后的 refresh_token introspect 应为 false")
	}
	if active, _ := env.introspect(t, modernApp.ClientID, modernSecret, modernTok["access_token"].(string))["active"].(bool); active {
		t.Fatalf("联动销毁会话后的 access_token introspect 应为 false")
	}
	var count int64
	env.db.Model(&database.Session{}).Where("id = ?", modernSID).Count(&count)
	if count != 0 {
		t.Fatalf("revoke 应联动销毁独立应用会话 %s", modernSID)
	}
}

// 场景 7：AI 运维助手按 client_id 精准强退独立应用会话（不伤及门户或其他应用）且拦截普通管理员越权操作超管。
func TestAIOps_RevokeAppScopedSessionsAndSuperAdminGuard(t *testing.T) {
	env := setupAppSessionTestEnv(t)
	aiHandler := NewAIHandler(nil, nil, env.userService, env.tokenService, env.db, env.cfg)
	env.router.Post("/api/admin/ai/action", aiHandler.Action)

	superAdmin := env.createTestUser(t, "admin", "admin@sso.local", "admin", "Pass@2026")
	subAdmin := env.createTestUser(t, "subadmin", "subadmin@example.invalid", "admin", "Pass@2026")
	member := env.createTestUser(t, "grace", "grace@example.invalid", "user", "Pass@2026")

	portalSess, _ := env.authService.CreateSessionWithOptions(member.ID, "10.0.0.7", "Portal", "dev-p", service.SessionCreateOptions{SessionType: service.SessionTypePortal})
	appA, secretA := env.createTestApp(t, "应用A", "https://a.example.invalid/cb", "", "app", 5, 24)
	appB, secretB := env.createTestApp(t, "应用B", "https://b.example.invalid/cb", "", "app", 5, 24)
	env.grantConsent(t, member.ID, appA.ID)
	env.grantConsent(t, member.ID, appB.ID)
	env.grantConsent(t, superAdmin.ID, appA.ID)

	portalCookie := &http.Cookie{Name: "sso_session", Value: portalSess.TokenHash}
	tokA, _ := env.issueTokensViaAuthorize(t, portalCookie, appA, secretA, "https://a.example.invalid/cb", nil)
	tokB, _ := env.issueTokensViaAuthorize(t, portalCookie, appB, secretB, "https://b.example.invalid/cb", nil)

	// 1. 普通管理员经 AI 助手对超级管理员带 client_id 执行强退 -> 403
	forbidBody, _ := json.Marshal(map[string]string{
		"action":    "revoke_user_sessions",
		"user_id":   superAdmin.ID,
		"username":  superAdmin.Username,
		"client_id": appA.ClientID,
	})
	forbidReq := withUserAndSession(httptest.NewRequest(http.MethodPost, "/api/admin/ai/action", bytes.NewReader(forbidBody)), subAdmin, nil)
	forbidReq.Header.Set("Content-Type", "application/json")
	forbidRec := httptest.NewRecorder()
	env.router.ServeHTTP(forbidRec, forbidReq)
	if forbidRec.Code != http.StatusForbidden {
		t.Fatalf("普通管理员经 AI 助手强退超管应用会话应返回 403，实际 %d: %s", forbidRec.Code, forbidRec.Body.String())
	}

	// 2. 普通管理员经 AI 助手仅强退 member 在应用 A 的独立会话 -> 200，应用 A 失效，门户与应用 B 完好
	actBody, _ := json.Marshal(map[string]string{
		"action":    "revoke_user_sessions",
		"user_id":   member.ID,
		"username":  member.Username,
		"client_id": appA.ClientID,
	})
	actReq := withUserAndSession(httptest.NewRequest(http.MethodPost, "/api/admin/ai/action", bytes.NewReader(actBody)), subAdmin, nil)
	actReq.Header.Set("Content-Type", "application/json")
	actRec := httptest.NewRecorder()
	env.router.ServeHTTP(actRec, actReq)
	if actRec.Code != http.StatusOK {
		t.Fatalf("AI 助手按应用强退期望 200，实际 %d: %s", actRec.Code, actRec.Body.String())
	}
	if active, _ := env.introspect(t, appA.ClientID, secretA, tokA["access_token"].(string))["active"].(bool); active {
		t.Fatalf("应用 A 会话应已被强退失效")
	}
	if active, _ := env.introspect(t, appB.ClientID, secretB, tokB["access_token"].(string))["active"].(bool); !active {
		t.Fatalf("应用 B 会话不应受影响")
	}
	var portalCount int64
	env.db.Model(&database.Session{}).Where("id = ?", portalSess.ID).Count(&portalCount)
	if portalCount != 1 {
		t.Fatalf("门户主会话不应受影响")
	}
}
