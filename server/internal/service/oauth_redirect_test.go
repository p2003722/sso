package service

import (
	"testing"

	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestValidateRedirectURI(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("Failed to open memory DB: %v", err)
	}

	oauthService := NewOAuthService(db)

	app := &database.Application{
		Name:          "Test App",
		RedirectURIs:  `["http://example.com/callback","https://another.org:8080/oauth"]`,
		IsLaxRedirect: false,
	}

	// 1. 测试严格模式 (IsLaxRedirect = false)
	t.Run("Strict Match", func(t *testing.T) {
		app.IsLaxRedirect = false

		// 完全一致的匹配
		if !oauthService.ValidateRedirectURI(app, "http://example.com/callback") {
			t.Error("Expected true for exact redirect URI in strict mode")
		}

		// 协议不同
		if oauthService.ValidateRedirectURI(app, "https://example.com/callback") {
			t.Error("Expected false for protocol mismatch in strict mode")
		}

		// 路径不同
		if oauthService.ValidateRedirectURI(app, "http://example.com/callback/path") {
			t.Error("Expected false for path mismatch in strict mode")
		}

		// 端口不同
		if oauthService.ValidateRedirectURI(app, "http://example.com:8080/callback") {
			t.Error("Expected false for port mismatch in strict mode")
		}
	})

	// 2. 测试宽松模式 (IsLaxRedirect = true)
	t.Run("Lax Match", func(t *testing.T) {
		app.IsLaxRedirect = true

		// 完全一致的匹配
		if !oauthService.ValidateRedirectURI(app, "http://example.com/callback") {
			t.Error("Expected true for exact redirect URI in lax mode")
		}

		// 协议不同 (HTTP -> HTTPS)
		if !oauthService.ValidateRedirectURI(app, "https://example.com/callback") {
			t.Error("Expected true for protocol mismatch in lax mode")
		}

		// 路径不同 (callback -> callback/subpath)
		if !oauthService.ValidateRedirectURI(app, "http://example.com/callback/subpath") {
			t.Error("Expected true for path mismatch in lax mode")
		}

		// 不同的域名
		if oauthService.ValidateRedirectURI(app, "http://badexample.com/callback") {
			t.Error("Expected false for domain mismatch in lax mode")
		}

		// 带端口号匹配：必须端口号一致才视为相同 host
		if !oauthService.ValidateRedirectURI(app, "http://another.org:8080/oauth/lax") {
			t.Error("Expected true for host matching with port in lax mode")
		}
		if oauthService.ValidateRedirectURI(app, "http://another.org:9090/oauth/lax") {
			t.Error("Expected false for port mismatch even in lax mode")
		}
	})
}
