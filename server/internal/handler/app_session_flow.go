package handler

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/service"

	"gorm.io/gorm"
)

const (
	// oauthAppFlowCookieName 记录正在进行的独立应用授权流上下文（防篡改签名，10 分钟）。
	oauthAppFlowCookieName = "oauth_app_flow"
	// appAuthSessionCookieName 仅用于未登录状态下承接独立应用授权回跳与 Consent 确认，绝不写入或覆写 sso_session。
	appAuthSessionCookieName = "sso_app_auth"
	// justLoggedInCookieName 由服务端在真实登录成功后签发短时标记（60 秒），取代客户端可控的 from_login=1。
	justLoggedInCookieName = "sso_just_logged_in"
)

type oauthAppFlowCookie struct {
	ClientID       string `json:"client_id"`
	ClientPlatform string `json:"client_platform,omitempty"`
	IssuedAt       int64  `json:"iat"`
}

func signAppFlowPayload(cfg *config.Config, payload string) string {
	mac := hmac.New(sha256.New, cfg.ServerHMACKey("app-flow"))
	mac.Write([]byte(payload))
	return hex.EncodeToString(mac.Sum(nil))
}

// resolveEffectiveSessionScope 决定本次授权命中门户主会话（portal）还是独立应用会话（app）。
func resolveEffectiveSessionScope(app *database.Application, sessionScopeParam, clientTypeParam string) string {
	if app == nil {
		return service.SessionTypePortal
	}
	switch strings.ToLower(strings.TrimSpace(app.SessionMode)) {
	case service.SessionTypeApp:
		return service.SessionTypeApp
	case "hybrid":
		if strings.EqualFold(strings.TrimSpace(sessionScopeParam), service.SessionTypeApp) ||
			strings.EqualFold(strings.TrimSpace(clientTypeParam), service.SessionTypeApp) {
			return service.SessionTypeApp
		}
		return service.SessionTypePortal
	default:
		return service.SessionTypePortal
	}
}

func setOAuthAppFlowCookie(w http.ResponseWriter, r *http.Request, cfg *config.Config, clientID, clientPlatform string) {
	if clientID == "" {
		return
	}
	payloadBytes, err := json.Marshal(oauthAppFlowCookie{
		ClientID:       clientID,
		ClientPlatform: clientPlatform,
		IssuedAt:       time.Now().Unix(),
	})
	if err != nil {
		return
	}
	encoded := base64.RawURLEncoding.EncodeToString(payloadBytes)
	sig := signAppFlowPayload(cfg, encoded)

	http.SetCookie(w, &http.Cookie{
		Name:     oauthAppFlowCookieName,
		Value:    encoded + "." + sig,
		Path:     "/",
		MaxAge:   600,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})
}

func readOAuthAppFlowCookie(r *http.Request, cfg *config.Config) (clientID, clientPlatform string, ok bool) {
	cookie, err := r.Cookie(oauthAppFlowCookieName)
	if err != nil || cookie.Value == "" {
		return "", "", false
	}
	parts := strings.SplitN(cookie.Value, ".", 2)
	if len(parts) != 2 {
		return "", "", false
	}
	expected := signAppFlowPayload(cfg, parts[0])
	if !hmac.Equal([]byte(parts[1]), []byte(expected)) {
		return "", "", false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", "", false
	}
	var payload oauthAppFlowCookie
	if err := json.Unmarshal(raw, &payload); err != nil || payload.ClientID == "" {
		return "", "", false
	}
	if time.Since(time.Unix(payload.IssuedAt, 0)) > 15*time.Minute {
		return "", "", false
	}
	return payload.ClientID, payload.ClientPlatform, true
}

func clearOAuthAppFlowCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     oauthAppFlowCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})
}

func setAppAuthSessionCookie(w http.ResponseWriter, r *http.Request, rawToken string) {
	http.SetCookie(w, &http.Cookie{
		Name:     appAuthSessionCookieName,
		Value:    rawToken,
		Path:     "/",
		MaxAge:   600,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})
}

func clearAppAuthSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     appAuthSessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})
}

// resolveAppFlowForLogin 在登录/验证码/Passkey/社交登录/跨端领取时判断当前是否处于独立应用授权流。
// 命中返回目标应用、平台标签和 isAppFlow=true；否则按普通门户登录处理。
func resolveAppFlowForLogin(db *gorm.DB, cfg *config.Config, r *http.Request, redirectHint string) (*database.Application, string, bool) {
	hint := strings.TrimSpace(redirectHint)
	if hint != "" {
		// 支持相对路径（/api/oauth/authorize?...）和绝对 URL
		u, err := url.Parse(hint)
		if err == nil && strings.HasPrefix(u.Path, "/api/oauth/authorize") {
			q := u.Query()
			clientID := strings.TrimSpace(q.Get("client_id"))
			if clientID == "" {
				return nil, "", false
			}
			var app database.Application
			if err := db.Where("client_id = ?", clientID).First(&app).Error; err != nil {
				return nil, "", false
			}
			scope := resolveEffectiveSessionScope(&app, q.Get("session_scope"), q.Get("client_type"))
			if scope != service.SessionTypeApp {
				return nil, "", false
			}
			rawPlatform := q.Get("client_platform")
			if rawPlatform == "" {
				rawPlatform = q.Get("device_type")
			}
			return &app, service.NormalizeClientPlatform(rawPlatform, r.UserAgent()), true
		}
		// 显式指向门户其他页面（如 /profile）时，不误套用旧残留的 oauth_app_flow Cookie
		return nil, "", false
	}

	clientID, platform, ok := readOAuthAppFlowCookie(r, cfg)
	if !ok || clientID == "" {
		return nil, "", false
	}
	var app database.Application
	if err := db.Where("client_id = ?", clientID).First(&app).Error; err != nil {
		return nil, "", false
	}
	if app.SessionMode != service.SessionTypeApp && app.SessionMode != "hybrid" {
		return nil, "", false
	}
	return &app, service.NormalizeClientPlatform(platform, r.UserAgent()), true
}

func buildSessionCreateOptions(app *database.Application, clientPlatform string, isAppFlow bool) service.SessionCreateOptions {
	if !isAppFlow || app == nil {
		return service.SessionCreateOptions{SessionType: service.SessionTypePortal}
	}
	maxApp := app.MaxAppSessionsPerUser
	return service.SessionCreateOptions{
		SessionType:    service.SessionTypeApp,
		ClientID:       app.ClientID,
		ClientPlatform: clientPlatform,
		MaxSessions:    &maxApp,
		TTLHours:       app.AppSessionTTLHours,
	}
}

// setFlowSessionCookie 按会话类型分流写入 Cookie：
// - portal：写浏览器全局门户 sso_session 并同步维护 sso_accounts 多账号槽位；
// - app：仅写短时 sso_app_auth 流态 Cookie，绝不覆写、绝不占用 sso_session 或 sso_accounts。
// 同时写入短时服务端 HttpOnly 标记 sso_just_logged_in，供 OAuth Authorize 可信跳过 prompt=login/选号页。
func setFlowSessionCookie(w http.ResponseWriter, r *http.Request, db *gorm.DB, cfg *config.Config, session *database.Session, portalExpiry time.Duration) {
	if session == nil {
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     justLoggedInCookieName,
		Value:    "1",
		Path:     "/",
		MaxAge:   60,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})
	if session.SessionType == service.SessionTypeApp {
		setAppAuthSessionCookie(w, r, session.RawToken)
		return
	}
	rememberPortalSessionInSlots(w, r, db, cfg, session, portalExpiry)
}
