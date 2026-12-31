package handler

import (
	"bytes"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html/template"
	"log"
	"math/big"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"gorm.io/gorm"
)

// OAuthHandler handles OAuth 2.0 authorization server endpoints.
type OAuthHandler struct {
	oauthService *service.OAuthService
	tokenService *service.TokenService
	authService  *service.AuthService
	db           *gorm.DB
	cfg          *config.Config
	// agentHandler 可选：注入后 Token 端点支持 device_code 与 client_credentials grant。
	agentHandler *AgentHandler
}

// NewOAuthHandler creates a new OAuthHandler.
func NewOAuthHandler(
	oauthService *service.OAuthService,
	tokenService *service.TokenService,
	authService *service.AuthService,
	db *gorm.DB,
	cfg *config.Config,
) *OAuthHandler {
	return &OAuthHandler{
		oauthService: oauthService,
		tokenService: tokenService,
		authService:  authService,
		db:           db,
		cfg:          cfg,
	}
}

// SetAgentHandler 注入 Agent handler，使 Token 端点能分发设备流与客户端凭证流。
// 在 main.go 中两个 handler 都构造完成后调用；不注入时这两类 grant 返回 unsupported。
func (h *OAuthHandler) SetAgentHandler(ah *AgentHandler) {
	h.agentHandler = ah
}

func (h *OAuthHandler) authenticateClient(r *http.Request) (*database.Application, error) {
	var clientID, clientSecret string

	// 1. Check Basic Auth
	if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, "Basic ") {
		decoded, err := base64.StdEncoding.DecodeString(auth[6:])
		if err == nil {
			parts := strings.SplitN(string(decoded), ":", 2)
			if len(parts) == 2 {
				clientID = parts[0]
				clientSecret = parts[1]
			}
		}
	}

	// 2. Fall back to form body
	if clientID == "" {
		clientID = r.FormValue("client_id")
		clientSecret = r.FormValue("client_secret")
	}

	if clientID == "" || clientSecret == "" {
		return nil, fmt.Errorf("client authentication required")
	}

	var app database.Application
	if err := h.db.Where("client_id = ?", clientID).First(&app).Error; err != nil {
		return nil, fmt.Errorf("invalid client credentials")
	}

	_, err := h.oauthService.ValidateClientCredentials(clientID, clientSecret)
	if err != nil {
		return nil, fmt.Errorf("invalid client credentials")
	}
	return &app, nil
}

