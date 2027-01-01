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

	// 3. 测试泛域名回调匹配与安全边界
	t.Run("Wildcard Match And Security Boundaries", func(t *testing.T) {
		wcApp := &database.Application{
			Name:          "Wildcard WebVPN",
			RedirectURIs:  `["https://*.proxy.example.com/__webvpn/callback","https://*.withport.example.com:8443/cb"]`,
			IsLaxRedirect: false,
		}

		// 合法单级/多级子域与精确端口
		valid := []string{
			"https://10-10-0-1-s-p3100.proxy.example.com/__webvpn/callback",
			"https://a.b.proxy.example.com/__webvpn/callback",
			"https://sub.withport.example.com:8443/cb",
		}
		for _, u := range valid {
			if !oauthService.ValidateRedirectURI(wcApp, u) {
				t.Errorf("合法泛域名回调 %s 应通过校验", u)
			}
		}

		// 攻击向量与不匹配用例
		invalid := []string{
			"https://proxy.example.com/__webvpn/callback",                        // 裸根域不匹配 *.proxy.example.com
			"https://evilproxy.example.com/__webvpn/callback",                    // 后缀欺骗
			"https://sub.proxy.example.com/other",                                // 路径不匹配
			"https://sub.proxy.example.com/__webvpn/callback?x=1",                // 多余 query
			"https://sub.proxy.example.com/__webvpn/callback#frag",               // 携带 fragment
			"https://user:pass@sub.proxy.example.com/__webvpn/callback",          // 携带 userinfo
			"https://sub.proxy.example.com/__webvpn/../admin",                    // 路径穿越
			"http://sub.proxy.example.com/__webvpn/callback",                     // 严禁 HTTPS 降级 HTTP
			"https://sub.withport.example.com:9443/cb",                           // 端口不一致
			"https://*.proxy.example.com/__webvpn/callback",                      // 候选 URI 不得含 *
		}
		for _, u := range invalid {
			if oauthService.ValidateRedirectURI(wcApp, u) {
				t.Errorf("非法或越界回调 %s 必须被拒绝", u)
			}
		}

		// 自适应 HTTPS 升级：仅注册了 https://*.proxy.example.com 时，传入 http:// 应自动升级为 https://
		upgraded := oauthService.AdaptiveUpgradeHTTPS(wcApp, "http://10-10-0-1-s-p3100.proxy.example.com/__webvpn/callback")
		if upgraded != "https://10-10-0-1-s-p3100.proxy.example.com/__webvpn/callback" {
			t.Errorf("期望泛域名自适应升级为 HTTPS，实际 %s", upgraded)
		}

		// 宽松模式下，注册为 https://*. 也严禁降级 HTTP
		wcApp.IsLaxRedirect = true
		if oauthService.ValidateRedirectURI(wcApp, "http://sub.proxy.example.com/__webvpn/callback") {
			t.Error("宽松模式下泛域名 HTTPS 模板也禁止降级为明文 HTTP")
		}
		if !oauthService.ValidateRedirectURI(wcApp, "https://sub.proxy.example.com/any/path?ok=1") {
			t.Error("宽松模式下合法 HTTPS 子域任意路径应放行")
		}

		// 缺省 redirect_uri 必须跳过泛域名模板
		if got := FirstConcreteRedirectURI(`["https://*.proxy.example.com/cb","https://proxy.example.com/cb"]`); got != "https://proxy.example.com/cb" {
			t.Errorf("期望跳过泛域名并返回具体地址，实际 %q", got)
		}
		if got := FirstConcreteRedirectURI(`["https://*.proxy.example.com/cb"]`); got != "" {
			t.Errorf("全部为泛域名时应返回空串，实际 %q", got)
		}
	})

	// 4. 测试泛域名模式注册合法性校验与 DCR 禁泛配
	t.Run("ValidateRegisteredRedirectURI", func(t *testing.T) {
		badPatterns := []string{
			"https://*",
			"https://*.com/cb",
			"https://*.com.cn/cb",
			"https://*.github.io/cb",
			"https://a.*.example.com/cb",
			"https://*.127.0.0.1/cb",
			"https://*.localhost/cb",
			"https://sub.example.com/*",
			"https://user@*.example.com/cb",
			"https://*.example.com/cb#frag",
		}
		for _, p := range badPatterns {
			if err := ValidateRegisteredRedirectURI(p, true); err == nil {
				t.Errorf("危险泛域名模式 %s 应被拒绝", p)
			}
		}
		if err := ValidateRegisteredRedirectURI("https://*.proxy.example.com/__webvpn/callback", true); err != nil {
			t.Errorf("合法泛域名模式应放行，实际报错: %v", err)
		}
		if err := ValidateRegisteredRedirectURI("https://*.proxy.example.com/__webvpn/callback", false); err == nil {
			t.Error("动态注册客户端（allowWildcard=false）必须拒绝泛域名")
		}
	})

	// 5. 测试登出/中继 Origin 泛域名匹配
	t.Run("MatchRedirectOriginPattern", func(t *testing.T) {
		pattern := "https://*.proxy.example.com/__webvpn/callback"
		if !MatchRedirectOriginPattern(pattern, "https://node1.proxy.example.com/logout-done") {
			t.Error("期望同协议合法子域 Origin 匹配成功")
		}
		if MatchRedirectOriginPattern(pattern, "http://node1.proxy.example.com/logout-done") {
			t.Error("协议不匹配应拒绝")
		}
		if MatchRedirectOriginPattern(pattern, "https://proxy.example.com/logout-done") {
			t.Error("裸根域应拒绝")
		}
		if MatchRedirectOriginPattern(pattern, "https://evilproxy.example.com/logout-done") {
			t.Error("后缀欺骗应拒绝")
		}
	})
}
