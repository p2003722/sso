package middleware

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const (
	uaSafari270 = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15"
	uaSafari272 = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15"
	uaChrome    = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
	uaEdge      = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0"
	uaFirefox   = "Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0"
	uaWeChat    = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50"
)

// TestUABrowserFamily 校验浏览器家族解析：版本升级同族，更换浏览器异族。
func TestUABrowserFamily(t *testing.T) {
	cases := []struct {
		ua   string
		want string
	}{
		{uaSafari270, "Safari"},
		{uaSafari272, "Safari"},
		{uaChrome, "Chrome"},
		{uaEdge, "Edge"},
		{uaFirefox, "Firefox"},
		{uaWeChat, "WeChat"},
		{"", "Other"},
		{"curl/8.4.0", "Other"},
	}
	for _, c := range cases {
		if got := uaBrowserFamily(c.ua); got != c.want {
			t.Errorf("uaBrowserFamily(%q) = %s, 期望 %s", c.ua, got, c.want)
		}
	}
	if uaBrowserFamily(uaSafari270) != uaBrowserFamily(uaSafari272) {
		t.Error("Safari 27.0 → 27.2 版本升级应判定为同一家族")
	}
}

// setupTrackTestEnv 初始化带会话与审计表的隔离测试环境。
func setupTrackTestEnv(t *testing.T) (*AuthMiddleware, *gorm.DB) {
	t.Helper()

	dbFile := "./test_sso_middleware_auth.db"
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("无法开启测试数据库: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			sqlDB.Close()
		}
		os.Remove(dbFile)
	})

	if err := db.AutoMigrate(&database.Session{}, &database.AuditLog{}, &database.User{}); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	authService := service.NewAuthService(db, time.Hour, service.NewIPService("", ""))
	return NewAuthMiddleware(authService, nil, db), db
}

func seedTrackSession(t *testing.T, db *gorm.DB, ua, ip string) *database.Session {
	t.Helper()
	session := &database.Session{
		ID:           uuid.New().String(),
		UserID:       "u_track_test",
		TokenHash:    uuid.New().String(),
		IPAddress:    ip,
		LastActiveIP: ip,
		UserAgent:    ua,
		ExpiresAt:    time.Now().Add(time.Hour),
		LastActiveAt: time.Now(),
	}
	if err := db.Create(session).Error; err != nil {
		t.Fatalf("创建会话失败: %v", err)
	}
	return session
}

func countBrowserAudit(t *testing.T, db *gorm.DB) int64 {
	t.Helper()
	var n int64
	db.Model(&database.AuditLog{}).Where("action = ?", "session_browser_changed").Count(&n)
	return n
}

// 浏览器版本升级（Safari 27.0 → 27.2）：静默刷新存储 UA，不写审计、不产生噪音。
func TestTrackDeviceChange_VersionBumpRefreshesSilently(t *testing.T) {
	m, db := setupTrackTestEnv(t)
	session := seedTrackSession(t, db, uaSafari270, "1.2.3.4")

	r := httptest.NewRequest("GET", "/api/user/profile", nil)
	r.Header.Set("User-Agent", uaSafari272)
	r.RemoteAddr = "1.2.3.4:52000"

	m.trackDeviceChange(r, session)

	var reloaded database.Session
	if err := db.First(&reloaded, "id = ?", session.ID).Error; err != nil {
		t.Fatalf("查询会话失败: %v", err)
	}
	if reloaded.UserAgent != uaSafari272 {
		t.Errorf("存储的 UA 应刷新为新版本，实为 %q", reloaded.UserAgent)
	}
	if n := countBrowserAudit(t, db); n != 0 {
		t.Errorf("版本升级不应写审计，实际 %d 条", n)
	}

	// 第二次请求（UA 已一致）不应再产生任何更新
	m.trackDeviceChange(r, &reloaded)
	if n := countBrowserAudit(t, db); n != 0 {
		t.Errorf("UA 一致后不应写审计，实际 %d 条", n)
	}
}

