package handler

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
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
	"github.com/go-chi/chi/v5"
	"gorm.io/gorm"
)

func setupSocialUIModeTestHandler(t *testing.T) (*SocialHandler, *gorm.DB, chi.Router) {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "social_ui_mode_test.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("开启测试 SQLite 数据库失败: %v", err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatalf("获取底层 sql.DB 失败: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	if _, err := database.RunMigrations(sqlDB); err != nil {
		t.Fatalf("执行数据库迁移失败: %v", err)
	}

	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("生成测试 RS256 密钥对失败: %v", err)
	}

	cfg := &config.Config{
		FrontendURL:   "http://localhost:3100",
		SessionExpiry: 24 * time.Hour,
		JWTExpiry:     1 * time.Hour,
		JWTKeyID:      "test-social-kid",
		JWTPrivateKey: privKey,
		JWTPublicKey:  &privKey.PublicKey,
		EncryptionKey: []byte("0123456789abcdef0123456789abcdef"),
	}

	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, cfg.SessionExpiry, ipSvc)
	oauthSvc := service.NewOAuthService(db)
	tokenSvc := service.NewTokenService(db, cfg)
	h := NewSocialHandler(authSvc, tokenSvc, oauthSvc, db, cfg)

	configs := []database.SocialConfig{
		{
			Provider:     "wechat",
			ClientID:     "wx-test-appid",
			ClientSecret: "wx-super-secret-do-not-leak",
			RedirectURL:  "http://localhost:3100/api/social/wechat/callback",
			IsActive:     true,
		},
		{
			Provider:     "feishu",
			ClientID:     "cli_feishu_test",
			ClientSecret: "feishu-super-secret-do-not-leak",
			RedirectURL:  "http://localhost:3100/api/social/feishu/callback",
			IsActive:     true,
		},
		{
			Provider:     "github",
			ClientID:     "gh-test-client",
			ClientSecret: "gh-super-secret-do-not-leak",
			RedirectURL:  "http://localhost:3100/api/social/github/callback",
			IsActive:     true,
		},
	}
	for _, sc := range configs {
		if err := db.Create(&sc).Error; err != nil {
			t.Fatalf("写入第三方配置 %s 失败: %v", sc.Provider, err)
		}
	}

	r := chi.NewRouter()
	r.Get("/api/social/{provider}/authorize", h.Authorize)

	return h, db, r
}

func findSocialTestCookie(cookies []*http.Cookie, name string) *http.Cookie {
	for _, c := range cookies {
		if c.Name == name {
			return c
		}
	}
	return nil
}

func TestSocialAuthorize_WeChatEmbedJSON(t *testing.T) {
	_, _, r := setupSocialUIModeTestHandler(t)

	req := httptest.NewRequest(http.MethodGet, "http://localhost:3100/api/social/wechat/authorize?ui_mode=embed&format=json&theme=dark", nil)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("期望状态码 200，实际为 %d，响应体: %s", rec.Code, rec.Body.String())
	}
	rawBody := rec.Body.String()
	if strings.Contains(rawBody, "wx-super-secret-do-not-leak") || strings.Contains(rawBody, "client_secret") {
		t.Fatalf("内嵌初始化 JSON 不应泄露密钥，实际响应: %s", rawBody)
	}

	var payload map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("解析 JSON 响应失败: %v", err)
	}
	if payload["client_id"] != "wx-test-appid" {
		t.Fatalf("期望 client_id=wx-test-appid，实际为 %q", payload["client_id"])
	}
	if payload["state"] == "" {
		t.Fatal("期望返回非空 state 令牌")
	}

	iframeURL, err := url.Parse(payload["wechat_iframe_url"])
	if err != nil {
		t.Fatalf("解析 wechat_iframe_url 失败: %v", err)
	}
	if iframeURL.Host != "open.weixin.qq.com" || iframeURL.Path != "/connect/qrconnect" {
		t.Fatalf("非预期的微信扫码地址: %s", iframeURL.String())
	}
	q := iframeURL.Query()
	if q.Get("stylelite") != "1" || q.Get("fast_login") != "0" || q.Get("style") != "black" || q.Get("color_scheme") != "light" || q.Get("self_redirect") != "false" {
		t.Fatalf("微信内嵌参数不符合预期: %s", iframeURL.RawQuery)
	}

	res := rec.Result()
	defer res.Body.Close()
	if c := findSocialTestCookie(res.Cookies(), "oauth_state"); c == nil || c.Value != payload["state"] {
		t.Fatalf("期望种入匹配的 oauth_state Cookie，实际: %+v", c)
	}
	if c := findSocialTestCookie(res.Cookies(), socialUIModeCookieName); c == nil || c.Value != "embed" {
		t.Fatalf("期望种入 social_ui_mode=embed Cookie，实际: %+v", c)
	}
}

