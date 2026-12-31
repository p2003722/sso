package middleware

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"strings"
	"time"

	"sso-server/internal/database"
	"sso-server/internal/service"

	"gorm.io/gorm"
)

type contextKey string

const (
	// UserContextKey is the context key for the authenticated user.
	UserContextKey contextKey = "user"
	// SessionContextKey is the context key for the current session.
	SessionContextKey contextKey = "session"
)

// AuthMiddleware extracts session from cookie or Bearer token and sets user in context.
type AuthMiddleware struct {
	authService  *service.AuthService
	tokenService *service.TokenService
	db           *gorm.DB
}

// NewAuthMiddleware creates a new AuthMiddleware.
func NewAuthMiddleware(authService *service.AuthService, tokenService *service.TokenService, db *gorm.DB) *AuthMiddleware {
	return &AuthMiddleware{
		authService:  authService,
		tokenService: tokenService,
		db:           db,
	}
}

// Authenticate is middleware that requires a valid session or JWT.
func (m *AuthMiddleware) Authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, session := m.extractAuth(w, r)
		if user == nil {
			writeJSONError(w, http.StatusUnauthorized, `{"code":"UNAUTHORIZED","error":"未授权或会话已过期"}`)
			return
		}

		ctx := context.WithValue(r.Context(), UserContextKey, user)
		if session != nil {
			ctx = context.WithValue(ctx, SessionContextKey, session)
		}
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// OptionalAuth is middleware that sets user in context if authenticated, but doesn't require it.
func (m *AuthMiddleware) OptionalAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, session := m.extractAuth(w, r)
		ctx := r.Context()
		if user != nil {
			ctx = context.WithValue(ctx, UserContextKey, user)
			if session != nil {
				ctx = context.WithValue(ctx, SessionContextKey, session)
			}
		}
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// AdminOnly is middleware that requires the user to have the admin role.
func (m *AuthMiddleware) AdminOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user := UserFromContext(r.Context())
		if user == nil || user.Role != "admin" {
			writeJSONError(w, http.StatusForbidden, `{"code":"FORBIDDEN","error":"无权访问此资源"}`)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (m *AuthMiddleware) extractAuth(w http.ResponseWriter, r *http.Request) (*database.User, *database.Session) {
	ip := extractIP(r)

	// Extract and verify Device ID
	var deviceID string
	deviceCookie, err := r.Cookie("device_id")
	if err == nil && deviceCookie != nil {
		if rawDeviceID, valid := m.authService.VerifyDeviceID(deviceCookie.Value); valid {
			deviceID = rawDeviceID
		}
	}

	// Try session cookie first
	cookie, err := r.Cookie("sso_session")
	if err == nil && cookie.Value != "" {
		user, session, extended, err := m.authService.ValidateSession(cookie.Value, ip, deviceID)
		if err == nil {
			if extended {
				m.setSessionCookie(w, r, cookie.Value, m.authService.GetSessionExpiry())
			}
			m.trackDeviceChange(r, session)
			return user, session
		}
		// 任意 Cookie 会话失效（过期、被撤销或劫持）均主动清除无效 sso_session，避免首页反复重定向死循环
		m.clearSessionCookie(w, r)
	}

	// Try Bearer token
	authHeader := r.Header.Get("Authorization")
	var tokenStr string
	if strings.HasPrefix(authHeader, "Bearer ") {
		tokenStr = strings.TrimPrefix(authHeader, "Bearer ")
	} else {
		// Fallback: try to extract from query parameters (useful for GET redirects like social link/oauth authorize)
		tokenStr = r.URL.Query().Get("token")
		if tokenStr == "" {
			tokenStr = r.URL.Query().Get("access_token")
		}
	}

	if tokenStr != "" {
		// 1. Try to validate it as a stateful session token (UUID-based session token)
		user, session, extended, err := m.authService.ValidateSession(tokenStr, ip, "")
		if err == nil {
			if extended {
				m.setSessionCookie(w, r, tokenStr, m.authService.GetSessionExpiry())
			}
			m.trackDeviceChange(r, session)
			return user, session
		} else if err.Error() == "session_hijacked" {
			m.clearSessionCookie(w, r)
		}

		// 2. Fallback to JWT validation (which could contain a stateful session ID in claims)
		claims, err := m.tokenService.ValidateAccessToken(tokenStr)
		if err == nil {
			if claims.SessionID != "" {
				// 第三方 OAuth2 应用令牌（带 aud）或 Agent 委托令牌（带 act）通常由应用后端或 CLI/Agent 发起请求，
				// 仅需校验关联浏览器会话是否仍有效（保障单点登出与强退会话生效），
				// 不应将应用后端的 IP / User-Agent 写入用户浏览器会话，也不应触发浏览器变更审计。
				if len(claims.Audience) > 0 || claims.Act != nil {
					user, session, err := m.authService.CheckSessionByID(claims.SessionID)
					if err == nil {
						return user, session
					}
					return nil, nil
				}

				// 第一方 SSO 会话 JWT：按原逻辑校验并更新设备/浏览器状态。
				// Since claims.SessionID is the session UUID (not the raw session token), we validate by ID.
				user, session, err := m.authService.ValidateSessionByID(claims.SessionID, ip, "")
				if err == nil {
					m.trackDeviceChange(r, session)
					return user, session
				} else if err.Error() == "session_hijacked" {
					m.clearSessionCookie(w, r)
				}
				// If the session has been revoked or expired, the token is invalid
				return nil, nil
			}

			// Purely stateless validation (e.g. for app tokens without an active browser session)
			user, err := m.authService.GetUserByID(claims.UserID)
			if err == nil {
				return user, nil
			}
		}
	}

	return nil, nil
}

func (m *AuthMiddleware) clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	cookieSecure := true
	cookieSameSite := http.SameSiteNoneMode
	if m.isLocalhost(r) {
		cookieSecure = false
		cookieSameSite = http.SameSiteLaxMode
	}

	http.SetCookie(w, &http.Cookie{
		Name:     "sso_session",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: cookieSameSite,
		Secure:   cookieSecure,
	})
}

