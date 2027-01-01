package middleware

import (
	"net/http"
	"net/url"
	"strings"
)

func isPublicOAuthCORSPath(path string) bool {
	return strings.HasPrefix(path, "/.well-known/") ||
		path == "/api/oauth/token" ||
		path == "/api/oauth/userinfo" ||
		path == "/api/oauth/token/revoke" ||
		path == "/api/oauth/introspect" ||
		path == "/api/oauth/device_authorization"
}

// CORSMiddleware 处理跨域资源共享响应头。
// 第一方源（frontendURL 与管理员显式配置的 additionalOrigins）允许携带凭证（Allow-Credentials: true）；
// 第三方 OAuth 应用 HomepageURL 仅对无 Cookie 的公开 OAuth/OIDC 协议端点开放无凭证 CORS，
// 防止同父域子应用带管理员 sso_session Cookie 跨域读取门户敏感接口。
func CORSMiddleware(frontendURLFunc func() string, firstPartyOriginsFunc func() []string, thirdPartyAppOriginsFunc func() []string, isDev bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := strings.TrimSpace(r.Header.Get("Origin"))
			frontendURL := strings.TrimRight(frontendURLFunc(), "/")
			firstPartyOrigins := firstPartyOriginsFunc()

			w.Header().Add("Vary", "Origin")

			isFirstParty := false
			isThirdPartyAllowed := false
			if origin != "" {
				isFirstParty = origin == frontendURL
				if !isFirstParty {
					for _, o := range firstPartyOrigins {
						if strings.TrimRight(strings.TrimSpace(o), "/") == origin {
							isFirstParty = true
							break
						}
					}
				}
				if !isFirstParty && isDev {
					isFirstParty = isLocalhostOrigin(origin)
				}
				if !isFirstParty && thirdPartyAppOriginsFunc != nil && isPublicOAuthCORSPath(r.URL.Path) {
					for _, o := range thirdPartyAppOriginsFunc() {
						if strings.TrimRight(strings.TrimSpace(o), "/") == origin {
							isThirdPartyAllowed = true
							break
						}
					}
				}
			}

			if isFirstParty {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Access-Control-Allow-Credentials", "true")
			} else if isThirdPartyAllowed {
				w.Header().Set("Access-Control-Allow-Origin", origin)
			}
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, PATCH")
			w.Header().Set("Access-Control-Allow-Headers", "Accept, Authorization, Content-Type, X-Requested-With, X-Timestamp, X-Nonce, X-Signature, X-Body-Hash, X-Web-Ticket")
			w.Header().Set("Access-Control-Max-Age", "86400")

			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

func isLocalhostOrigin(origin string) bool {
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "localhost" || host == "127.0.0.1"
}