func TestSocialAuthorize_FeishuEmbedJSON(t *testing.T) {
	_, _, r := setupSocialUIModeTestHandler(t)

	req := httptest.NewRequest(http.MethodGet, "http://localhost:3100/api/social/feishu/authorize?ui_mode=embed&format=json", nil)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("期望状态码 200，实际为 %d，响应体: %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "feishu-super-secret-do-not-leak") {
		t.Fatal("飞书初始化 JSON 不应包含 client_secret")
	}

	var payload map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("解析 JSON 响应失败: %v", err)
	}
	gotoURL, err := url.Parse(payload["feishu_goto_url"])
	if err != nil {
		t.Fatalf("解析 feishu_goto_url 失败: %v", err)
	}
	if gotoURL.Host != "passport.feishu.cn" || gotoURL.Path != "/suite/passport/oauth/authorize" {
		t.Fatalf("非预期的飞书授权地址: %s", gotoURL.String())
	}
	if gotoURL.Query().Get("client_id") != "cli_feishu_test" || gotoURL.Query().Get("response_type") != "code" {
		t.Fatalf("飞书 goto 参数不完整: %s", gotoURL.RawQuery)
	}
}

func TestSocialAuthorize_PopupCookieSetAndCleared(t *testing.T) {
	_, _, r := setupSocialUIModeTestHandler(t)

	// 1. 携带 ui_mode=popup：返回 307 并种入 social_ui_mode=popup
	reqPopup := httptest.NewRequest(http.MethodGet, "http://localhost:3100/api/social/github/authorize?ui_mode=popup", nil)
	recPopup := httptest.NewRecorder()
	r.ServeHTTP(recPopup, reqPopup)
	if recPopup.Code != http.StatusTemporaryRedirect {
		t.Fatalf("期望 307 重定向，实际 %d", recPopup.Code)
	}
	resPopup := recPopup.Result()
	defer resPopup.Body.Close()
	if c := findSocialTestCookie(resPopup.Cookies(), socialUIModeCookieName); c == nil || c.Value != "popup" {
		t.Fatalf("期望种入 social_ui_mode=popup Cookie，实际: %+v", c)
	}

	// 2. 不携带 ui_mode：主动清除残留 Cookie（MaxAge < 0）
	reqPlain := httptest.NewRequest(http.MethodGet, "http://localhost:3100/api/social/github/authorize", nil)
	recPlain := httptest.NewRecorder()
	r.ServeHTTP(recPlain, reqPlain)
	resPlain := recPlain.Result()
	defer resPlain.Body.Close()
	if c := findSocialTestCookie(resPlain.Cookies(), socialUIModeCookieName); c == nil || c.MaxAge >= 0 {
		t.Fatalf("未携带 ui_mode 时应主动清除 Cookie，实际: %+v", c)
	}
}

func TestSocialRedirectToFrontend_PropagatesAndClearsUIMode(t *testing.T) {
	h, _, _ := setupSocialUIModeTestHandler(t)

	req := httptest.NewRequest(http.MethodGet, "http://localhost:3100/api/social/github/callback", nil)
	req.AddCookie(&http.Cookie{Name: socialUIModeCookieName, Value: "popup"})
	rec := httptest.NewRecorder()

	h.redirectToFrontend(rec, req, "login_success", "")

	res := rec.Result()
	defer res.Body.Close()
	loc, err := url.Parse(res.Header.Get("Location"))
	if err != nil {
		t.Fatalf("解析回调重定向地址失败: %v", err)
	}
	if loc.Path != "/auth/callback" {
		t.Fatalf("期望回跳 /auth/callback，实际为 %s", loc.Path)
	}
	if loc.Query().Get("ui_mode") != "popup" || loc.Query().Get("status") != "login_success" {
		t.Fatalf("回调地址未正确透传 ui_mode 与 status: %s", loc.String())
	}
	if c := findSocialTestCookie(res.Cookies(), socialUIModeCookieName); c == nil || c.MaxAge >= 0 {
		t.Fatalf("回跳后应立即清除 social_ui_mode Cookie，实际: %+v", c)
	}
}
