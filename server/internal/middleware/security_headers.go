package middleware

import (
	"net"
	"net/http"
	"strings"
)

// sensitiveNoStorePrefixes 定义默认禁止代理与浏览器缓存的敏感接口路径前缀。
var sensitiveNoStorePrefixes = []string{
	"/api/auth",
	"/api/oauth",
	"/api/user",
	"/api/admin",
	"/api/social",
	"/api/miniapp",
}

// SecurityHeaders 统一为响应注入安全响应头，并对敏感认证及管理接口默认禁用缓存。
func SecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		h.Set("Permissions-Policy", "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()")
		h.Set("X-Permitted-Cross-Domain-Policies", "none")

		// 仅在非本地 HTTPS 请求上启用 HSTS，避免本地 HTTP 调试被浏览器强制升级。
		if isHTTPSRequest(r) && !isLoopbackHost(r.Host) {
			h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}

		if isSensitiveNoStorePath(r.URL.Path) {
			if h.Get("Cache-Control") == "" {
				h.Set("Cache-Control", "no-store")
			}
			if h.Get("Pragma") == "" {
				h.Set("Pragma", "no-cache")
			}
		}

		next.ServeHTTP(w, r)
	})
}

func isHTTPSRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	if !IsTrustedProxy(r) {
		return false
	}
	return strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https")
}

func isLoopbackHost(rawHost string) bool {
	host := strings.TrimSpace(rawHost)
	if host == "" {
		return false
	}
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.Trim(strings.ToLower(host), "[]")
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

func isSensitiveNoStorePath(path string) bool {
	for _, prefix := range sensitiveNoStorePrefixes {
		if path == prefix || strings.HasPrefix(path, prefix+"/") {
			return true
		}
	}
	return false
}