// 浏览器家族变化（Chrome → Firefox）：刷新 UA 并写入一条安全审计。
func TestTrackDeviceChange_FamilyChangeWritesAudit(t *testing.T) {
	m, db := setupTrackTestEnv(t)
	session := seedTrackSession(t, db, uaChrome, "1.2.3.4")

	r := httptest.NewRequest("GET", "/api/user/profile", nil)
	r.Header.Set("User-Agent", uaFirefox)
	r.RemoteAddr = "1.2.3.4:52000"

	m.trackDeviceChange(r, session)

	var reloaded database.Session
	if err := db.First(&reloaded, "id = ?", session.ID).Error; err != nil {
		t.Fatalf("查询会话失败: %v", err)
	}
	if reloaded.UserAgent != uaFirefox {
		t.Errorf("存储的 UA 应刷新为 Firefox，实为 %q", reloaded.UserAgent)
	}
	if n := countBrowserAudit(t, db); n != 1 {
		t.Fatalf("家族变化应写入 1 条审计，实际 %d 条", n)
	}

	var audit database.AuditLog
	if err := db.Where("action = ?", "session_browser_changed").First(&audit).Error; err != nil {
		t.Fatalf("查询审计失败: %v", err)
	}
	if audit.UserID != "u_track_test" {
		t.Errorf("审计应归属会话用户，实为 %s", audit.UserID)
	}
	if !strings.Contains(audit.Metadata, `"from_browser":"Chrome"`) || !strings.Contains(audit.Metadata, `"to_browser":"Firefox"`) {
		t.Errorf("审计元数据应记录家族迁移，实为 %s", audit.Metadata)
	}
}