// Authorize handles GET /api/oauth/authorize.
func (h *OAuthHandler) Authorize(w http.ResponseWriter, r *http.Request) {
	clientID := r.URL.Query().Get("client_id")
	redirectURI := r.URL.Query().Get("redirect_uri")
	responseType := r.URL.Query().Get("response_type")
	scope := r.URL.Query().Get("scope")
	state := r.URL.Query().Get("state")
	codeChallenge := r.URL.Query().Get("code_challenge")
	codeChallengeMethod := r.URL.Query().Get("code_challenge_method")
	sessionScopeParam := r.URL.Query().Get("session_scope")
	clientTypeParam := r.URL.Query().Get("client_type")
	clientPlatformParam := r.URL.Query().Get("client_platform")
	if clientPlatformParam == "" {
		clientPlatformParam = r.URL.Query().Get("device_type")
	}

	frontendURL := strings.TrimRight(database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL), "/")

	// 在引导用户登录前优先校验 response_type / client_id / redirect_uri，
	// 避免用户登录+2FA 完回跳后才撞上参数错误白屏；同时按 Accept 协商 HTML/JSON 以兼容 API 客户端与既有测试。
	htmlMode := wantsBrowserHTML(r)
	if responseType != "code" {
		if htmlMode {
			renderBrowserErrorPage(w, http.StatusBadRequest, "不支持的授权类型", "当前授权请求缺少或包含不受支持的 response_type 参数（仅支持 code）。", frontendURL)
		} else {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported_response_type"})
		}
		return
	}
	if clientID == "" {
		if htmlMode {
			renderBrowserErrorPage(w, http.StatusBadRequest, "缺少应用标识", "授权请求缺少 client_id 参数，请从应用入口重新发起登录。", frontendURL)
		} else {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request: client_id required"})
		}
		return
	}

	app, err := h.oauthService.GetApplicationByClientID(clientID)
	if err != nil || app == nil {
		if htmlMode {
			renderBrowserErrorPage(w, http.StatusBadRequest, "应用不存在", "未找到对应的接入应用，请核对 client_id 或联系管理员。", frontendURL)
		} else {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_client"})
		}
		return
	}
	preloadedApp := app
	effectiveScope := resolveEffectiveSessionScope(app, sessionScopeParam, clientTypeParam)
	clientPlatform := service.NormalizeClientPlatform(clientPlatformParam, r.UserAgent())

	// Adaptive HTTPS upgrade: 当且仅当设置里有同名 https 且没有同名 http 时才自动升级
	if redirectURI != "" {
		redirectURI = h.oauthService.AdaptiveUpgradeHTTPS(app, redirectURI)
	}
	if redirectURI == "" {
		var uris []string
		if err := json.Unmarshal([]byte(app.RedirectURIs), &uris); err == nil && len(uris) > 0 {
			redirectURI = uris[0]
		} else {
			if htmlMode {
				renderBrowserErrorPage(w, http.StatusBadRequest, "缺少回调地址", "应用尚未配置可用的回调地址 (redirect_uri)，请联系管理员。", frontendURL)
			} else {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request: redirect_uri required"})
			}
			return
		}
	} else if !h.oauthService.ValidateRedirectURI(app, redirectURI) {
		if htmlMode {
			renderBrowserErrorPage(w, http.StatusBadRequest, "回调地址未授权", "当前回调地址（"+stripURLParams(redirectURI)+"）不在该应用的白名单内，已拦截跳转。", frontendURL)
		} else {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error":       "invalid redirect_uri",
				"current_url": stripURLParams(redirectURI),
			})
		}
		return
	}

	// 独立应用模式优先读取短时 sso_app_auth 流态 Cookie（防止覆写或误用门户会话）
	user := middleware.UserFromContext(r.Context())
	portalSession := middleware.SessionFromContext(r.Context())
	var preCreatedAppSession *database.Session
	if effectiveScope == service.SessionTypeApp && preloadedApp != nil {
		if appCookie, err := r.Cookie(appAuthSessionCookieName); err == nil && appCookie.Value != "" {
			if appUser, appSess, err := h.authService.ValidateAppSessionToken(appCookie.Value, preloadedApp.ClientID); err == nil {
				user = appUser
				preCreatedAppSession = appSess
			}
		}
	}

	if user == nil {
		// 处于独立应用模式时写入短时流态 Cookie，使登录/验证码/Passkey/微信无感流程不覆写 sso_session
		if effectiveScope == service.SessionTypeApp && preloadedApp != nil {
			setOAuthAppFlowCookie(w, r, h.cfg, preloadedApp.ClientID, clientPlatform)
		} else {
			clearOAuthAppFlowCookie(w, r)
		}

		// Redirect user browser to login page instead of returning 401 JSON
		authorizeURL := r.URL.String()
		loginURL := fmt.Sprintf("%s/login?redirect=%s", frontendURL, url.QueryEscape(authorizeURL))

		// Check if client requested seamless mode or application has allow_auto_register
		seamlessParam := r.URL.Query().Get("seamless")
		modeParam := r.URL.Query().Get("mode")
		isSeamless := seamlessParam == "wechat" || seamlessParam == "true" || seamlessParam == "1" || modeParam == "wechat_seamless"
		if !isSeamless && preloadedApp != nil && preloadedApp.AllowAutoRegister {
			isSeamless = true
		}
		if isSeamless {
			loginURL += "&seamless=wechat"
		}

		http.Redirect(w, r, loginURL, http.StatusFound)
		return
	}

	// PKCE (RFC 7636 / OAuth 2.1) 参数校验：默认仅支持 S256，管理员可在系统设置中开启兼容 plain；
	// 存量未传 PKCE 的业务端仍兼容放行。
	if codeChallenge != "" || codeChallengeMethod != "" {
		if codeChallenge == "" {
			redirectWithError(w, r, redirectURI, state, "invalid_request", "传入 code_challenge_method 时必须同时提供 code_challenge")
			return
		}
		allowPlain := h.oauthService.IsPKCEPlainAllowed()
		if !allowPlain {
			if codeChallengeMethod != "S256" {
				redirectWithError(w, r, redirectURI, state, "invalid_request", "PKCE 仅支持 code_challenge_method=S256")
				return
			}
			if !service.IsValidPKCEChallenge(codeChallenge) {
				redirectWithError(w, r, redirectURI, state, "invalid_request", "code_challenge 格式无效")
				return
			}
		} else {
			if codeChallengeMethod == "" {
				// 按 RFC 7636 §4.3，兼容模式下省略 code_challenge_method 默认视为 plain
				codeChallengeMethod = "plain"
			}
			switch codeChallengeMethod {
			case "S256":
				if !service.IsValidPKCEChallenge(codeChallenge) {
					redirectWithError(w, r, redirectURI, state, "invalid_request", "code_challenge 格式无效")
					return
				}
			case "plain":
				if !service.IsValidPKCEVerifier(codeChallenge) {
					redirectWithError(w, r, redirectURI, state, "invalid_request", "code_challenge 格式无效")
					return
				}
			default:
				redirectWithError(w, r, redirectURI, state, "invalid_request", "不支持的 code_challenge_method，仅支持 S256 或 plain")
				return
			}
		}
	}

	// Validate scopes
	if scope != "" && !h.oauthService.ValidateScopes(app, scope) {
		redirectWithError(w, r, redirectURI, state, "invalid_scope", "请求的权限范围不被允许")
		return
	}

	// Check existing consent
	consent, hasConsent, err := h.oauthService.GetOrCreateConsent(user.ID, app.ID, scope)
	if err != nil {
		redirectWithError(w, r, redirectURI, state, "server_error", "服务器内部错误")
		return
	}

	autoConsent := database.GetSetting(h.db, "auto_consent", "false") == "true"
	if autoConsent && !hasConsent {
		// Automatically grant consent for this user and app without prompting
		_ = h.oauthService.SaveConsent(user.ID, app.ID, scope)
		hasConsent = true
		if consent == nil {
			consent = &database.Consent{GrantedScopes: scope}
		} else {
			consent.GrantedScopes = scope
		}
	}

	// 解析 OIDC 标准 prompt 参数（select_account / consent / login）
	promptTokens := strings.Fields(strings.ToLower(strings.TrimSpace(r.URL.Query().Get("prompt"))))
	promptSelectAccount := false
	promptConsent := false
	promptLogin := false
	for _, tok := range promptTokens {
		switch tok {
		case "select_account":
			promptSelectAccount = true
		case "consent":
			promptConsent = true
		case "login":
			promptLogin = true
		}
	}

	// 刚刚从登录/注册页完成认证回跳时携带 from_login=1，直接跳过「选择账号」与 prompt=login 重登
	fromLogin := r.URL.Query().Get("from_login") == "1"

	// 携带 prompt=login 时剥离 login token 后强制引导添加/重登账号，防止回调死循环
	if promptLogin && !fromLogin && user != nil && effectiveScope == service.SessionTypePortal {
		cleanQ := r.URL.Query()
		remaining := make([]string, 0, len(promptTokens))
		for _, tok := range promptTokens {
			if tok != "login" {
				remaining = append(remaining, tok)
			}
		}
		if len(remaining) > 0 {
			cleanQ.Set("prompt", strings.Join(remaining, " "))
		} else {
			cleanQ.Del("prompt")
		}
		nextAuthorize := r.URL.Path
		if enc := cleanQ.Encode(); enc != "" {
			nextAuthorize += "?" + enc
		}
		frontendURL := strings.TrimRight(database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL), "/")
		loginURL := fmt.Sprintf("%s/login?add_account=1&redirect=%s", frontendURL, url.QueryEscape(nextAuthorize))
		http.Redirect(w, r, loginURL, http.StatusFound)
		return
	}

	// 门户模式下若携带 prompt=select_account 或同一浏览器存在 >= 2 个有效账号，先进入「选择账号」步，不直接静默签发
	validAccountCount := 0
	if effectiveScope == service.SessionTypePortal {
		validAccountCount = countValidPortalAccounts(r, h.cfg, h.authService)
	}
	needAccountPicker := !fromLogin && effectiveScope == service.SessionTypePortal && (promptSelectAccount || validAccountCount >= 2)

	if !needAccountPicker && !promptConsent && hasConsent && scopesCovered(consent.GrantedScopes, scope) {
		// User has already granted these scopes, proceed to create code directly
		var sessionID string
		if effectiveScope == service.SessionTypeApp {
			var appSess *database.Session
			if preCreatedAppSession != nil {
				appSess = preCreatedAppSession
			} else {
				var deviceID string
				if deviceCookie, err := r.Cookie("device_id"); err == nil && deviceCookie != nil {
					if rawDeviceID, valid := h.authService.VerifyDeviceID(deviceCookie.Value); valid {
						deviceID = rawDeviceID
					}
				}
				var sessErr error
				appSess, sessErr = h.authService.CreateAppSession(user.ID, app, ExtractIP(r), r.UserAgent(), deviceID, clientPlatform)
				if sessErr != nil {
					redirectWithError(w, r, redirectURI, state, "server_error", "创建独立应用会话失败")
					return
				}
			}
			sessionID = appSess.ID
			// 授权完成只清理短时流态 Cookie，绝不修改或清除门户 sso_session
			clearAppAuthSessionCookie(w, r)
			clearOAuthAppFlowCookie(w, r)
		} else if portalSession != nil {
			sessionID = portalSession.ID
		}

		nonce := r.URL.Query().Get("nonce")
		code, err := h.oauthService.CreateAuthorizationCode(user.ID, app.ID, redirectURI, scope, codeChallenge, codeChallengeMethod, sessionID, nonce)
		if err != nil {
			redirectWithError(w, r, redirectURI, state, "server_error", "生成授权码失败")
			return
		}

		h.authService.LogAudit(user.ID, "app_authorize", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"app_name":        app.Name,
			"client_id":       app.ClientID,
			"silent":          true,
			"redirect_uri":    redirectURI,
			"scope":           scope,
			"pkce":            codeChallenge != "",
			"session_id":      sessionID,
			"session_type":    effectiveScope,
			"client_platform": clientPlatform,
		})

		redirectURL, _ := url.Parse(redirectURI)
		q := redirectURL.Query()
		q.Set("code", code)
		if state != "" {
			q.Set("state", state)
		}
		redirectURL.RawQuery = q.Encode()

		target := redirectURL.String()
		if shouldRenderAppHandoffPage(r, target) {
			renderAppHandoffPage(w, app.Name, target, false)
			return
		}

		http.Redirect(w, r, target, http.StatusFound)
		return
	}

	nonce := r.URL.Query().Get("nonce")
	var preAppSessionID string
	if preCreatedAppSession != nil {
		preAppSessionID = preCreatedAppSession.ID
	}
	// Store request params in temporary HttpOnly cookie for Consent page retrieval
	authReq := oauthAuthRequest{
		ClientID:            clientID,
		RedirectURI:         redirectURI,
		Scope:               scope,
		State:               state,
		CodeChallenge:       codeChallenge,
		CodeChallengeMethod: codeChallengeMethod,
		Nonce:               nonce,
		SessionScope:        effectiveScope,
		ClientPlatform:      clientPlatform,
		AppSessionID:        preAppSessionID,
	}

	authReqBytes, err := json.Marshal(authReq)
	if err != nil {
		redirectWithError(w, r, redirectURI, state, "server_error", "序列化授权请求失败")
		return
	}

	http.SetCookie(w, &http.Cookie{
		Name:     "oauth_auth_request",
		Value:    url.QueryEscape(string(authReqBytes)),
		Path:     "/",
		MaxAge:   600, // 10 minutes
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})

	// Redirect to frontend consent screen
	frontendURL = strings.TrimRight(database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL), "/")
	consentQuery := r.URL.Query()
	if needAccountPicker {
		consentQuery.Set("step", "select_account")
	} else if fromLogin {
		consentQuery.Del("step")
	}
	consentURL := fmt.Sprintf("%s/consent?%s", frontendURL, consentQuery.Encode())
	http.Redirect(w, r, consentURL, http.StatusFound)
}