// setSessionCookie writes the session cookie with the new expiration time.
func (m *AuthMiddleware) setSessionCookie(w http.ResponseWriter, r *http.Request, token string, expiry time.Duration) {
	cookieSecure := true
	cookieSameSite := http.SameSiteNoneMode
	if m.isLocalhost(r) {
		cookieSecure = false
		cookieSameSite = http.SameSiteLaxMode
	}

	http.SetCookie(w, &http.Cookie{
		Name:     "sso_session",
		Value:    token,
		Path:     "/",
		MaxAge:   int(expiry.Seconds()),
		HttpOnly: true,
		SameSite: cookieSameSite,
		Secure:   cookieSecure,
	})
}

// isLocalhost checks if the request is to localhost or a private LAN IP on a non-secure connection.
func (m *AuthMiddleware) isLocalhost(r *http.Request) bool {
	trusted := IsTrustedProxy(r)
	host := r.Host
	if trusted {
		if xfh := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); xfh != "" {
			host = strings.TrimSpace(strings.Split(xfh, ",")[0])
		}
	}
	if shost, _, err := net.SplitHostPort(host); err == nil {
		host = shost
	}
	host = strings.Trim(strings.ToLower(host), "[]")

	// 1. If localhost/loopback
	for _, prefix := range []string{"localhost", "127.0.0.1", "::1"} {
		if host == prefix {
			return true
		}
	}

	// 2. If it's a private LAN IP and the request is not HTTPS
	if ip := net.ParseIP(host); ip != nil {
		isHTTPS := r.TLS != nil
		if !isHTTPS && trusted {
			isHTTPS = strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https")
		}
		if !isHTTPS && isPrivateIP(ip) {
			return true
		}
	}

	return false
}

// isPrivateIP checks if an IP address belongs to local loopback or private LAN ranges.
func isPrivateIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return true
	}
	if ip4 := ip.To4(); ip4 != nil {
		return ip4[0] == 10 ||
			(ip4[0] == 172 && ip4[1] >= 16 && ip4[1] <= 31) ||
			(ip4[0] == 192 && ip4[1] == 168)
	}
	if ip6 := ip.To16(); ip6 != nil {
		return (ip6[0]&0xfe) == 0xfc || (ip6[0] == 0xfe && (ip6[1]&0xc0) == 0x80)
	}
	return false
}

