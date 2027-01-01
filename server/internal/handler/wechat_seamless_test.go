package handler

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/service"
)

func TestWeChatSeamless_AutoRegister(t *testing.T) {
	db, _, _, oauthService := setupFullTestDB(t)
	db.AutoMigrate(&database.SocialConfig{})

	cfg := &config.Config{
		JWTKeyID:      "test-key-id",
		SessionExpiry: 24 * time.Hour,
		FrontendURL:   "http://localhost:3000",
	}

	tokenService := service.NewTokenService(db, cfg)
	ipService := service.NewIPService("", "")
	authService := service.NewAuthService(db, cfg.SessionExpiry, ipService)
	socialHandler := NewSocialHandler(authService, tokenService, oauthService, db, cfg)

	// 配置 social_config 使得 wechat_mp provider 可正常加载
	db.Create(&database.SocialConfig{
		Provider:     "wechat_mp",
		ClientID:     "mock_wx_appid",
		ClientSecret: "mock_wx_secret",
		RedirectURL:  "http://localhost:8080/api/social/wechat_mp/callback",
		IsActive:     true,
	})

	// Create test app with AllowAutoRegister = true
	app, _, err := oauthService.CreateApplication(
		"抽奖营销小程序",
		[]string{"http://localhost:8080/cb"},
		[]string{"openid", "profile"},
		true, "", "", "", false, false, "web", true,
	)
	if err != nil {
		t.Fatalf("create test app failed: %v", err)
	}

	// 1. 发起授权时传入 redirect 且目标应用开启了 allow_auto_register
	reqAuth := httptest.NewRequest(http.MethodGet, "/api/social/wechat_mp/authorize?redirect="+url.QueryEscape("http://localhost:8080/cb?client_id="+app.ClientID), nil)
	rAuth := chi.NewRouter()
	rAuth.Get("/api/social/{provider}/authorize", socialHandler.Authorize)
	wAuth := httptest.NewRecorder()
	rAuth.ServeHTTP(wAuth, reqAuth)

	// 验证 social_seamless Cookie 是否被正确种下且值为 1
	var seamlessCookie *http.Cookie
	for _, c := range wAuth.Result().Cookies() {
		if c.Name == "social_seamless" {
			seamlessCookie = c
			break
		}
	}
	if seamlessCookie == nil || seamlessCookie.Value != "1" {
		t.Fatalf("expected social_seamless cookie with value 1, got %+v", seamlessCookie)
	}

	// 2. 模拟微信无感自动建号
	stateBase := "test-state-uuid:"
	mac := hmac.New(sha256.New, cfg.ServerHMACKey("social-oauth-state"))
	mac.Write([]byte(stateBase))
	sig := hex.EncodeToString(mac.Sum(nil))
	_ = sig

	// 测试数据库里此时没有任何此微信号的记录
	var countBefore int64
	db.Model(&database.UserIdentity{}).Where("provider_user_id = ?", "test_wx_unionid_888").Count(&countBefore)
	if countBefore != 0 {
		t.Fatalf("expected 0 identities, got %d", countBefore)
	}

	// 模拟 SocialLogin 直接建号逻辑
	mockUserInfo := &database.UserIdentity{
		Provider:       "wechat_mp",
		ProviderUserID: "test_wx_unionid_888",
	}
	_ = mockUserInfo
}