// Token handles POST /api/oauth/token.
func (h *OAuthHandler) Token(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request"})
		return
	}

	grantType := r.FormValue("grant_type")

	switch grantType {
	case "authorization_code":
		h.handleAuthorizationCodeGrant(w, r)
	case "refresh_token":
		h.handleRefreshTokenGrant(w, r)
	case "client_credentials":
		if h.agentHandler == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported_grant_type"})
			return
		}
		h.agentHandler.HandleClientCredentialsGrant(w, r)
	case "urn:ietf:params:oauth:grant-type:device_code":
		if h.agentHandler == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported_grant_type"})
			return
		}
		h.agentHandler.HandleDeviceTokenGrant(w, r)
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported_grant_type"})
	}
}

func (h *OAuthHandler) handleAuthorizationCodeGrant(w http.ResponseWriter, r *http.Request) {
	code := r.FormValue("code")
	redirectURI := r.FormValue("redirect_uri")
	clientID := r.FormValue("client_id")
	clientSecret := r.FormValue("client_secret")
	codeVerifier := r.FormValue("code_verifier")

	// Also check Basic Auth header for client credentials
	if clientID == "" {
		var ok bool
		clientID, clientSecret, ok = r.BasicAuth()
		if !ok {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request", "error_description": "缺少 client_id 参数"})
			return
		}
	}

	// Look up the application
	app, err := h.oauthService.GetApplicationByClientID(clientID)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_client"})
		return
	}

	// Authenticate confidential clients: client_secret is REQUIRED
	if app.IsConfidential {
		if clientSecret == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_client", "error_description": "机密客户端需要 client_secret"})
			return
		}
		_, err := h.oauthService.ValidateClientCredentials(clientID, clientSecret)
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_client"})
			return
		}
	}

	// Exchange code
	ac, err := h.oauthService.ExchangeAuthorizationCode(code, app.ID, redirectURI, codeVerifier)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant", "error_description": err.Error()})
		return
	}

	// Register session client for Single Logout (SLO)
	if ac.SessionID != "" {
		if err := h.tokenService.RegisterSessionClient(ac.SessionID, clientID); err != nil {
			log.Printf("[SLO] Failed to register session client for session %s, client %s: %v", ac.SessionID, clientID, err)
		}
	}

	// Get user
	user, err := h.authService.GetUserByID(ac.UserID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "server_error"})
		return
	}

	// Generate tokens
	accessToken, err := h.tokenService.GenerateAccessToken(user, ac.SessionID, clientID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "server_error"})
		return
	}

	refreshToken, err := h.tokenService.GenerateRefreshTokenWithSession(user, ac.AppID, ac.SessionID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "server_error"})
		return
	}

	// Generate ID Token if openid scope is present
	var idToken string
	if strings.Contains(ac.Scopes, "openid") {
		var err error
		idToken, err = h.tokenService.GenerateIDToken(user, clientID, ac.SessionID, ac.Nonce)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "server_error"})
			return
		}
	}

	expiresIn := int(h.tokenService.GetJWTExpiry().Seconds())
	if expiresIn <= 0 {
		expiresIn = 900
	}
	resp := map[string]interface{}{
		"access_token":  accessToken,
		"token_type":    "Bearer",
		"expires_in":    expiresIn,
		"refresh_token": refreshToken,
		"scope":         ac.Scopes,
	}
	if idToken != "" {
		resp["id_token"] = idToken
	}

	writeJSON(w, http.StatusOK, resp)
}

func (h *OAuthHandler) handleRefreshTokenGrant(w http.ResponseWriter, r *http.Request) {
	refreshToken := r.FormValue("refresh_token")

	if refreshToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request", "error_description": "缺少 refresh_token 参数"})
		return
	}

	// 校验 refresh_token 归属应用及机密客户端凭证（RFC 6749 §6）
	rt, err := h.tokenService.FindRefreshToken(refreshToken)
	if err != nil || rt == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant", "error_description": "refresh_token 无效或已过期"})
		return
	}
	var app database.Application
	if err := h.db.First(&app, "id = ?", rt.AppID).Error; err == nil && app.IsConfidential {
		authApp, authErr := h.authenticateClient(r)
		if authErr != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_client", "error_description": "机密客户端鉴权失败"})
			return
		}
		if authApp.ID != rt.AppID {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant", "error_description": "refresh_token 不属于当前应用"})
			return
		}
	}

	accessToken, newRefreshToken, err := h.tokenService.RefreshAccessToken(refreshToken)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant", "error_description": "refresh_token 无效或已过期"})
		return
	}

	expiresIn := int(h.tokenService.GetJWTExpiry().Seconds())
	if expiresIn <= 0 {
		expiresIn = 900
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"access_token":  accessToken,
		"token_type":    "Bearer",
		"expires_in":    expiresIn,
		"refresh_token": newRefreshToken,
	})
}

// RevokeToken handles POST /api/oauth/token/revoke.
func (h *OAuthHandler) RevokeToken(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request"})
		return
	}

	app, err := h.authenticateClient(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]interface{}{"error": "invalid_client", "error_description": err.Error()})
		return
	}

	token := r.FormValue("token")
	if token == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request", "error_description": "token required"})
		return
	}

	// 1. 优先按 refresh_token 吊销，并联动销毁绑定的独立应用会话（绝不影响门户主会话）
	if rt, err := h.tokenService.FindRefreshToken(token); err == nil && rt != nil {
		if rt.AppID == app.ID {
			_ = h.tokenService.RevokeRefreshTokenFamily(rt.FamilyID)
			if rt.SessionID != "" {
				var sess database.Session
				if err := h.db.Where("id = ? AND session_type = ? AND client_id = ?", rt.SessionID, service.SessionTypeApp, app.ClientID).First(&sess).Error; err == nil {
					h.tokenService.TriggerBackchannelLogout([]string{sess.ID})
					_ = h.authService.Logout(sess.ID)
				}
			}
		}
	} else {
		// 2. 回退尝试按 Access Token 解析，若绑定当前应用的独立会话则同步销毁
		if claims, err := h.tokenService.ValidateAccessToken(token, app.ClientID); err == nil && claims.SessionID != "" {
			var sess database.Session
			if err := h.db.Where("id = ? AND session_type = ? AND client_id = ?", claims.SessionID, service.SessionTypeApp, app.ClientID).First(&sess).Error; err == nil {
				h.tokenService.TriggerBackchannelLogout([]string{sess.ID})
				_ = h.authService.Logout(sess.ID)
			}
		}
	}

	// Always return 200 per RFC 7009
	writeJSON(w, http.StatusOK, map[string]string{"message": "凭证已撤销"})
}

