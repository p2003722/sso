package middleware

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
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
	// AuthMetaContextKey is the context key for authentication origin/scope metadata.
	AuthMetaContextKey contextKey = "auth_meta"
)

// AuthMeta 描述当前请求凭证的来源属性，用于第一方门户与第三方应用/Agent 令牌权限隔离。
type AuthMeta struct {
	ViaCookie         bool
	IsThirdPartyToken bool
	IsAgentToken      bool
	Scope             string
	Audience          string
}

// AuthMetaFromContext 获取当前请求的认证来源元数据。
func AuthMetaFromContext(ctx context.Context) AuthMeta {
	meta, _ := ctx.Value(AuthMetaContextKey).(AuthMeta)
	return meta
}

// CookieCSRFGuard 针对携带 sso_session Cookie 的非安全方法请求（POST/PUT/PATCH/DELETE）实施 Origin/Sec-Fetch-Site 校验，
// 防堵免签白名单端点（设备码批准、同意授权、文件上传等）遭遇跨站表单 CSRF。
// 纯 Authorization: Bearer 调用不受影响。
func CookieCSRFGuard(frontendURLFunc func() string, requireJSON bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet || r.Method == http.MethodHead || r.Method == http.MethodOptions {
				next.ServeHTTP(w, r)
				return
			}
			// 若请求仅用 Bearer Token 且不依赖 Cookie，跳过浏览器 CSRF 校验
			authHeader := r.Header.Get("Authorization")
			cookie, err := r.Cookie("sso_session")
			if err != nil || strings.TrimSpace(cookie.Value) == "" {
				next.ServeHTTP(w, r)
				return
			}
			if strings.HasPrefix(strings.ToLower(strings.TrimSpace(authHeader)), "bearer ") {
				next.ServeHTTP(w, r)
				return
			}

			// 若要求 JSON 请求体，拒绝 text/plain、application/x-www-form-urlencoded 等跨站表单简单请求
			if requireJSON {
				ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
				if !strings.HasPrefix(ct, "application/json") {
					writeJSONError(w, http.StatusUnsupportedMediaType, `{"code":"UNSUPPORTED_MEDIA_TYPE","error":"仅支持 application/json 请求体"}`)
					return
				}
			}

			origin := strings.TrimSpace(r.Header.Get("Origin"))
			secFetchSite := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")))
			if origin == "" {
				if secFetchSite == "cross-site" {
					writeJSONError(w, http.StatusForbidden, `{"code":"CSRF_BLOCKED","error":"检测到跨站请求，已拒绝"}`)
					return
				}
				next.ServeHTTP(w, r)
				return
			}

			if !isAllowedSameOrigin(origin, r, frontendURLFunc) {
				writeJSONError(w, http.StatusForbidden, `{"code":"CSRF_BLOCKED","error":"跨站来源校验未通过，已拒绝"}`)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

var (
	additionalCORSOriginsMu   sync.RWMutex
	additionalCORSOriginsFunc func() []string
)

// SetAdditionalCORSOriginsFunc 注册额外可信来源列表回调，供 CSRF 与临时票据同源校验共用。
func SetAdditionalCORSOriginsFunc(fn func() []string) {
	additionalCORSOriginsMu.Lock()
	additionalCORSOriginsFunc = fn
	additionalCORSOriginsMu.Unlock()
}

func getAdditionalCORSOrigins() []string {
	additionalCORSOriginsMu.RLock()
	fn := additionalCORSOriginsFunc
	additionalCORSOriginsMu.RUnlock()
	if fn == nil {
		return nil
	}
	return fn()
}

func isAllowedSameOrigin(origin string, r *http.Request, frontendURLFunc func() string) bool {
	originNorm := strings.TrimRight(strings.ToLower(strings.TrimSpace(origin)), "/")
	if originNorm == "" || originNorm == "null" {
		return false
	}
	// 1. 允许与 frontend_url 精确同源
	if frontendURLFunc != nil {
		if fu := strings.TrimRight(strings.ToLower(strings.TrimSpace(frontendURLFunc())), "/"); fu != "" && originNorm == fu {
			return true
		}
	}
	// 2. 允许与 additional_cors_origins 精确同源
	for _, extra := range getAdditionalCORSOrigins() {
		if en := strings.TrimRight(strings.ToLower(strings.TrimSpace(extra)), "/"); en != "" && originNorm == en {
			return true
		}
	}
	// 3. 允许与当前请求 Host 同源（含可信代理转发 Host）；HTTPS 下严禁放行明文 http://
	reqHost := strings.ToLower(strings.TrimSpace(r.Host))
	if IsTrustedProxy(r) {
		if xfh := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); xfh != "" {
			reqHost = strings.ToLower(strings.TrimSpace(strings.Split(xfh, ",")[0]))
		}
	}
	scheme := "http"
	if r.TLS != nil || (IsTrustedProxy(r) && strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https")) {
		scheme = "https"
	}
	if reqHost != "" {
		if originNorm == scheme+"://"+reqHost {
			return true
		}
		if scheme == "http" && originNorm == "https://"+reqHost {
			return true
		}
	}
	return false
}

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
		user, session, meta := m.extractAuth(w, r)
		if user == nil {
			writeJSONError(w, http.StatusUnauthorized, `{"code":"UNAUTHORIZED","error":"未授权或会话已过期"}`)
			return
		}

		ctx := context.WithValue(r.Context(), UserContextKey, user)
		ctx = context.WithValue(ctx, AuthMetaContextKey, meta)
		if session != nil {
			ctx = context.WithValue(ctx, SessionContextKey, session)
		}
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// OptionalAuth is middleware that sets user in context if authenticated, but doesn't require it.
func (m *AuthMiddleware) OptionalAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, session, meta := m.extractAuth(w, r)
		ctx := r.Context()
		if user != nil {
			ctx = context.WithValue(ctx, UserContextKey, user)
			ctx = context.WithValue(ctx, AuthMetaContextKey, meta)
			if session != nil {
				ctx = context.WithValue(ctx, SessionContextKey, session)
			}
		}
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// FirstPartyOnly 拒绝第三方 OAuth 应用令牌（带 aud）与 Agent 委托令牌（带 act）调用高危账户管理接口。
func (m *AuthMiddleware) FirstPartyOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		meta := AuthMetaFromContext(r.Context())
		if meta.IsThirdPartyToken || meta.IsAgentToken {
			writeJSONError(w, http.StatusForbidden, `{"code":"FORBIDDEN","error":"第三方应用或 Agent 令牌无权执行此敏感账户操作"}`)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// AdminOnly is middleware that requires a first-party admin user.
func (m *AuthMiddleware) AdminOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user := UserFromContext(r.Context())
		meta := AuthMetaFromContext(r.Context())
		if user == nil || user.Role != "admin" {
			writeJSONError(w, http.StatusForbidden, `{"code":"FORBIDDEN","error":"无权访问此资源"}`)
			return
		}
		if meta.IsThirdPartyToken || meta.IsAgentToken {
			writeJSONError(w, http.StatusForbidden, `{"code":"FORBIDDEN","error":"第三方应用或 Agent 令牌无权访问管理后台"}`)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (m *AuthMiddleware) extractAuth(w http.ResponseWriter, r *http.Request) (*database.User, *database.Session, AuthMeta) {
	ip := extractIP(r)

	// Extract and verify Device ID
	var deviceID string
	deviceCookie, err := r.Cookie("device_id")
	if err == nil && deviceCookie != nil {
		if rawDeviceID, valid := m.authService.VerifyDeviceID(deviceCookie.Value); valid {
			deviceID = rawDeviceID
		}
	}

	// 优先读取显式 Authorization: Bearer，与 CookieCSRFGuard 跳过语义严格一致；
	// 显式携带 Bearer 时若校验失败绝不静默回退到 sso_session Cookie。
	authHeader := r.Header.Get("Authorization")
	var tokenStr string
	explicitBearer := false
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(authHeader)), "bearer ") {
		tokenStr = strings.TrimSpace(strings.TrimSpace(authHeader)[7:])
		explicitBearer = true
	} else if r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/social/") && strings.HasSuffix(r.URL.Path, "/link") {
		// 仅保留浏览器顶层 GET 社交绑定重定向必要的 query token 回退，其余接口禁止经 URL 传凭证
		tokenStr = r.URL.Query().Get("token")
		if tokenStr == "" {
			tokenStr = r.URL.Query().Get("access_token")
		}
	}

	if !explicitBearer {
		cookie, err := r.Cookie("sso_session")
		if err == nil && cookie.Value != "" {
			user, session, extended, err := m.authService.ValidateSession(cookie.Value, ip, deviceID)
			if err == nil {
				if extended {
					m.setSessionCookie(w, r, cookie.Value, m.authService.GetSessionExpiry())
				}
				m.trackDeviceChange(r, session)
				return user, session, AuthMeta{ViaCookie: true}
			}
			// 任意 Cookie 会话失效（过期、被撤销、禁用或劫持）均主动清除无效 sso_session，避免首页反复重定向死循环
			m.clearSessionCookie(w, r)
		}
	}

	if tokenStr != "" {
		// 1. Try to validate it as a stateful session token (UUID-based session token)
		// 注意：通过 Header/Query 传入的令牌绝不写入 sso_session Cookie，防止会话固定攻击
		user, session, _, err := m.authService.ValidateSession(tokenStr, ip, "")
		if err == nil {
			m.trackDeviceChange(r, session)
			return user, session, AuthMeta{ViaCookie: false}
		} else if err.Error() == "session_hijacked" {
			m.clearSessionCookie(w, r)
		}

		// 2. Fallback to JWT validation (which could contain a stateful session ID in claims)
		claims, err := m.tokenService.ValidateAccessToken(tokenStr)
		if err == nil {
			isThirdParty := len(claims.Audience) > 0
			isAgent := claims.Act != nil
			audience := ""
			if len(claims.Audience) > 0 {
				audience = claims.Audience[0]
			}
			meta := AuthMeta{
				ViaCookie:         false,
				IsThirdPartyToken: isThirdParty,
				IsAgentToken:      isAgent,
				Scope:             claims.Scope,
				Audience:          audience,
			}
			if claims.SessionID != "" {
				// 第三方 OAuth2 应用令牌（带 aud）或 Agent 委托令牌（带 act）通常由应用后端或 CLI/Agent 发起请求，
				// 仅需校验关联浏览器会话是否仍有效（保障单点登出与强退会话生效），
				// 不应将应用后端的 IP / User-Agent 写入用户浏览器会话，也不应触发浏览器变更审计。
				// 第一方门户临时票据 X-Web-Ticket 严禁与第三方 OAuth 或 Agent Bearer Token 混用，防止外部借公开票据越权调用内部接口
				if IsViaWebTicket(r.Context()) && (isThirdParty || isAgent) {
					return nil, nil, AuthMeta{}
				}
				if isThirdParty || isAgent {
					user, session, err := m.authService.CheckSessionByID(claims.SessionID)
					if err == nil {
						return user, session, meta
					}
					return nil, nil, AuthMeta{}
				}

				// 第一方 SSO 会话 JWT：按原逻辑校验并更新设备/浏览器状态。
				user, session, err := m.authService.ValidateSessionByID(claims.SessionID, ip, "")
				if err == nil {
					m.trackDeviceChange(r, session)
					return user, session, meta
				} else if err.Error() == "session_hijacked" {
					m.clearSessionCookie(w, r)
				}
				return nil, nil, AuthMeta{}
			}

			// 无会话绑定 JWT（如小程序 exchange / 独立应用令牌）一律按第三方令牌隔离处理，禁访管理与敏感变更接口
			if IsViaWebTicket(r.Context()) {
				return nil, nil, AuthMeta{}
			}
			meta.IsThirdPartyToken = true
			user, err := m.authService.GetUserByID(claims.UserID)
			if err == nil {
				return user, nil, meta
			}
		}
	}

	return nil, nil, AuthMeta{}
}

func (m *AuthMiddleware) clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	cookieSecure := !m.isLocalhost(r)

	http.SetCookie(w, &http.Cookie{
		Name:     "sso_session",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   cookieSecure,
	})
}

// setSessionCookie writes the session cookie with the new expiration time.
// 统一使用 SameSite=Lax，防止续期时升级为 SameSite=None 引发跨站 CSRF。
func (m *AuthMiddleware) setSessionCookie(w http.ResponseWriter, r *http.Request, token string, expiry time.Duration) {
	cookieSecure := !m.isLocalhost(r)

	http.SetCookie(w, &http.Cookie{
		Name:     "sso_session",
		Value:    token,
		Path:     "/",
		MaxAge:   int(expiry.Seconds()),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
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
