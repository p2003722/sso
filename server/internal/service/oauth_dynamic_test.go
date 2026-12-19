package service

import (
	"testing"

	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

// setupOAuthDynTestEnv 建立带 applications 表的内存库，供动态注册测试使用。
func setupOAuthDynTestEnv(t *testing.T) *OAuthService {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("打开内存数据库失败: %v", err)
	}
	if err := db.AutoMigrate(&database.Application{}); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}
	return NewOAuthService(db)
}

// TestRegisterClientDynamic_Confidential 验证机密客户端注册：下发明文 secret、库内只存哈希。
func TestRegisterClientDynamic_Confidential(t *testing.T) {
	svc := setupOAuthDynTestEnv(t)

	app, secret, err := svc.RegisterClientDynamic(DynamicClientMetadata{
		RedirectURIs:            []string{"https://mcp.example.com/callback"},
		ClientName:              "My MCP Client",
		TokenEndpointAuthMethod: "client_secret_post",
		Scope:                   "openid profile",
	})
	if err != nil {
		t.Fatalf("注册机密客户端失败: %v", err)
	}
	if !app.IsConfidential {
		t.Fatal("client_secret_post 应注册为机密客户端")
	}
	if secret == "" {
		t.Fatal("机密客户端应下发明文 secret")
	}
	if app.ClientSecretHash == secret {
		t.Fatal("库内不应存明文 secret，应为哈希")
	}
	if app.ClientID == "" {
		t.Fatal("应分配 client_id")
	}
}

// TestRegisterClientDynamic_Public 验证公开客户端（auth_method=none）：不下发 secret。
func TestRegisterClientDynamic_Public(t *testing.T) {
	svc := setupOAuthDynTestEnv(t)

	app, secret, err := svc.RegisterClientDynamic(DynamicClientMetadata{
		RedirectURIs:            []string{"http://localhost:3000/callback"},
		ClientName:              "Public SPA",
		TokenEndpointAuthMethod: "none",
	})
	if err != nil {
		t.Fatalf("注册公开客户端失败: %v", err)
	}
	if app.IsConfidential {
		t.Fatal("auth_method=none 应注册为公开客户端")
	}
	if secret != "" {
		t.Fatal("公开客户端不应下发 secret")
	}
}

// TestRegisterClientDynamic_Validation 验证入参校验：缺 redirect_uris、非法 URI 均被拒绝。
func TestRegisterClientDynamic_Validation(t *testing.T) {
	svc := setupOAuthDynTestEnv(t)

	t.Run("缺少 redirect_uris", func(t *testing.T) {
		_, _, err := svc.RegisterClientDynamic(DynamicClientMetadata{ClientName: "x"})
		if err == nil {
			t.Fatal("缺少 redirect_uris 应报错")
		}
	})

	t.Run("非法 redirect_uri", func(t *testing.T) {
		for _, bad := range []string{"not-a-url", "ftp://example.com/cb", "://missing-scheme"} {
			_, _, err := svc.RegisterClientDynamic(DynamicClientMetadata{
				RedirectURIs: []string{bad},
			})
			if err == nil {
				t.Fatalf("非法 redirect_uri %q 应报错", bad)
			}
		}
	})

	t.Run("合法 http/https 通过", func(t *testing.T) {
		_, _, err := svc.RegisterClientDynamic(DynamicClientMetadata{
			RedirectURIs: []string{"https://a.com/cb", "http://localhost:8080/cb"},
		})
		if err != nil {
			t.Fatalf("合法 redirect_uris 不应报错: %v", err)
		}
	})
}

// TestRegisterClientDynamic_Defaults 验证默认值：scope 缺省补 OIDC 三件套，appType=universal。
func TestRegisterClientDynamic_Defaults(t *testing.T) {
	svc := setupOAuthDynTestEnv(t)

	app, _, err := svc.RegisterClientDynamic(DynamicClientMetadata{
		RedirectURIs:            []string{"https://a.com/cb"},
		TokenEndpointAuthMethod: "client_secret_basic",
	})
	if err != nil {
		t.Fatalf("注册失败: %v", err)
	}
	if app.AppType != "universal" {
		t.Fatalf("appType 应为 universal，实际 %s", app.AppType)
	}
	// scope 缺省应包含 openid/profile/email
	if app.AllowedScopes == "" || app.AllowedScopes == "[]" {
		t.Fatal("scope 缺省应补默认值，不应为空")
	}
	// 动态注册不应开启自动建号
	if app.AllowAutoRegister {
		t.Fatal("动态注册客户端不应默认开启自动建号")
	}
}