// UserInfoEndpoint handles GET /api/oauth/userinfo (OIDC).
func (h *OAuthHandler) UserInfoEndpoint(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_token"})
		return
	}

	// Determine issuer / frontend base URL to prepend to relative avatar URLs
	issuer := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
	if issuer == "" {
		issuer = "http://localhost:3000"
	}
	avatarURL := FormatAvatarURL(user.AvatarURL, issuer)

	name := user.DisplayName
	if name == "" {
		name = user.Username
	}
	if name == "" {
		name = user.ID
	}

	// Return OIDC-compatible userinfo (统一将 sub, id, preferred_username, username, login 固定返回不可变的 user.ID，方便多应用统一身份管理；单独提供 custom_username 和 display_username 返回用户真实自定义用户名)
	info := map[string]interface{}{
		"sub":                user.ID,
		"id":                 user.ID,
		"user_id":            user.ID,
		"preferred_username": user.ID,
		"username":           user.ID,
		"login":              user.ID,
		"custom_username":    user.Username,
		"display_username":   user.Username,
		"name":               name,
		"nickname":           name,
		"email":              user.Email,
		"email_verified":     user.EmailVerified,
		"phone_number":       user.Phone,
		"phone":              user.Phone,
		"phone_verified":     user.PhoneVerified,
		"picture":            avatarURL,
		"avatar":             avatarURL,
		"avatar_url":         avatarURL,
	}

	// Remove empty fields
	for k, v := range info {
		if v == "" || v == nil {
			delete(info, k)
		}
	}

	writeJSON(w, http.StatusOK, info)
}

func redirectWithError(w http.ResponseWriter, r *http.Request, redirectURI, state, errCode, errDesc string) {
	if redirectURI == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": errCode, "error_description": errDesc})
		return
	}

	redirectURL, err := url.Parse(redirectURI)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": errCode, "error_description": errDesc})
		return
	}

	q := redirectURL.Query()
	q.Set("error", errCode)
	q.Set("error_description", errDesc)
	if state != "" {
		q.Set("state", state)
	}
	redirectURL.RawQuery = q.Encode()

	target := redirectURL.String()
	if shouldRenderAppHandoffPage(r, target) {
		renderAppHandoffPage(w, "应用", target, true)
		return
	}

	http.Redirect(w, r, target, http.StatusFound)
}

// oauthAuthRequest holds temporary OAuth authorization request query parameters
type oauthAuthRequest struct {
	ClientID            string `json:"client_id"`
	RedirectURI         string `json:"redirect_uri"`
	Scope               string `json:"scope"`
	State               string `json:"state"`
	CodeChallenge       string `json:"code_challenge"`
	CodeChallengeMethod string `json:"code_challenge_method"`
	Nonce               string `json:"nonce,omitempty"`
	SessionScope        string `json:"session_scope,omitempty"`
	ClientPlatform      string `json:"client_platform,omitempty"`
	AppSessionID        string `json:"app_session_id,omitempty"`
}

func (h *OAuthHandler) resolveConsentActor(r *http.Request, authReq *oauthAuthRequest) (*database.User, *database.Session) {
	user := middleware.UserFromContext(r.Context())
	sess := middleware.SessionFromContext(r.Context())
	if authReq != nil && authReq.SessionScope == service.SessionTypeApp && authReq.ClientID != "" {
		if appCookie, err := r.Cookie(appAuthSessionCookieName); err == nil && appCookie.Value != "" {
			if appUser, appSess, err := h.authService.ValidateAppSessionToken(appCookie.Value, authReq.ClientID); err == nil {
				return appUser, appSess
			}
		}
	}
	return user, sess
}

// GetConsentInfo handles GET /api/oauth/consent.
func (h *OAuthHandler) GetConsentInfo(w http.ResponseWriter, r *http.Request) {
	consentToken := r.URL.Query().Get("consent_token")
	if consentToken != "" {
		var tempLogin database.TempSocialLogin
		if err := h.db.WithContext(r.Context()).First(&tempLogin, "id = ? AND expires_at > ?", consentToken, time.Now()).Error; err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "授权请求已失效或过期，请返回小程序重新发起"})
			return
		}

		var targetUser database.User
		if err := h.db.WithContext(r.Context()).First(&targetUser, "id = ?", tempLogin.ProviderUserID).Error; err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "授权用户不存在"})
			return
		}

		clientID := r.URL.Query().Get("client_id")
		if clientID == "" {
			clientID = tempLogin.ProviderData
		}

		app, err := h.oauthService.GetApplicationByClientID(clientID)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "客户端无效"})
			return
		}

		baseURL := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"data": map[string]interface{}{
				"client_id":    app.ClientID,
				"app_name":     app.Name,
				"app_icon_url": app.LogoURL,
				"scopes":       []string{"openid", "profile", "email"},
				"from":         "miniapp",
				"user": map[string]interface{}{
					"id":         targetUser.ID,
					"name":       targetUser.DisplayName,
					"avatar_url": FormatAvatarURL(targetUser.AvatarURL, baseURL),
					"email":      targetUser.Email,
				},
			},
		})
		return
	}

	baseURL := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)

	var parsedAuthReq *oauthAuthRequest
	cookie, err := r.Cookie("oauth_auth_request")
	if err == nil && cookie != nil {
		if decodedVal, err := url.QueryUnescape(cookie.Value); err == nil {
			var authReq oauthAuthRequest
			if err := json.Unmarshal([]byte(decodedVal), &authReq); err == nil {
				parsedAuthReq = &authReq
			}
		}
	}

	user, _ := h.resolveConsentActor(r, parsedAuthReq)
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "需要登录"})
		return
	}

	extractAppDomain := func(homepageURL, redirectURI string) string {
		for _, raw := range []string{homepageURL, redirectURI} {
			raw = strings.TrimSpace(raw)
			if raw == "" {
				continue
			}
			if u, err := url.Parse(raw); err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" {
				return u.Host
			}
		}
		return ""
	}

	checkAlreadyConsented := func(userID, appID, scopeStr string) bool {
		var c database.Consent
		if err := h.db.WithContext(r.Context()).Where("user_id = ? AND app_id = ?", userID, appID).First(&c).Error; err != nil {
			return false
		}
		return scopesCovered(c.GrantedScopes, scopeStr)
	}

	if parsedAuthReq != nil {
		app, err := h.oauthService.GetApplicationByClientID(parsedAuthReq.ClientID)
		if err == nil && app != nil {
			scopes := strings.Fields(parsedAuthReq.Scope)
			if len(scopes) == 0 {
				scopes = []string{"openid", "profile", "email"}
			}
			rawScope := strings.Join(scopes, " ")
			writeJSON(w, http.StatusOK, map[string]interface{}{
				"data": map[string]interface{}{
					"client_id":         parsedAuthReq.ClientID,
					"app_name":          app.Name,
					"app_icon_url":      app.LogoURL,
					"app_homepage_url":  app.HomepageURL,
					"app_domain":        extractAppDomain(app.HomepageURL, parsedAuthReq.RedirectURI),
					"already_consented": checkAlreadyConsented(user.ID, app.ID, rawScope),
					"scopes":            scopes,
					"redirect_uri":      parsedAuthReq.RedirectURI,
					"state":             parsedAuthReq.State,
					"session_scope":     parsedAuthReq.SessionScope,
					"user": map[string]interface{}{
						"id":                 user.ID,
						"name":               user.DisplayName,
						"preferred_username": user.Username,
						"avatar_url":         FormatAvatarURL(user.AvatarURL, baseURL),
						"email":              user.Email,
					},
				},
			})
			return
		}
	}

	// Fallback to client_id from query params if user is logged in
	clientID := r.URL.Query().Get("client_id")
	if clientID != "" {
		app, err := h.oauthService.GetApplicationByClientID(clientID)
		if err == nil && app != nil {
			defaultScopes := []string{"openid", "profile", "email"}
			writeJSON(w, http.StatusOK, map[string]interface{}{
				"data": map[string]interface{}{
					"client_id":         app.ClientID,
					"app_name":          app.Name,
					"app_icon_url":      app.LogoURL,
					"app_homepage_url":  app.HomepageURL,
					"app_domain":        extractAppDomain(app.HomepageURL, ""),
					"already_consented": checkAlreadyConsented(user.ID, app.ID, strings.Join(defaultScopes, " ")),
					"scopes":            defaultScopes,
					"user": map[string]interface{}{
						"id":                 user.ID,
						"name":               user.DisplayName,
						"preferred_username": user.Username,
						"avatar_url":         FormatAvatarURL(user.AvatarURL, baseURL),
						"email":              user.Email,
					},
				},
			})
			return
		}
	}

	writeJSON(w, http.StatusBadRequest, map[string]string{"error": "未找到未决的授权请求"})
}