// UserFromContext retrieves the user from the request context.
func UserFromContext(ctx context.Context) *database.User {
	user, _ := ctx.Value(UserContextKey).(*database.User)
	return user
}

// SessionFromContext retrieves the session from the request context.
func SessionFromContext(ctx context.Context) *database.Session {
	session, _ := ctx.Value(SessionContextKey).(*database.Session)
	return session
}

// trackDeviceChange detects UserAgent and IP changes for a session and updates them.
//
// UA 不是安全边界：浏览器自动升级（如 Safari 27.0 → 27.2）会让 UA 全串比对频繁误报，
// 真正的会话劫持判定由 device_id 防篡改指纹碰撞负责（见 AuthService.ValidateSession）。
// 因此这里对 UA 漂移只做静默刷新落库，仅当浏览器家族发生变化（换了浏览器而非版本升级）
// 时才打印日志并写入安全审计。
func (m *AuthMiddleware) trackDeviceChange(r *http.Request, session *database.Session) {
	if session == nil {
		return
	}

	currentUA := r.UserAgent()
	currentIP := extractIP(r)
	updates := map[string]interface{}{}

	// Detect UserAgent change
	if currentUA != "" && !isNonBrowserBackendUA(currentUA) && session.UserAgent != currentUA {
		if session.UserAgent == "" || isNonBrowserBackendUA(session.UserAgent) {
			// 历史遗留被后端 HTTP 客户端污染或为空的会话：静默恢复为真实浏览器 UA，不写误报审计
			updates["user_agent"] = currentUA
		} else {
			updates["user_agent"] = currentUA
			oldFamily, newFamily := uaBrowserFamily(session.UserAgent), uaBrowserFamily(currentUA)
			if oldFamily != newFamily {
				fmt.Printf("[AUTH] Browser family change for session %s: %s -> %s\n", session.ID, oldFamily, newFamily)
				m.authService.LogAudit(session.UserID, "session_browser_changed", currentIP, currentUA, map[string]interface{}{
					"session_id":   session.ID,
					"from_browser": oldFamily,
					"to_browser":   newFamily,
					"from_ua":      session.UserAgent,
					"to_ua":        currentUA,
					"request_path": r.URL.Path,
				})
			}
		}
		session.UserAgent = currentUA
	}

	// Detect IP change
	if session.LastActiveIP != currentIP {
		updates["last_active_ip"] = currentIP
		updates["last_active_at"] = time.Now()
	}

	if len(updates) > 0 {
		m.db.Model(session).Updates(updates)
	}
}

// isNonBrowserBackendUA 识别纯后端或 CLI HTTP 客户端的 User-Agent，
// 这类请求绝不应覆写用户的浏览器会话 UA 或触发浏览器变更告警。
func isNonBrowserBackendUA(ua string) bool {
	if ua == "" {
		return true
	}
	lower := strings.ToLower(ua)
	markers := []string{
		"go-http-client",
		"ureq/",
		"curl/",
		"python-requests",
		"python-urllib",
		"okhttp/",
		"axios/",
		"node-fetch",
		"undici",
		"apache-httpclient",
		"java/",
		"libwww-perl",
		"wget/",
		"httpie",
	}
	for _, m := range markers {
		if strings.Contains(lower, m) {
			return true
		}
	}
	return false
}

// uaBrowserFamily 从 User-Agent 解析浏览器家族名（不含版本号），
// 用于区分「同浏览器正常升级」与「更换了浏览器」。
// 判定顺序从特殊到通用：Chromium 系浏览器的 UA 普遍同时携带 Chrome/ 与 Safari/ 标记。
func uaBrowserFamily(ua string) string {
	switch {
	case strings.Contains(ua, "MicroMessenger"):
		return "WeChat"
	case strings.Contains(ua, "Edg/"), strings.Contains(ua, "Edge/"):
		return "Edge"
	case strings.Contains(ua, "OPR/"), strings.Contains(ua, "Opera"):
		return "Opera"
	case strings.Contains(ua, "Firefox/"):
		return "Firefox"
	case strings.Contains(ua, "Chrome/"), strings.Contains(ua, "CriOS/"):
		return "Chrome"
	case strings.Contains(ua, "Safari/"):
		return "Safari"
	default:
		return "Other"
	}
}
