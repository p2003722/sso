package middleware

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSecurityHeaders_GlobalAndNoStore(t *testing.T) {
	okHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	wrapped := SecurityHeaders(okHandler)

	// 1. 敏感认证路径应携带通用安全头与 no-store，本地 HTTP 不应下发 HSTS。
	reqAuth := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/auth/login", nil)
	recAuth := httptest.NewRecorder()
	wrapped.ServeHTTP(recAuth, reqAuth)

	if recAuth.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("缺少 X-Content-Type-Options: nosniff，实际 %q", recAuth.Header().Get("X-Content-Type-Options"))
	}
	if recAuth.Header().Get("X-Frame-Options") != "DENY" {
		t.Fatalf("缺少 X-Frame-Options: DENY，实际 %q", recAuth.Header().Get("X-Frame-Options"))
	}
	if recAuth.Header().Get("Referrer-Policy") != "strict-origin-when-cross-origin" {
		t.Fatalf("缺少 Referrer-Policy，实际 %q", recAuth.Header().Get("Referrer-Policy"))
	}
	if recAuth.Header().Get("Permissions-Policy") == "" {
		t.Fatal("缺少 Permissions-Policy 响应头")
	}
	if recAuth.Header().Get("X-Permitted-Cross-Domain-Policies") != "none" {
		t.Fatalf("缺少 X-Permitted-Cross-Domain-Policies: none")
	}
	if recAuth.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("敏感路由 /api/auth/login 期望 Cache-Control: no-store，实际 %q", recAuth.Header().Get("Cache-Control"))
	}
	if recAuth.Header().Get("Pragma") != "no-cache" {
		t.Fatalf("敏感路由 /api/auth/login 期望 Pragma: no-cache，实际 %q", recAuth.Header().Get("Pragma"))
	}
	if recAuth.Header().Get("Strict-Transport-Security") != "" {
		t.Fatalf("本地 HTTP 请求不应下发 HSTS，实际 %q", recAuth.Header().Get("Strict-Transport-Security"))
	}

	// 2. /health 应保留基础安全头，但不得被强制加上 no-store。
	reqHealth := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/health", nil)
	recHealth := httptest.NewRecorder()
	wrapped.ServeHTTP(recHealth, reqHealth)
	if recHealth.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("/health 缺少 X-Content-Type-Options")
	}
	if recHealth.Header().Get("Cache-Control") != "" {
		t.Fatalf("/health 不应被强制添加 Cache-Control，实际 %q", recHealth.Header().Get("Cache-Control"))
	}

	// 3. 公网 HTTPS 请求（含 X-Forwarded-Proto 或 TLS）应注入 HSTS。
	reqTLS := httptest.NewRequest(http.MethodGet, "https://sso.example.com/api/oauth/authorize", nil)
	reqTLS.TLS = &tls.ConnectionState{}
	recTLS := httptest.NewRecorder()
	wrapped.ServeHTTP(recTLS, reqTLS)
	if recTLS.Header().Get("Strict-Transport-Security") != "max-age=31536000; includeSubDomains" {
		t.Fatalf("公网 HTTPS 请求缺少 HSTS，实际 %q", recTLS.Header().Get("Strict-Transport-Security"))
	}
	if recTLS.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("/api/oauth/authorize 缺少 Cache-Control: no-store")
	}

	// 3b. 未受信直连对端伪造 X-Forwarded-Proto: https 时不应下发 HSTS。
	SetTrustedProxies(nil)
	reqUntrustedProxy := httptest.NewRequest(http.MethodGet, "http://sso.example.com/api/user/profile", nil)
	reqUntrustedProxy.RemoteAddr = "203.0.113.10:12345"
	reqUntrustedProxy.Header.Set("X-Forwarded-Proto", "https")
	recUntrusted := httptest.NewRecorder()
	wrapped.ServeHTTP(recUntrusted, reqUntrustedProxy)
	if recUntrusted.Header().Get("Strict-Transport-Security") != "" {
		t.Fatalf("未受信代理伪造 X-Forwarded-Proto 不应下发 HSTS，实际 %q", recUntrusted.Header().Get("Strict-Transport-Security"))
	}

	// 3c. 可信反向代理转发 HTTPS 请求应注入 HSTS。
	SetTrustedProxies([]string{"127.0.0.1/32"})
	t.Cleanup(func() { SetTrustedProxies(nil) })
	reqProxyHTTPS := httptest.NewRequest(http.MethodGet, "http://sso.example.com/api/user/profile", nil)
	reqProxyHTTPS.RemoteAddr = "127.0.0.1:43210"
	reqProxyHTTPS.Header.Set("X-Forwarded-Proto", "https")
	recProxyHTTPS := httptest.NewRecorder()
	wrapped.ServeHTTP(recProxyHTTPS, reqProxyHTTPS)
	if recProxyHTTPS.Header().Get("Strict-Transport-Security") != "max-age=31536000; includeSubDomains" {
		t.Fatalf("反代 HTTPS 请求缺少 HSTS，实际 %q", recProxyHTTPS.Header().Get("Strict-Transport-Security"))
	}

	// 4. 本地 HTTPS 回环请求不误下发 HSTS。
	reqLocalHTTPS := httptest.NewRequest(http.MethodGet, "https://localhost:8080/api/auth/me", nil)
	reqLocalHTTPS.Header.Set("X-Forwarded-Proto", "https")
	recLocalHTTPS := httptest.NewRecorder()
	wrapped.ServeHTTP(recLocalHTTPS, reqLocalHTTPS)
	if recLocalHTTPS.Header().Get("Strict-Transport-Security") != "" {
		t.Fatalf("本地 localhost HTTPS 不应下发 HSTS，实际 %q", recLocalHTTPS.Header().Get("Strict-Transport-Security"))
	}
}