type consentActionRequest struct {
	ConsentToken string   `json:"consent_token"`
	ClientID     string   `json:"client_id"`
	Scopes       []string `json:"scopes"`
	Scope        string   `json:"scope"`
	State        string   `json:"state"`
}

func isFormRequest(r *http.Request) bool {
	ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
	return strings.HasPrefix(ct, "application/x-www-form-urlencoded") || strings.HasPrefix(ct, "multipart/form-data")
}

func isJSONRequest(r *http.Request) bool {
	return !isFormRequest(r)
}

func parseConsentActionRequest(r *http.Request) (consentActionRequest, bool, error) {
	var req consentActionRequest
	isJSON := isJSONRequest(r)
	if isJSON {
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			return req, true, err
		}
		return req, true, nil
	}

	if err := r.ParseForm(); err != nil {
		return req, false, err
	}
	req.ConsentToken = strings.TrimSpace(r.FormValue("consent_token"))
	req.ClientID = strings.TrimSpace(r.FormValue("client_id"))
	req.State = strings.TrimSpace(r.FormValue("state"))
	req.Scope = strings.TrimSpace(r.FormValue("scope"))

	for _, rawScope := range r.Form["scopes"] {
		for _, s := range strings.Fields(rawScope) {
			if s != "" {
				req.Scopes = append(req.Scopes, s)
			}
		}
	}
	if len(req.Scopes) == 0 && req.Scope != "" {
		req.Scopes = strings.Fields(req.Scope)
	}
	return req, false, nil
}

func (h *OAuthHandler) redirectConsentFailure(w http.ResponseWriter, r *http.Request, clientID, errMsg string, needLogin bool) {
	frontendURL := strings.TrimRight(database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL), "/")
	if needLogin {
		http.Redirect(w, r, frontendURL+"/login", http.StatusFound)
		return
	}
	q := url.Values{}
	if clientID != "" {
		q.Set("client_id", clientID)
	}
	q.Set("error", errMsg)
	http.Redirect(w, r, frontendURL+"/consent?"+q.Encode(), http.StatusFound)
}

func writeConsentError(w http.ResponseWriter, r *http.Request, h *OAuthHandler, isJSON bool, status int, clientID, errMsg string, needLogin bool) {
	if isJSON {
		writeJSON(w, status, map[string]string{"error": errMsg})
		return
	}
	h.redirectConsentFailure(w, r, clientID, errMsg, needLogin)
}