// setupAuthMiddlewareTestEnv 初始化包含会话、用户与 RSA 令牌服务的完整认证中间件测试环境。
func setupAuthMiddlewareTestEnv(t *testing.T) (*AuthMiddleware, *service.TokenService, *gorm.DB) {
	t.Helper()

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("生成 RSA 密钥失败: %v", err)
	}

	dbFile := filepath.Join(t.TempDir(), "test_auth_middleware.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("无法开启测试数据库: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			sqlDB.Close()
		}
	})

	if err := db.AutoMigrate(
		&database.Session{},
		&database.AuditLog{},
		&database.User{},
		&database.SystemSetting{},
		&database.SessionIPHistory{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	cfg := &config.Config{
		JWTPrivateKey: key,
		JWTPublicKey:  &key.PublicKey,
		JWTKeyID:      "test-kid",
		JWTExpiry:     15 * time.Minute,
	}
	authService := service.NewAuthService(db, time.Hour, service.NewIPService("", ""))
	tokenService := service.NewTokenService(db, cfg)
	return NewAuthMiddleware(authService, tokenService, db), tokenService, db
}

// seedMiddlewareUserAndSession 写入一条真实用户与指定 UA/IP 的浏览器会话，并返回用户、会话与原始 sso_session Cookie 值。
func seedMiddlewareUserAndSession(t *testing.T, db *gorm.DB, ua, ip string) (*database.User, *database.Session, string) {
	t.Helper()

	user := &database.User{
		ID:       uuid.New().String(),
		Username: "user_" + uuid.New().String()[:8],
		Email:    uuid.New().String()[:8] + "@sso.local",
		Role:     "user",
		IsActive: true,
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	rawToken := "raw-session-token-" + uuid.New().String()
	sum := sha256.Sum256([]byte(rawToken))
	tokenHash := hex.EncodeToString(sum[:])

	session := &database.Session{
		ID:           uuid.New().String(),
		UserID:       user.ID,
		TokenHash:    tokenHash,
		IPAddress:    ip,
		LastActiveIP: ip,
		UserAgent:    ua,
		ExpiresAt:    time.Now().Add(time.Hour),
		LastActiveAt: time.Now(),
	}
	if err := db.Create(session).Error; err != nil {
		t.Fatalf("创建测试会话失败: %v", err)
	}
	return user, session, rawToken
}

// 第三方 OAuth2 access_token（携带 aud 与 sid）由应用后端持非浏览器 UA 调用时，
// 不应改写用户浏览器会话的 UA / IP，也不应触发 session_browser_changed；同时会话被吊销后仍能拒绝访问。
func TestAuthenticate_ThirdPartyOAuthJWT_DoesNotMutateSessionOrTriggerBrowserChange(t *testing.T) {
	m, ts, db := setupAuthMiddlewareTestEnv(t)
	user, session, rawSessionToken := seedMiddlewareUserAndSession(t, db, uaEdge, "203.0.113.10")

	accessToken, err := ts.GenerateAccessToken(user, session.ID, "pve-client-id")
	if err != nil {
		t.Fatalf("签发 OAuth2 访问令牌失败: %v", err)
	}

	protected := m.Authenticate(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctxUser := UserFromContext(r.Context())
		if ctxUser == nil || ctxUser.ID != user.ID {
			t.Errorf("上下文用户不匹配，期望 %s，实为 %+v", user.ID, ctxUser)
		}
		w.WriteHeader(http.StatusOK)
	}))

	// 1. 第三方应用 Rust ureq 后端持 Bearer Token 调用 userinfo
	reqUreq := httptest.NewRequest(http.MethodGet, "/api/oauth/userinfo", nil)
	reqUreq.Header.Set("Authorization", "Bearer "+accessToken)
	reqUreq.Header.Set("User-Agent", "ureq/2.9.6")
	reqUreq.RemoteAddr = "127.0.0.1:43210"
	recUreq := httptest.NewRecorder()
	protected.ServeHTTP(recUreq, reqUreq)
	if recUreq.Code != http.StatusOK {
		t.Fatalf("期望 Rust ureq 调用返回 200，实为 %d", recUreq.Code)
	}

	// 2. 另一应用 Go HTTP 客户端调用 userinfo
	reqGo := httptest.NewRequest(http.MethodGet, "/api/oauth/userinfo", nil)
	reqGo.Header.Set("Authorization", "Bearer "+accessToken)
	reqGo.Header.Set("User-Agent", "Go-http-client/1.1")
	reqGo.RemoteAddr = "10.0.10.20:51234"
	recGo := httptest.NewRecorder()
	protected.ServeHTTP(recGo, reqGo)
	if recGo.Code != http.StatusOK {
		t.Fatalf("期望 Go HTTP 客户端调用返回 200，实为 %d", recGo.Code)
	}

	var afterBackendCalls database.Session
	if err := db.First(&afterBackendCalls, "id = ?", session.ID).Error; err != nil {
		t.Fatalf("查询会话失败: %v", err)
	}
	if afterBackendCalls.UserAgent != uaEdge {
		t.Errorf("第三方令牌调用不应改写浏览器会话 UA，期望 %q，实为 %q", uaEdge, afterBackendCalls.UserAgent)
	}
	if afterBackendCalls.LastActiveIP != "203.0.113.10" {
		t.Errorf("第三方令牌调用不应改写浏览器会话 IP，期望 203.0.113.10，实为 %q", afterBackendCalls.LastActiveIP)
	}
	if n := countBrowserAudit(t, db); n != 0 {
		t.Fatalf("第三方令牌调用不应产生浏览器变更审计，实际 %d 条", n)
	}

	// 3. 用户随后继续使用原 Edge 浏览器 Cookie 访问 SSO，也不应产生任何变更审计
	reqBrowser := httptest.NewRequest(http.MethodGet, "/api/user/profile", nil)
	reqBrowser.Header.Set("User-Agent", uaEdge)
	reqBrowser.RemoteAddr = "203.0.113.10:50001"
	reqBrowser.AddCookie(&http.Cookie{Name: "sso_session", Value: rawSessionToken})
	recBrowser := httptest.NewRecorder()
	protected.ServeHTTP(recBrowser, reqBrowser)
	if recBrowser.Code != http.StatusOK {
		t.Fatalf("期望浏览器 Cookie 访问返回 200，实为 %d", recBrowser.Code)
	}
	if n := countBrowserAudit(t, db); n != 0 {
		t.Fatalf("浏览器恢复访问全程不应产生变更审计，实际 %d 条", n)
	}

	// 4. 删除会话（模拟登出或后台强退）后，该 OAuth2 令牌必须被拒绝（单点登出联动不破防）
	if err := db.Delete(&database.Session{}, "id = ?", session.ID).Error; err != nil {
		t.Fatalf("删除会话失败: %v", err)
	}
	reqRevoked := httptest.NewRequest(http.MethodGet, "/api/oauth/userinfo", nil)
	reqRevoked.Header.Set("Authorization", "Bearer "+accessToken)
	reqRevoked.Header.Set("User-Agent", "ureq/2.9.6")
	recRevoked := httptest.NewRecorder()
	protected.ServeHTTP(recRevoked, reqRevoked)
	if recRevoked.Code != http.StatusUnauthorized {
		t.Fatalf("关联会话撤销后第三方令牌应返回 401，实为 %d", recRevoked.Code)
	}
}