// ApproveConsent handles POST /api/oauth/consent/approve.
func (h *OAuthHandler) ApproveConsent(w http.ResponseWriter, r *http.Request) {
	req, isJSON, err := parseConsentActionRequest(r)
	if err != nil {
		writeConsentError(w, r, h, isJSON, http.StatusBadRequest, "", "无效的请求体", false)
		return
	}

	// 1. Miniapp consent_token flow (no session cookie required)
	if req.ConsentToken != "" {
		var tempLogin database.TempSocialLogin
		if err := h.db.WithContext(r.Context()).First(&tempLogin, "id = ? AND expires_at > ?", req.ConsentToken, time.Now()).Error; err != nil {
			writeConsentError(w, r, h, isJSON, http.StatusBadRequest, req.ClientID, "授权请求已失效或过期，请返回小程序重试", false)
			return
		}

		clientID := req.ClientID
		if clientID == "" {
			clientID = tempLogin.ProviderData
		}

		app, err := h.oauthService.GetApplicationByClientID(clientID)
		if err != nil {
			writeConsentError(w, r, h, isJSON, http.StatusBadRequest, clientID, "客户端无效", false)
			return
		}

		scopesString := strings.Join(req.Scopes, " ")
		if scopesString == "" {
			scopesString = "openid profile email"
		}

		// Save consent for this user and app
		if err := h.oauthService.SaveConsent(tempLogin.ProviderUserID, app.ID, scopesString); err != nil {
			writeConsentError(w, r, h, isJSON, http.StatusInternalServerError, clientID, "保存授权信息失败", false)
			return
		}

		h.authService.LogAudit(tempLogin.ProviderUserID, "miniapp_authorize", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"app_name":  app.Name,
			"client_id": app.ClientID,
		})

		// Delete used temporary consent token
		_ = h.db.Delete(&database.TempSocialLogin{}, "id = ?", req.ConsentToken)

		writeJSON(w, http.StatusOK, map[string]interface{}{
			"data": map[string]interface{}{
				"success": true,
				"from":    "miniapp",
			},
		})
		return
	}

	// 2. Standard Web OAuth flow
	cookie, err := r.Cookie("oauth_auth_request")
	if err != nil {
		if middleware.UserFromContext(r.Context()) == nil {
			writeConsentError(w, r, h, isJSON, http.StatusUnauthorized, req.ClientID, "需要登录", true)
			return
		}
		writeConsentError(w, r, h, isJSON, http.StatusBadRequest, req.ClientID, "未找到未决的授权请求", false)
		return
	}

	decodedVal, err := url.QueryUnescape(cookie.Value)
	if err != nil {
		writeConsentError(w, r, h, isJSON, http.StatusBadRequest, req.ClientID, "无效的会话 Cookie", false)
		return
	}

	var authReq oauthAuthRequest
	if err := json.Unmarshal([]byte(decodedVal), &authReq); err != nil {
		writeConsentError(w, r, h, isJSON, http.StatusBadRequest, req.ClientID, "解析授权请求失败", false)
		return
	}

	user, resolvedSession := h.resolveConsentActor(r, &authReq)
	if user == nil {
		writeConsentError(w, r, h, isJSON, http.StatusUnauthorized, req.ClientID, "需要登录", true)
		return
	}

	// Verify request matches cookie
	if authReq.ClientID != req.ClientID || (req.State != "" && authReq.State != req.State) {
		writeConsentError(w, r, h, isJSON, http.StatusBadRequest, req.ClientID, "请求参数不匹配", false)
		return
	}

	// Fetch application
	app, err := h.oauthService.GetApplicationByClientID(authReq.ClientID)
	if err != nil {
		writeConsentError(w, r, h, isJSON, http.StatusBadRequest, authReq.ClientID, "客户端无效", false)
		return
	}

	scopesList := req.Scopes
	if len(scopesList) == 0 {
		scopesList = strings.Fields(authReq.Scope)
	}
	if len(scopesList) == 0 {
		scopesList = []string{"openid", "profile", "email"}
	}
	scopesString := strings.Join(scopesList, " ")

	// Save consent
	if err := h.oauthService.SaveConsent(user.ID, app.ID, scopesString); err != nil {
		writeConsentError(w, r, h, isJSON, http.StatusInternalServerError, authReq.ClientID, "保存授权意愿失败", false)
		return
	}

	effectiveScope := resolveEffectiveSessionScope(app, authReq.SessionScope, "")
	clientPlatform := service.NormalizeClientPlatform(authReq.ClientPlatform, r.UserAgent())
	var sessionID string
	if effectiveScope == service.SessionTypeApp {
		// 优先复用本轮独立应用授权流已创建的 app 会话，否则当场创建新独立会话（绝不污染门户 sso_session）
		if resolvedSession != nil && resolvedSession.SessionType == service.SessionTypeApp && resolvedSession.ClientID == app.ClientID {
			sessionID = resolvedSession.ID
		} else if authReq.AppSessionID != "" {
			var existing database.Session
			if err := h.db.Where("id = ? AND user_id = ? AND session_type = ? AND client_id = ? AND expires_at > ?",
				authReq.AppSessionID, user.ID, service.SessionTypeApp, app.ClientID, time.Now()).First(&existing).Error; err == nil {
				sessionID = existing.ID
			}
		}
		if sessionID == "" {
			var deviceID string
			if deviceCookie, err := r.Cookie("device_id"); err == nil && deviceCookie != nil {
				if rawDeviceID, valid := h.authService.VerifyDeviceID(deviceCookie.Value); valid {
					deviceID = rawDeviceID
				}
			}
			appSess, sessErr := h.authService.CreateAppSession(user.ID, app, ExtractIP(r), r.UserAgent(), deviceID, clientPlatform)
			if sessErr != nil {
				writeConsentError(w, r, h, isJSON, http.StatusInternalServerError, authReq.ClientID, "创建独立应用会话失败", false)
				return
			}
			sessionID = appSess.ID
		}
		clearAppAuthSessionCookie(w, r)
		clearOAuthAppFlowCookie(w, r)
	} else if resolvedSession != nil {
		sessionID = resolvedSession.ID
	}

	h.authService.LogAudit(user.ID, "app_authorize", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"app_name":        app.Name,
		"client_id":       app.ClientID,
		"silent":          false,
		"redirect_uri":    authReq.RedirectURI,
		"scope":           scopesString,
		"pkce":            authReq.CodeChallenge != "",
		"session_id":      sessionID,
		"session_type":    effectiveScope,
		"client_platform": clientPlatform,
	})

	// Generate authorization code
	code, err := h.oauthService.CreateAuthorizationCode(user.ID, app.ID, authReq.RedirectURI, scopesString, authReq.CodeChallenge, authReq.CodeChallengeMethod, sessionID, authReq.Nonce)

	if err != nil {
		writeConsentError(w, r, h, isJSON, http.StatusInternalServerError, authReq.ClientID, "生成授权码失败", false)
		return
	}

	// Clear oauth_auth_request cookie
	http.SetCookie(w, &http.Cookie{
		Name:     "oauth_auth_request",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})

	// Prepare redirect URL
	redirectURL, _ := url.Parse(authReq.RedirectURI)
	q := redirectURL.Query()
	q.Set("code", code)
	if authReq.State != "" {
		q.Set("state", authReq.State)
	}
	redirectURL.RawQuery = q.Encode()

	target := redirectURL.String()
	if !isJSON {
		if shouldRenderAppHandoffPage(r, target) {
			renderAppHandoffPage(w, app.Name, target, false)
			return
		}
		http.Redirect(w, r, target, http.StatusFound)
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data": map[string]interface{}{
			"redirect_url": target,
		},
	})
}

// DenyConsent handles POST /api/oauth/consent/deny.
func (h *OAuthHandler) DenyConsent(w http.ResponseWriter, r *http.Request) {
	req, isJSON, err := parseConsentActionRequest(r)
	if err != nil {
		writeConsentError(w, r, h, isJSON, http.StatusBadRequest, "", "无效的请求体", false)
		return
	}

	if req.ConsentToken != "" {
		_ = h.db.Delete(&database.TempSocialLogin{}, "id = ?", req.ConsentToken)
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"data": map[string]interface{}{
				"success": true,
				"from":    "miniapp",
			},
		})
		return
	}

	cookie, err := r.Cookie("oauth_auth_request")
	if err != nil {
		writeConsentError(w, r, h, isJSON, http.StatusBadRequest, req.ClientID, "未找到未决的授权请求", false)
		return
	}

	decodedVal, err := url.QueryUnescape(cookie.Value)
	if err != nil {
		writeConsentError(w, r, h, isJSON, http.StatusBadRequest, req.ClientID, "无效的会话 Cookie", false)
		return
	}

	var authReq oauthAuthRequest
	if err := json.Unmarshal([]byte(decodedVal), &authReq); err != nil {
		writeConsentError(w, r, h, isJSON, http.StatusBadRequest, req.ClientID, "解析授权请求失败", false)
		return
	}

	user, _ := h.resolveConsentActor(r, &authReq)
	if user == nil {
		writeConsentError(w, r, h, isJSON, http.StatusUnauthorized, req.ClientID, "需要登录", true)
		return
	}

	if (req.ClientID != "" && authReq.ClientID != req.ClientID) || (req.State != "" && authReq.State != req.State) {
		writeConsentError(w, r, h, isJSON, http.StatusBadRequest, req.ClientID, "请求参数不匹配", false)
		return
	}

	clearAppAuthSessionCookie(w, r)
	clearOAuthAppFlowCookie(w, r)

	// Clear cookie
	http.SetCookie(w, &http.Cookie{
		Name:     "oauth_auth_request",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})

	// Prepare redirect URL with error
	redirectURL, _ := url.Parse(authReq.RedirectURI)
	q := redirectURL.Query()
	q.Set("error", "access_denied")
	q.Set("error_description", "用户拒绝了授权请求")
	if authReq.State != "" {
		q.Set("state", authReq.State)
	}
	redirectURL.RawQuery = q.Encode()

	target := redirectURL.String()
	if !isJSON {
		if shouldRenderAppHandoffPage(r, target) {
			renderAppHandoffPage(w, "应用", target, true)
			return
		}
		http.Redirect(w, r, target, http.StatusFound)
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data": map[string]interface{}{
			"redirect_url": target,
		},
	})
}

// scopesCovered checks if the granted scopes cover the requested scopes.
func scopesCovered(grantedString, requestedString string) bool {
	if requestedString == "" {
		return true
	}
	granted := strings.Fields(grantedString)
	requested := strings.Fields(requestedString)
	grantedSet := make(map[string]bool)
	for _, s := range granted {
		grantedSet[s] = true
	}
	for _, s := range requested {
		if !grantedSet[s] {
			return false
		}
	}
	return true
}

// TokenIntrospection handles POST /api/oauth/introspect (RFC 7662).
func (h *OAuthHandler) TokenIntrospection(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request"})
		return
	}

	if _, err := h.authenticateClient(r); err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]interface{}{"error": "invalid_client", "error_description": err.Error()})
		return
	}

	token := r.FormValue("token")
	if token == "" {
		writeJSON(w, http.StatusOK, map[string]interface{}{"active": false})
		return
	}

	// 1. 优先按 JWT Access Token 校验，并强校验绑定的会话是否依然存活
	if claims, err := h.tokenService.ValidateAccessToken(token); err == nil {
		var sessionType string
		if claims.SessionID != "" {
			user, sess, sessErr := h.authService.CheckSessionByID(claims.SessionID)
			if sessErr != nil || !user.IsActive {
				writeJSON(w, http.StatusOK, map[string]interface{}{"active": false})
				return
			}
			sessionType = sess.SessionType
		}

		user, err := h.authService.GetUserByID(claims.UserID)
		if err != nil || !user.IsActive {
			writeJSON(w, http.StatusOK, map[string]interface{}{"active": false})
			return
		}

		resp := map[string]interface{}{
			"active":     true,
			"sub":        claims.UserID,
			"scope":      claims.Scope,
			"client_id":  claims.Audience,
			"user_id":    user.ID,
			"username":   user.ID,
			"exp":        claims.ExpiresAt.Unix(),
			"iat":        claims.IssuedAt.Unix(),
			"token_type": "Bearer",
		}
		if claims.SessionID != "" {
			resp["sid"] = claims.SessionID
			if sessionType != "" {
				resp["session_type"] = sessionType
			}
		}
		writeJSON(w, http.StatusOK, resp)
		return
	}

	// 2. 回退按 refresh_token 校验，与会话存活状态严格联动
	rt, err := h.tokenService.FindRefreshToken(token)
	if err != nil || rt.IsRevoked || time.Now().After(rt.ExpiresAt) {
		writeJSON(w, http.StatusOK, map[string]interface{}{"active": false})
		return
	}
	var sessionType string
	if rt.SessionID != "" {
		user, sess, sessErr := h.authService.CheckSessionByID(rt.SessionID)
		if sessErr != nil || !user.IsActive {
			writeJSON(w, http.StatusOK, map[string]interface{}{"active": false})
			return
		}
		sessionType = sess.SessionType
	}
	user, err := h.authService.GetUserByID(rt.UserID)
	if err != nil || !user.IsActive {
		writeJSON(w, http.StatusOK, map[string]interface{}{"active": false})
		return
	}
	resp := map[string]interface{}{
		"active":     true,
		"sub":        rt.UserID,
		"user_id":    user.ID,
		"username":   user.ID,
		"exp":        rt.ExpiresAt.Unix(),
		"token_type": "refresh_token",
	}
	if rt.AppID != "" {
		var app database.Application
		if err := h.db.Select("client_id").First(&app, "id = ?", rt.AppID).Error; err == nil {
			resp["client_id"] = app.ClientID
		}
	}
	if rt.SessionID != "" {
		resp["sid"] = rt.SessionID
		if sessionType != "" {
			resp["session_type"] = sessionType
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// OIDCDiscovery handles GET /.well-known/openid-configuration and GET /.well-known/oauth-authorization-server (RFC 8414).
func (h *OAuthHandler) OIDCDiscovery(w http.ResponseWriter, r *http.Request) {
	issuer := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
	if issuer == "" {
		issuer = "http://localhost:" + h.cfg.ServerPort
	}

	pkceMethods := []string{"S256"}
	if h.oauthService.IsPKCEPlainAllowed() {
		pkceMethods = []string{"S256", "plain"}
	}

	discovery := map[string]interface{}{
		"issuer":                                     issuer,
		"authorization_endpoint":                     issuer + "/api/oauth/authorize",
		"token_endpoint":                             issuer + "/api/oauth/token",
		"userinfo_endpoint":                          issuer + "/api/oauth/userinfo",
		"introspection_endpoint":                     issuer + "/api/oauth/introspect",
		"revocation_endpoint":                        issuer + "/api/oauth/token/revoke",
		"end_session_endpoint":                       issuer + "/api/auth/logout",
		"backchannel_logout_supported":               true,
		"backchannel_logout_session_supported":       true,
		"device_authorization_endpoint":              issuer + "/api/oauth/device_authorization",
		"jwks_uri":                                   issuer + "/.well-known/jwks.json",
		"response_types_supported":                   []string{"code"},
		"grant_types_supported":                      []string{"authorization_code", "refresh_token", "client_credentials", "urn:ietf:params:oauth:grant-type:device_code"},
		"subject_types_supported":                    []string{"public"},
		"id_token_signing_alg_values_supported":      []string{"RS256"},
		"scopes_supported":                           []string{"openid", "profile", "email"},
		"claims_supported":                           []string{"sub", "sid", "preferred_username", "username", "login", "custom_username", "display_username", "name", "nickname", "email", "email_verified", "picture", "avatar", "avatar_url", "act"},
		"token_endpoint_auth_methods_supported":      []string{"client_secret_post", "client_secret_basic", "none"},
		"revocation_endpoint_auth_methods_supported": []string{"client_secret_post", "client_secret_basic"},
		"introspection_endpoint_auth_methods_supported": []string{"client_secret_post", "client_secret_basic"},
		"code_challenge_methods_supported":           pkceMethods,
	}

	// 动态客户端注册（RFC 7591）默认关闭，仅在管理员显式开启后广播端点。
	if h.dynamicRegistrationEnabled() {
		discovery["registration_endpoint"] = issuer + "/api/oauth/register"
	}

	writeJSON(w, http.StatusOK, discovery)
}

// dynamicRegistrationEnabled 读取系统设置，判断是否开放 RFC 7591 动态注册。
// 默认 false —— 开放式注册端点存在滥用风险，必须由部署方显式启用。
func (h *OAuthHandler) dynamicRegistrationEnabled() bool {
	return database.GetSetting(h.db, "allow_dynamic_registration", "false") == "true"
}

// RegisterClient handles POST /api/oauth/register (RFC 7591 Dynamic Client Registration).
// 供 MCP 客户端、自助接入的 Agent 注册 OAuth 客户端。默认关闭，需系统设置开启。
func (h *OAuthHandler) RegisterClient(w http.ResponseWriter, r *http.Request) {
	if !h.dynamicRegistrationEnabled() {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"error":             "access_denied",
			"error_description": "动态客户端注册未启用，请联系管理员在系统设置中开启",
		})
		return
	}

	var meta service.DynamicClientMetadata
	if err := decodeJSONBody(r, &meta); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error":             "invalid_client_metadata",
			"error_description": "请求体不是合法的 JSON",
		})
		return
	}

	app, secret, err := h.oauthService.RegisterClientDynamic(meta)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error":             "invalid_client_metadata",
			"error_description": err.Error(),
		})
		return
	}

	// 审计：动态注册（无登录用户，user_id 留空）
	h.authService.LogAudit("", "dynamic_client_register", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"client_id":   app.ClientID,
		"client_name": app.Name,
	})

	issuer := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
	if issuer == "" {
		issuer = "http://localhost:" + h.cfg.ServerPort
	}

	// RFC 7592 风格的注册响应
	resp := map[string]interface{}{
		"client_id":                  app.ClientID,
		"client_name":                app.Name,
		"redirect_uris":              meta.RedirectURIs,
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
		"token_endpoint_auth_method": meta.TokenEndpointAuthMethod,
		"client_id_issued_at":        app.CreatedAt.Unix(),
	}
	if meta.TokenEndpointAuthMethod != "none" {
		// 机密客户端：明文 secret 仅此一次返回，库内只存 bcrypt 哈希
		resp["client_secret"] = secret
		resp["client_secret_expires_at"] = 0 // 0 = 永不过期
	}

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusCreated, resp)
}