// Agent 委托 JWT（携带 act 与 sid）由无浏览器 CLI/Agent 调用时，同样不应污染浏览器会话 UA/IP。
func TestAuthenticate_AgentDelegationJWT_DoesNotMutateSession(t *testing.T) {
	m, ts, db := setupAuthMiddlewareTestEnv(t)
	user, session, _ := seedMiddlewareUserAndSession(t, db, uaEdge, "203.0.113.20")

	agentToken, _, err := ts.GenerateAgentAccessToken(service.AgentTokenOptions{
		User:      user,
		SessionID: session.ID,
		Audience:  "agent-client-1",
		Scope:     "openid profile",
		Act: &service.ActorClaim{
			Sub:      "agent-client-1",
			ClientID: "agent-client-1",
			Type:     "agent",
		},
	})
	if err != nil {
		t.Fatalf("签发 Agent 委托令牌失败: %v", err)
	}

	protected := m.Authenticate(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctxUser := UserFromContext(r.Context())
		if ctxUser == nil || ctxUser.ID != user.ID {
			t.Errorf("上下文用户不匹配，期望 %s，实为 %+v", user.ID, ctxUser)
		}
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest(http.MethodGet, "/api/oauth/userinfo", nil)
	req.Header.Set("Authorization", "Bearer "+agentToken)
	req.Header.Set("User-Agent", "curl/8.4.0")
	req.RemoteAddr = "198.51.100.5:39120"
	rec := httptest.NewRecorder()
	protected.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("期望 Agent 委托令牌调用返回 200，实为 %d", rec.Code)
	}

	var reloaded database.Session
	if err := db.First(&reloaded, "id = ?", session.ID).Error; err != nil {
		t.Fatalf("查询会话失败: %v", err)
	}
	if reloaded.UserAgent != uaEdge {
		t.Errorf("Agent 委托令牌不应改写浏览器会话 UA，期望 %q，实为 %q", uaEdge, reloaded.UserAgent)
	}
	if reloaded.LastActiveIP != "203.0.113.20" {
		t.Errorf("Agent 委托令牌不应改写浏览器会话 IP，期望 203.0.113.20，实为 %q", reloaded.LastActiveIP)
	}
	if n := countBrowserAudit(t, db); n != 0 {
		t.Fatalf("Agent 委托令牌调用不应产生浏览器变更审计，实际 %d 条", n)
	}
}

func TestTrackDeviceChange_IgnoresBackendHTTPClientUA(t *testing.T) {
	m, _, db := setupAuthMiddlewareTestEnv(t)
	_, session, _ := seedMiddlewareUserAndSession(t, db, uaEdge, "203.0.113.30")

	req := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	req.Header.Set("User-Agent", "Go-http-client/2.0")
	req.RemoteAddr = "203.0.113.30:55555"

	m.trackDeviceChange(req, session)

	var reloaded database.Session
	if err := db.First(&reloaded, "id = ?", session.ID).Error; err != nil {
		t.Fatalf("查询会话失败: %v", err)
	}
	if reloaded.UserAgent != uaEdge {
		t.Errorf("后端 HTTP 客户端 UA 不应覆写浏览器会话 UA，期望 %q，实为 %q", uaEdge, reloaded.UserAgent)
	}
	if n := countBrowserAudit(t, db); n != 0 {
		t.Fatalf("后端 HTTP 客户端 UA 不应产生浏览器变更审计，实际 %d 条", n)
	}
}

func TestTrackDeviceChange_SilentlyHealsLegacyPollutedSession(t *testing.T) {
	m, _, db := setupAuthMiddlewareTestEnv(t)
	_, session, _ := seedMiddlewareUserAndSession(t, db, "Go-http-client/1.1", "203.0.113.40")

	req := httptest.NewRequest(http.MethodGet, "/api/oauth/authorize", nil)
	req.Header.Set("User-Agent", uaEdge)
	req.RemoteAddr = "203.0.113.40:55556"

	m.trackDeviceChange(req, session)

	var reloaded database.Session
	if err := db.First(&reloaded, "id = ?", session.ID).Error; err != nil {
		t.Fatalf("查询会话失败: %v", err)
	}
	if reloaded.UserAgent != uaEdge {
		t.Errorf("历史被污染会话在真实浏览器访问时应静默恢复 UA，期望 %q，实为 %q", uaEdge, reloaded.UserAgent)
	}
	if n := countBrowserAudit(t, db); n != 0 {
		t.Fatalf("历史污染会话静默恢复不应触发误报审计，实际 %d 条", n)
	}
}