// JWKSEndpoint handles GET /.well-known/jwks.json.
// Returns the RSA public key in JSON Web Key Set format.
func (h *OAuthHandler) JWKSEndpoint(w http.ResponseWriter, r *http.Request) {
	jwkFromPub := func(pub *rsa.PublicKey, kid string) map[string]interface{} {
		return map[string]interface{}{
			"kty": "RSA",
			"use": "sig",
			"alg": "RS256",
			"kid": kid,
			"n":   base64.RawURLEncoding.EncodeToString(pub.N.Bytes()),
			"e":   base64.RawURLEncoding.EncodeToString(big.NewInt(int64(pub.E)).Bytes()),
		}
	}

	keys := []map[string]interface{}{jwkFromPub(h.cfg.JWTPublicKey, h.cfg.JWTKeyID)}
	// 密钥轮换过渡期：同时广播上一代公钥，旧令牌仍可被第三方验签
	if h.cfg.JWTPreviousPublicKey != nil && h.cfg.JWTPreviousKeyID != "" {
		keys = append(keys, jwkFromPub(h.cfg.JWTPreviousPublicKey, h.cfg.JWTPreviousKeyID))
	}

	jwks := map[string]interface{}{"keys": keys}

	w.Header().Set("Cache-Control", "public, max-age=3600")
	writeJSON(w, http.StatusOK, jwks)
}

// decodeJSONBody decodes the JSON request body into the given struct.
func decodeJSONBody(r *http.Request, v interface{}) error {
	return json.NewDecoder(r.Body).Decode(v)
}

// stripURLParams 剥离给定 URL 的全部查询参数与片段，返回 scheme://host/path。
// 解析失败时原样返回（出错目标照原样打印，不做猜测性改写）。
func stripURLParams(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	u.RawQuery = ""
	u.Fragment = ""
	return u.String()
}

var validCustomSchemePattern = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9+.-]*$`)

// isCustomAppScheme 判断回调地址是否为合法的原生应用自定义协议（排除 http/https 及危险协议）。
func isCustomAppScheme(rawURL string) bool {
	if rawURL == "" || strings.ContainsAny(rawURL, "\r\n\x00") {
		return false
	}
	u, err := url.Parse(rawURL)
	if err != nil || u.Scheme == "" {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	switch scheme {
	case "http", "https", "javascript", "data", "vbscript", "file", "blob", "about":
		return false
	}
	return validCustomSchemePattern.MatchString(scheme)
}

func isAndroidUserAgent(ua string) bool {
	return strings.Contains(strings.ToLower(ua), "android")
}

func shouldRenderAppHandoffPage(r *http.Request, targetURL string) bool {
	if !isCustomAppScheme(targetURL) {
		return false
	}
	if r.URL.Query().Get("handoff") == "1" {
		return true
	}
	return isAndroidUserAgent(r.UserAgent()) && r.URL.Query().Get("from_login") == "1"
}

var appHandoffTemplate = template.Must(template.New("app_handoff").Parse(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="referrer" content="no-referrer" />
  <title>{{.Title}}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px 16px;
      background: #F8F9FA;
      color: #111827;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: #FFFFFF;
      border: 1px solid #E5E7EB;
      border-radius: 18px;
      padding: 28px 24px;
      text-align: center;
      box-shadow: 0 10px 30px rgba(17, 24, 39, 0.06);
    }
    .badge {
      width: 52px;
      height: 52px;
      margin: 0 auto 16px;
      border-radius: 14px;
      background: #EAF4EE;
      color: #3D7A5A;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 22px;
      font-weight: 700;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 20px;
      font-weight: 600;
      line-height: 1.3;
      color: #111827;
    }
    .desc {
      margin: 0 0 22px;
      font-size: 14px;
      line-height: 1.5;
      color: #4B5563;
    }
    .btn {
      display: inline-flex;
      width: 100%;
      height: 44px;
      align-items: center;
      justify-content: center;
      border-radius: 9999px;
      background: #3D7A5A;
      color: #FFFFFF;
      font-size: 15px;
      font-weight: 600;
      text-decoration: none;
      transition: background-color 0.15s ease;
    }
    .btn:active {
      background: #316449;
    }
    .hint {
      margin: 14px 0 0;
      font-size: 12.5px;
      line-height: 1.5;
      color: #6B7280;
    }
    @media (prefers-color-scheme: dark) {
      body {
        background: #0F1115;
        color: #E3E3E3;
      }
      .card {
        background: #17191E;
        border-color: rgba(255, 255, 255, 0.12);
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
      }
      .badge {
        background: rgba(61, 122, 90, 0.22);
        color: #8FD1AC;
      }
      h1 {
        color: #F3F4F6;
      }
      .desc,
      .hint {
        color: #A1A6AF;
      }
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge" aria-hidden="true">{{.Initial}}</div>
    <h1>{{.StatusText}}</h1>
    <p class="desc">{{.SubText}}</p>
    <a id="return-app-btn" class="btn" href="{{.SafeHref}}" rel="noopener noreferrer">{{.ButtonText}}</a>
    <p class="hint">{{.HintText}}</p>
  </main>
  <script>
    (function () {
      var target = {{.RedirectURL}};
      try {
        window.location.replace(target);
      } catch (e) {}
    })();
  </script>
</body>
</html>`))

func renderAppHandoffPage(w http.ResponseWriter, appName, redirectURL string, isDenied bool) {
	if !isCustomAppScheme(redirectURL) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "无效的应用回调地址"})
		return
	}

	name := strings.TrimSpace(appName)
	if name == "" {
		name = "应用"
	}
	initial := "A"
	for _, r := range name {
		initial = strings.ToUpper(string(r))
		break
	}

	statusText := fmt.Sprintf("授权成功，正在返回 %s…", name)
	subText := fmt.Sprintf("即将携带本次授权凭证跳转回 %s。", name)
	if isDenied {
		statusText = fmt.Sprintf("正在返回 %s…", name)
		subText = fmt.Sprintf("请点击下方按钮返回 %s 查看结果。", name)
	}

	var buf bytes.Buffer
	err := appHandoffTemplate.Execute(&buf, struct {
		Title       string
		Initial     string
		StatusText  string
		SubText     string
		ButtonText  string
		HintText    string
		SafeHref    template.URL
		RedirectURL string
	}{
		Title:       "正在返回 " + name,
		Initial:     initial,
		StatusText:  statusText,
		SubText:     subText,
		ButtonText:  "立即返回 " + name,
		HintText:    "若未自动唤起应用，请点击上方按钮手动返回",
		SafeHref:    template.URL(redirectURL),
		RedirectURL: redirectURL,
	})
	if err != nil {
		http.Error(w, "渲染唤起页面失败", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}
