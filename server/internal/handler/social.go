package handler

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/provider"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const socialRelayCookieName = "social_relay"
const socialUIModeCookieName = "social_ui_mode"

// normalizeSocialUIMode 仅允许受控的 UI 授权模式值（popup / embed）。
func normalizeSocialUIMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "popup":
		return "popup"
	case "embed":
		return "embed"
	default:
		return ""
	}
}

// setOrClearSocialUIModeCookie 记录或清除本次第三方授权的 UI 呈现模式，
// 防止跨站 COOP 清空 window.opener 后回调页无法识别弹出小窗或内嵌帧身份。
func setOrClearSocialUIModeCookie(w http.ResponseWriter, uiMode string, sameSite http.SameSite, secure bool) {
	if uiMode != "" {
		http.SetCookie(w, &http.Cookie{
			Name:     socialUIModeCookieName,
			Value:    uiMode,
			Path:     "/",
			MaxAge:   600,
			HttpOnly: true,
			SameSite: sameSite,
			Secure:   secure,
		})
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     socialUIModeCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
	})
}

// buildSocialAuthorizePayload 组装内嵌扫码初始化 JSON 响应（严禁包含 client_secret）。
func buildSocialAuthorizePayload(providerName, clientID, redirectURI, state, authURL string, r *http.Request) map[string]string {
	payload := map[string]string{
		"provider":     providerName,
		"client_id":    clientID,
		"redirect_uri": redirectURI,
		"state":        state,
		"auth_url":     authURL,
	}

	switch providerName {
	case "wechat":
		qrParams := url.Values{
			"appid":         {clientID},
			"scope":         {"snsapi_login"},
			"redirect_uri":  {redirectURI},
			"state":         {state},
			"login_type":    {"jssdk"},
			"self_redirect": {"false"},
			"stylelite":     {"1"},
			// 关闭本机快捷登录端口探测，避免触发 Chrome 本地网络权限弹窗并保证二维码布局稳定
			"fast_login":   {"0"},
			// 固定输出白底黑码，放入站内纯白二维码瓷片后明暗双主题均零色差
			"style":        {"black"},
			"color_scheme": {"light"},
		}
		payload["wechat_iframe_url"] = "https://open.weixin.qq.com/connect/qrconnect?" + qrParams.Encode()
	case "feishu":
		gotoParams := url.Values{
			"client_id":     {clientID},
			"redirect_uri":  {redirectURI},
			"response_type": {"code"},
			"state":         {state},
		}
		payload["feishu_goto_url"] = "https://passport.feishu.cn/suite/passport/oauth/authorize?" + gotoParams.Encode()
	}

	return payload
}

func (h *SocialHandler) resolveFrontendBaseURL(r *http.Request) string {
	frontendURL := strings.TrimRight(strings.TrimSpace(database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)), "/")
	if middleware.IsTrustedProxy(r) {
		xfh := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Host"), ",")[0])
		if xfh != "" {
			scheme := "http"
			if r.TLS != nil || strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https") {
				scheme = "https"
			}
			candidate := scheme + "://" + xfh
			if u, err := url.Parse(frontendURL); err == nil && strings.EqualFold(u.Host, xfh) {
				return strings.TrimRight(candidate, "/")
			}
		}
	}
	return frontendURL
}

func (h *SocialHandler) redirectToRelayPage(w http.ResponseWriter, r *http.Request, relayID, errMsg string) {
	target := h.resolveFrontendBaseURL(r) + "/auth/relay"
	params := url.Values{}
	if relayID != "" {
		params.Set("id", relayID)
	}
	if errMsg != "" {
		params.Set("error", errMsg)
	}
	if len(params) > 0 {
		target += "?" + params.Encode()
	}
	http.Redirect(w, r, target, http.StatusTemporaryRedirect)
}

// SocialHandler handles social OAuth login endpoints.
type SocialHandler struct {
	authService  *service.AuthService
	tokenService *service.TokenService
	oauthService *service.OAuthService
	db           *gorm.DB
	cfg          *config.Config
}

// NewSocialHandler creates a new SocialHandler.
func NewSocialHandler(authService *service.AuthService, tokenService *service.TokenService, oauthService *service.OAuthService, db *gorm.DB, cfg *config.Config) *SocialHandler {
	return &SocialHandler{
		authService:  authService,
		tokenService: tokenService,
		oauthService: oauthService,
		db:           db,
		cfg:          cfg,
	}
}

func (h *SocialHandler) getOrSetDeviceID(w http.ResponseWriter, r *http.Request) string {
	cookie, err := r.Cookie("device_id")
	if err == nil && cookie != nil {
		if deviceID, valid := h.authService.VerifyDeviceID(cookie.Value); valid {
			return deviceID
		}
	}
	newUUID := uuid.New().String()
	signedVal := h.authService.SignDeviceID(newUUID)

	cookieSameSite := http.SameSiteLaxMode
	cookieSecure := true
	if isLocalhost(r) {
		cookieSecure = false
	}

	http.SetCookie(w, &http.Cookie{
		Name:     "device_id",
		Value:    signedVal,
		Path:     "/",
		MaxAge:   30 * 24 * 60 * 60, // 30天
		HttpOnly: true,
		Secure:   cookieSecure,
		SameSite: cookieSameSite,
	})
	return newUUID
}

func (h *SocialHandler) getProvider(ctx context.Context, providerName string) (provider.Provider, *database.SocialConfig, error) {
	var sc database.SocialConfig
	if err := h.db.WithContext(ctx).First(&sc, "provider = ?", providerName).Error; err != nil {
		return nil, nil, fmt.Errorf("数据库中未配置该第三方登录通道 %s", providerName)
	}
	if !sc.IsActive {
		return nil, nil, fmt.Errorf("第三方登录通道 %s 未启用", providerName)
	}

	// ClientSecret / PrivateKeyPEM 以 ENC: 前缀密文落库，使用前解密（历史明文原样返回）
	sc.ClientSecret = service.DecryptSecretWithKey(h.cfg.EncryptionKey, sc.ClientSecret)
	sc.PrivateKeyPEM = service.DecryptSecretWithKey(h.cfg.EncryptionKey, sc.PrivateKeyPEM)

	var p provider.Provider
	switch providerName {
	case "github":
		p = provider.NewGitHubProvider(sc.ClientID, sc.ClientSecret)
	case "google":
		p = provider.NewGoogleProvider(sc.ClientID, sc.ClientSecret)
	case "wechat":
		p = provider.NewWeChatProvider(sc.ClientID, sc.ClientSecret)
	case "wechat_mp":
		p = provider.NewWeChatMPProvider(sc.ClientID, sc.ClientSecret)
	case "qq":
		p = provider.NewQQProvider(sc.ClientID, sc.ClientSecret)
	case "weibo":
		p = provider.NewWeiboProvider(sc.ClientID, sc.ClientSecret)
	case "gitee":
		p = provider.NewGiteeProvider(sc.ClientID, sc.ClientSecret)
	case "gitcode":
		p = provider.NewGitCodeProvider(sc.ClientID, sc.ClientSecret)
	case "apple":
		p = provider.NewAppleProvider(sc.ClientID, sc.TeamID, sc.KeyID, sc.PrivateKeyPath, sc.PrivateKeyPEM)
	case "gitlab":
		p = provider.NewGitLabProvider(sc.ClientID, sc.ClientSecret)
	case "discord":
		p = provider.NewDiscordProvider(sc.ClientID, sc.ClientSecret)
	case "feishu":
		p = provider.NewFeishuProvider(sc.ClientID, sc.ClientSecret)
	case "microsoft":
		p = provider.NewMicrosoftProvider(sc.ClientID, sc.ClientSecret)
	case "facebook":
		p = provider.NewFacebookProvider(sc.ClientID, sc.ClientSecret)
	case "twitter":
		p = provider.NewTwitterProvider(sc.ClientID, sc.ClientSecret)
	default:
		return nil, nil, fmt.Errorf("不支持的登录通道：%s", providerName)
	}
	return p, &sc, nil
}

// Authorize handles GET /api/social/{provider}/authorize.
func (h *SocialHandler) Authorize(w http.ResponseWriter, r *http.Request) {
	providerName := chi.URLParam(r, "provider")

	p, sc, err := h.getProvider(r.Context(), providerName)
	if err != nil {
		if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("format")), "json") {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}
		renderBrowserErrorPage(w, http.StatusBadRequest, "登录通道不可用", sanitizeError(err), h.resolveFrontendBaseURL(r)+"/login")
		return
	}

	// Generate state token for CSRF protection
	// 当 add_account=1 时禁止自动绑定到当前已登录账号，确保作为「添加其他账号」独立登录
	isAddAccount := r.URL.Query().Get("add_account") == "1" || strings.EqualFold(r.URL.Query().Get("add_account"), "true")
	stateUUID := uuid.New().String()
	var loggedInUserID string
	if !isAddAccount {
		if cookie, err := r.Cookie("sso_session"); err == nil && cookie.Value != "" {
			deviceID := h.getOrSetDeviceID(w, r)
			if u, _, _, err := h.authService.ValidateSession(cookie.Value, ExtractIP(r), deviceID); err == nil {
				loggedInUserID = u.ID
			}
		}
	}
	state := stateUUID + ":" + loggedInUserID

	if providerName == "twitter" || providerName == "gitlab" {
		verifier := provider.GeneratePKCEVerifier()
		state = state + ":" + verifier
	}

	// HMAC sign the state to prevent tampering (using dedicated server-side key, never public JWKS kid)
	mac := hmac.New(sha256.New, h.cfg.ServerHMACKey("social-oauth-state"))
	mac.Write([]byte(state))
	signature := hex.EncodeToString(mac.Sum(nil))
	state = state + ":" + signature

	// Store state in a short-lived cookie
	// In production (HTTPS public domain), use SameSite=None and Secure=true to allow iframe-based WeChat logins.
	// In development (HTTP localhost), use SameSite=Lax and Secure=false.
	cookieSecure := true
	cookieSameSite := http.SameSiteNoneMode
	if isLocalhost(r) {
		cookieSecure = false
		cookieSameSite = http.SameSiteLaxMode
	}
	http.SetCookie(w, &http.Cookie{
		Name:     "oauth_state",
		Value:    state,
		Path:     "/",
		MaxAge:   600, // 10 minutes
		HttpOnly: true,
		SameSite: cookieSameSite,
		Secure:   cookieSecure,
	})
	uiMode := normalizeSocialUIMode(r.URL.Query().Get("ui_mode"))
	setOrClearSocialUIModeCookie(w, uiMode, cookieSameSite, cookieSecure)

	// Store original client application redirect URL if present (仅允许站内相对路径并编码写入)
	redirectParam := r.URL.Query().Get("redirect")
	if redirectParam != "" && isSafeLocalRedirectPath(redirectParam) {
		http.SetCookie(w, &http.Cookie{
			Name:     "social_redirect",
			Value:    url.QueryEscape(redirectParam),
			Path:     "/",
			MaxAge:   600, // 10 minutes
			HttpOnly: true,
			SameSite: cookieSameSite,
			Secure:   cookieSecure,
		})
		if app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, redirectParam); isAppFlow {
			setOAuthAppFlowCookie(w, r, h.cfg, app.ClientID, platform)
		} else {
			clearOAuthAppFlowCookie(w, r)
		}
	} else {
		http.SetCookie(w, &http.Cookie{
			Name:     "social_redirect",
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			HttpOnly: true,
			SameSite: cookieSameSite,
			Secure:   cookieSecure,
		})
	}

	// 跨端链接授权：支持从 /auth/relay?id=<relayID> 携带 relay 参数进入微信或其他第三方 OAuth 流程
	relayParam := strings.TrimSpace(r.URL.Query().Get("relay"))
	if relayParam != "" {
		relayRecord, err := h.authService.GetLoginRelayByID(relayParam)
		if err != nil {
			h.redirectToRelayPage(w, r, relayParam, sanitizeError(err))
			return
		}
		if time.Now().After(relayRecord.ExpiresAt) || relayRecord.Status != "pending" {
			h.redirectToRelayPage(w, r, relayParam, "跨端登录链接已失效或已处理")
			return
		}
		http.SetCookie(w, &http.Cookie{
			Name:     socialRelayCookieName,
			Value:    relayParam,
			Path:     "/",
			MaxAge:   600,
			HttpOnly: true,
			SameSite: cookieSameSite,
			Secure:   cookieSecure,
		})
	} else {
		http.SetCookie(w, &http.Cookie{
			Name:     socialRelayCookieName,
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			HttpOnly: true,
		})
	}

	// Store seamless login flag if present in query or target redirect application
	seamlessParam := r.URL.Query().Get("seamless")
	modeParam := r.URL.Query().Get("mode")
	isSeamless := seamlessParam == "1" || seamlessParam == "true" || seamlessParam == "wechat" || modeParam == "wechat_seamless"
	if !isSeamless && redirectParam != "" {
		if u, err := url.Parse(redirectParam); err == nil {
			cid := u.Query().Get("client_id")
			if cid != "" {
				var app database.Application
				if err := h.db.Where("client_id = ?", cid).First(&app).Error; err == nil && app.AllowAutoRegister {
					isSeamless = true
				}
			}
			if !isSeamless {
				sParam := u.Query().Get("seamless")
				mParam := u.Query().Get("mode")
				if sParam == "1" || sParam == "true" || sParam == "wechat" || mParam == "wechat_seamless" {
					isSeamless = true
				}
			}
		}
	}

	seamlessValue := ""
	seamlessMaxAge := -1
	if isSeamless {
		seamlessValue = "1"
		seamlessMaxAge = 600
	}
	http.SetCookie(w, &http.Cookie{
		Name:     "social_seamless",
		Value:    seamlessValue,
		Path:     "/",
		MaxAge:   seamlessMaxAge,
		HttpOnly: true,
		SameSite: cookieSameSite,
		Secure:   cookieSecure,
	})

	addAccountVal := ""
	addAccountMaxAge := -1
	if isAddAccount {
		addAccountVal = "1"
		addAccountMaxAge = 600
	}
	http.SetCookie(w, &http.Cookie{
		Name:     "social_add_account",
		Value:    addAccountVal,
		Path:     "/",
		MaxAge:   addAccountMaxAge,
		HttpOnly: true,
		SameSite: cookieSameSite,
		Secure:   cookieSecure,
	})

	redirectURI := sc.RedirectURL
	if redirectURI == "" {
		if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("format")), "json") {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "未配置重定向回调地址"})
			return
		}
		renderBrowserErrorPage(w, http.StatusBadRequest, "登录通道配置缺失", "未配置重定向回调地址，请联系管理员。", h.resolveFrontendBaseURL(r)+"/login")
		return
	}

	authURL := p.GetAuthURL(state, redirectURI)
	if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("format")), "json") {
		writeJSON(w, http.StatusOK, buildSocialAuthorizePayload(providerName, sc.ClientID, redirectURI, state, authURL, r))
		return
	}
	http.Redirect(w, r, authURL, http.StatusTemporaryRedirect)
}

// Callback handles GET /api/social/{provider}/callback.
func (h *SocialHandler) Callback(w http.ResponseWriter, r *http.Request) {
	providerName := chi.URLParam(r, "provider")

	p, sc, err := h.getProvider(r.Context(), providerName)
	if err != nil {
		h.redirectToFrontend(w, r, "", sanitizeError(err))
		return
	}

	// Check for errors from the provider
	if errMsg := r.FormValue("error"); errMsg != "" {
		errDesc := r.FormValue("error_description")
		log.Printf("[SOCIAL] Provider %s returned error: %s - %s", providerName, errMsg, errDesc)
		h.redirectToFrontend(w, r, "", mapSocialOAuthError(errMsg))
		return
	}

	// Verify state
	stateCookie, err := r.Cookie("oauth_state")
	if err != nil || stateCookie.Value == "" {
		log.Printf("[SOCIAL] State cookie verification failed for %s: cookie error: %v, cookie: %+v", providerName, err, stateCookie)
		h.redirectToFrontend(w, r, "", "缺少 state 参数，认证失效")
		return
	}
	state := r.FormValue("state")
	if state != stateCookie.Value {
		log.Printf("[SOCIAL] State value mismatch for %s: query state: %s, cookie state: %s", providerName, state, stateCookie.Value)
		h.redirectToFrontend(w, r, "", "无效的 state 参数，可能存在跨站请求伪造")
		return
	}

	// Verify HMAC signature on state
	stateParts := strings.Split(state, ":")
	if len(stateParts) < 3 {
		log.Printf("[SOCIAL] State format invalid for %s: %s", providerName, state)
		h.redirectToFrontend(w, r, "", "无效的 state 格式")
		return
	}
	stateSig := stateParts[len(stateParts)-1]
	stateData := strings.Join(stateParts[:len(stateParts)-1], ":")
	stateMac := hmac.New(sha256.New, h.cfg.ServerHMACKey("social-oauth-state"))
	stateMac.Write([]byte(stateData))
	expectedSig := hex.EncodeToString(stateMac.Sum(nil))
	if !hmac.Equal([]byte(stateSig), []byte(expectedSig)) {
		log.Printf("[SOCIAL] State HMAC verification failed for %s", providerName)
		h.redirectToFrontend(w, r, "", "state 签名验证失败")
		return
	}

	// Clear state cookie
	http.SetCookie(w, &http.Cookie{
		Name:     "oauth_state",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
	})

	code := r.FormValue("code")
	if code == "" {
		h.redirectToFrontend(w, r, "", "未获取到授权码")
		return
	}

	redirectURI := sc.RedirectURL

	// Try to get currently logged-in user from state parameter first,
	// then fall back to session cookie (which might be blocked on cross-site POST requests).
	var currentUser *database.User
	var linkUserID string
	var verifier string
	// stateParts excludes the signature (last element was removed to form stateData)
	dataParts := strings.Split(stateData, ":")
	if len(dataParts) >= 2 {
		linkUserID = dataParts[1]
		if len(dataParts) >= 3 {
			verifier = dataParts[2]
		}
	}

	// Exchange code for token
	ctx := r.Context()
	if verifier != "" {
		ctx = context.WithValue(ctx, "code_verifier", verifier)
	}

	tokenResp, err := p.ExchangeCode(ctx, code, redirectURI)
	if err != nil {
		log.Printf("[SOCIAL] Token exchange failed for %s: %v", providerName, err)
		h.redirectToFrontend(w, r, "", "交换访问令牌失败")
		return
	}

	// Get user info
	userInfo, err := p.GetUserInfo(ctx, tokenResp)
	if err != nil {
		log.Printf("[SOCIAL] Get user info failed for %s: %v", providerName, err)
		h.redirectToFrontend(w, r, "", "获取第三方用户信息失败")
		return
	}

	// 若当前回调来自跨端链接授权（social_relay Cookie 非空），绝不自动放行原设备，
	// 而是先查找对应 SSO 账号并挂入 awaiting_confirm 状态（进入强制 3 秒冷静期二次确认页）。
	if relayCookie, err := r.Cookie(socialRelayCookieName); err == nil && relayCookie.Value != "" {
		relayID := relayCookie.Value
		http.SetCookie(w, &http.Cookie{
			Name:     socialRelayCookieName,
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			HttpOnly: true,
		})

		var relayIdentity database.UserIdentity
		var relayQuery *gorm.DB
		if providerName == "wechat" || providerName == "wechat_mp" || providerName == "wechat_miniapp" {
			relayQuery = h.db.WithContext(r.Context()).Where("provider IN ? AND provider_user_id = ?", []string{"wechat", "wechat_mp", "wechat_miniapp"}, userInfo.ProviderUserID)
		} else {
			relayQuery = h.db.WithContext(r.Context()).Where("provider = ? AND provider_user_id = ?", providerName, userInfo.ProviderUserID)
		}
		if findErr := relayQuery.First(&relayIdentity).Error; findErr != nil {
			if errors.Is(findErr, gorm.ErrRecordNotFound) {
				tempToken, tempErr := h.authService.CreateTempSocialLogin(providerName, userInfo)
				if tempErr != nil {
					h.redirectToRelayPage(w, r, relayID, "初始化账号绑定会话失败")
					return
				}
				targetBind := fmt.Sprintf("%s/social-bind?temp_token=%s&provider=%s&redirect=%s",
					h.resolveFrontendBaseURL(r),
					url.QueryEscape(tempToken),
					url.QueryEscape(providerName),
					url.QueryEscape("/auth/relay?id="+relayID),
				)
				http.Redirect(w, r, targetBind, http.StatusTemporaryRedirect)
				return
			}
			h.redirectToRelayPage(w, r, relayID, "查询绑定账号失败")
			return
		}

		_, rawConfirmToken, attachErr := h.authService.AttachRelayIdentity(relayID, relayIdentity.UserID, providerName)
		if attachErr != nil {
			h.redirectToRelayPage(w, r, relayID, sanitizeError(attachErr))
			return
		}
		setRelayConfirmCookie(w, r, rawConfirmToken)
		h.redirectToRelayPage(w, r, relayID, "")
		return
	}

	if linkUserID != "" {
		var u database.User
		if err := h.db.WithContext(r.Context()).First(&u, "id = ?", linkUserID).Error; err == nil {
			currentUser = &u
		} else {
			log.Printf("[SOCIAL] Failed to find user %s from state for provider %s: %v", linkUserID, providerName, err)
		}
	}

	socialRedirectHint := ""
	if redirectCookie, err := r.Cookie("social_redirect"); err == nil && redirectCookie.Value != "" {
		if unesc, uerr := url.QueryUnescape(redirectCookie.Value); uerr == nil && isSafeLocalRedirectPath(unesc) {
			socialRedirectHint = unesc
		} else if isSafeLocalRedirectPath(redirectCookie.Value) {
			socialRedirectHint = redirectCookie.Value
		}
	}
	flowApp, flowPlatform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, socialRedirectHint)
	sessOpts := buildSessionCreateOptions(flowApp, flowPlatform, isAppFlow)

	isSocialAddAccount := false
	if addCookie, err := r.Cookie("social_add_account"); err == nil && addCookie.Value == "1" {
		isSocialAddAccount = true
	}
	if isSocialAddAccount {
		http.SetCookie(w, &http.Cookie{
			Name:     "social_add_account",
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			HttpOnly: true,
		})
	}

	if currentUser == nil && !isAppFlow && !isSocialAddAccount {
		if cookie, err := r.Cookie("sso_session"); err == nil && cookie.Value != "" {
			deviceID := h.getOrSetDeviceID(w, r)
			if u, _, _, err := h.authService.ValidateSession(cookie.Value, ExtractIP(r), deviceID); err == nil {
				currentUser = u
			}
		}
	}

	var user *database.User
	var session *database.Session

	if currentUser != nil {
		// User is already logged in: link the identity
		var err error
		deviceID := h.getOrSetDeviceID(w, r)
		user, session, err = h.authService.LinkSocialIdentity(currentUser.ID, providerName, userInfo, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
		if err != nil {
			log.Printf("[SOCIAL] Link identity failed for %s: %v", providerName, err)
			h.redirectToFrontend(w, r, "bind_error", "绑定账号失败："+sanitizeError(err))
			return
		}
	} else {
		// Check if identity already exists in DB
		var identity database.UserIdentity
		var query *gorm.DB
		if providerName == "wechat" || providerName == "wechat_mp" || providerName == "wechat_miniapp" {
			query = h.db.WithContext(r.Context()).Where("provider IN ? AND provider_user_id = ?", []string{"wechat", "wechat_mp", "wechat_miniapp"}, userInfo.ProviderUserID)
		} else {
			query = h.db.WithContext(r.Context()).Where("provider = ? AND provider_user_id = ?", providerName, userInfo.ProviderUserID)
		}
		err := query.First(&identity).Error

		if errors.Is(err, gorm.ErrRecordNotFound) {
			// Check if seamless mode is active for WeChat
			isWechat := providerName == "wechat" || providerName == "wechat_mp"
			isSeamless := false
			if isWechat {
				if scCookie, err := r.Cookie("social_seamless"); err == nil && scCookie.Value == "1" {
					isSeamless = true
				}
				if !isSeamless && database.GetSetting(h.db, "wechat_seamless_auto_register", "false") == "true" {
					isSeamless = true
				}
				if !isSeamless && socialRedirectHint != "" {
					if u, err := url.Parse(socialRedirectHint); err == nil {
						cid := u.Query().Get("client_id")
						if cid != "" {
							var app database.Application
							if err := h.db.Where("client_id = ?", cid).First(&app).Error; err == nil && app.AllowAutoRegister {
								isSeamless = true
							}
						}
						if !isSeamless {
							sParam := u.Query().Get("seamless")
							mParam := u.Query().Get("mode")
							if sParam == "1" || sParam == "true" || sParam == "wechat" || mParam == "wechat_seamless" {
								isSeamless = true
							}
						}
					}
				}
			}

			if isSeamless {
				// Direct auto-register and login! Skip /social-bind
				deviceID := h.getOrSetDeviceID(w, r)
				user, session, err = h.authService.SocialLogin(providerName, userInfo, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
				if err != nil {
					log.Printf("[SOCIAL] Seamless SocialLogin failed for %s: %v", providerName, err)
					h.redirectToFrontend(w, r, "", "微信无感登录失败："+sanitizeError(err))
					return
				}
			} else {
				// No identity link exists yet! Proceed to interactive binding/registration flow.
				tempToken, err := h.authService.CreateTempSocialLogin(providerName, userInfo)
				if err != nil {
					log.Printf("[SOCIAL] CreateTempSocialLogin failed for %s: %v", providerName, err)
					h.redirectToFrontend(w, r, "", "初始化绑定会话失败")
					return
				}
				statusVal := fmt.Sprintf("social_bind&temp_token=%s&provider=%s", tempToken, providerName)
				h.redirectToFrontend(w, r, statusVal, "")
				return
			}
		} else if err != nil {
			log.Printf("[SOCIAL] Database query failed for %s: %v", providerName, err)
			h.redirectToFrontend(w, r, "", "系统错误")
			return
		} else {
			// Identity exists: perform normal social login（避免免密建号分支后重复调用 SocialLogin）
			deviceID := h.getOrSetDeviceID(w, r)
			user, session, err = h.authService.SocialLogin(providerName, userInfo, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
			if err != nil {
				var tfErr *service.TwoFactorError
				if errors.As(err, &tfErr) {
					h.authService.LogAudit(tfErr.UserID, "social_login", ExtractIP(r), r.UserAgent(), map[string]interface{}{
						"provider":     providerName,
						"requires_2fa": true,
						"device_id":    deviceID,
					})
					statusVal := "2fa"
					if tfErr.Type == "setup" {
						statusVal = "2fa_setup"
					}
					successQuery := fmt.Sprintf("%s&temp_token=%s&user_id=%s", statusVal, tfErr.TempToken, tfErr.UserID)
					h.redirectToFrontend(w, r, successQuery, "")
					return
				}

				var delErr *service.AccountPendingDeletionError
				if errors.As(err, &delErr) {
					statusVal := fmt.Sprintf("account_pending_deletion&user_id=%s&username=%s&temp_token=%s", delErr.UserID, url.QueryEscape(delErr.Username), delErr.TempToken)
					h.redirectToFrontend(w, r, statusVal, "")
					return
				}

				log.Printf("[SOCIAL] Social login failed for %s: %v", providerName, err)
				h.redirectToFrontend(w, r, "", "第三方登录失败")
				return
			}
		}
	}

	// 按会话类型分流写入 Cookie（独立应用授权流绝不覆写门户 sso_session）
	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	action := "social_login"
	if currentUser != nil {
		action = "social_link"
	}
	h.authService.LogAudit(user.ID, action, ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"provider":     providerName,
		"session_type": session.SessionType,
		"client_id":    session.ClientID,
	})

	// Redirect to frontend without token in URL - the session cookie is already set
	statusVal := "login_success"
	if currentUser != nil {
		statusVal = "bind_success&provider=" + providerName
	}
	h.redirectToFrontend(w, r, statusVal, "")
}

// LinkAccount handles GET /api/social/{provider}/link for linking a social account to an existing user.
func (h *SocialHandler) LinkAccount(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}

	providerName := chi.URLParam(r, "provider")
	p, sc, err := h.getProvider(r.Context(), providerName)
	if err != nil {
		if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("format")), "json") {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}
		renderBrowserErrorPage(w, http.StatusBadRequest, "绑定通道不可用", sanitizeError(err), h.resolveFrontendBaseURL(r)+"/profile")
		return
	}

	state := uuid.New().String() + ":" + user.ID
	if providerName == "twitter" || providerName == "gitlab" {
		verifier := provider.GeneratePKCEVerifier()
		state = state + ":" + verifier
	}
	// HMAC sign the state
	linkMac := hmac.New(sha256.New, h.cfg.ServerHMACKey("social-oauth-state"))
	linkMac.Write([]byte(state))
	linkSig := hex.EncodeToString(linkMac.Sum(nil))
	state = state + ":" + linkSig
	cookieSecure := true
	cookieSameSite := http.SameSiteNoneMode
	if isLocalhost(r) {
		cookieSecure = false
		cookieSameSite = http.SameSiteLaxMode
	}
	http.SetCookie(w, &http.Cookie{
		Name:     "oauth_state",
		Value:    state,
		Path:     "/",
		MaxAge:   600,
		HttpOnly: true,
		SameSite: cookieSameSite,
		Secure:   cookieSecure,
	})
	uiMode := normalizeSocialUIMode(r.URL.Query().Get("ui_mode"))
	setOrClearSocialUIModeCookie(w, uiMode, cookieSameSite, cookieSecure)

	redirectURI := sc.RedirectURL
	if redirectURI == "" {
		if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("format")), "json") {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "未配置重定向回调地址"})
			return
		}
		renderBrowserErrorPage(w, http.StatusBadRequest, "绑定通道配置缺失", "未配置重定向回调地址，请联系管理员。", h.resolveFrontendBaseURL(r)+"/profile")
		return
	}

	authURL := p.GetAuthURL(state, redirectURI)
	if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("format")), "json") {
		writeJSON(w, http.StatusOK, buildSocialAuthorizePayload(providerName, sc.ClientID, redirectURI, state, authURL, r))
		return
	}
	http.Redirect(w, r, authURL, http.StatusTemporaryRedirect)
}

func (h *SocialHandler) redirectToFrontend(w http.ResponseWriter, r *http.Request, success, errMsg string) {
	frontendURL := h.resolveFrontendBaseURL(r) + "/auth/callback"
	
	params := url.Values{}

	// Read and clear the social_redirect cookie (兼容已编码与旧明文值)
	redirectParam := ""
	if redirectCookie, err := r.Cookie("social_redirect"); err == nil && redirectCookie.Value != "" {
		if unesc, err := url.QueryUnescape(redirectCookie.Value); err == nil && isSafeLocalRedirectPath(unesc) {
			redirectParam = unesc
		} else if isSafeLocalRedirectPath(redirectCookie.Value) {
			redirectParam = redirectCookie.Value
		}
	}

	// 读取并清除本次授权 UI 模式 Cookie，避免跨站 COOP 清空 window.opener 导致小窗失联
	uiModeParam := ""
	if uiModeCookie, err := r.Cookie(socialUIModeCookieName); err == nil && uiModeCookie.Value != "" {
		uiModeParam = normalizeSocialUIMode(uiModeCookie.Value)
	}

	// 统一 Cookie 安全属性清除全部临时社交 Cookie
	clearSameSite := http.SameSiteNoneMode
	clearSecure := true
	if isLocalhost(r) {
		clearSameSite = http.SameSiteLaxMode
		clearSecure = false
	}
	clearTemp := func(name string) {
		http.SetCookie(w, &http.Cookie{
			Name:     name,
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			HttpOnly: true,
			SameSite: clearSameSite,
			Secure:   clearSecure,
		})
	}
	clearTemp("social_redirect")
	clearTemp(socialUIModeCookieName)
	clearTemp("social_seamless")

	// 读取并清除多账号追加标记，确保整页回跳前端时保留 add_account=1 上下文
	addAccountParam := ""
	if addCookie, err := r.Cookie("social_add_account"); err == nil && addCookie.Value == "1" {
		addAccountParam = "1"
	}
	clearTemp("social_add_account")

	if addAccountParam == "1" {
		params.Set("add_account", "1")
	}
	if redirectParam != "" {
		params.Set("redirect", redirectParam)
	}
	if uiModeParam != "" {
		params.Set("ui_mode", uiModeParam)
	}
	
	if success != "" {
		if strings.Contains(success, "&") {
			parsedQuery, err := url.ParseQuery("status=" + success)
			if err == nil {
				for k, vs := range parsedQuery {
					for _, v := range vs {
						params.Add(k, v)
					}
				}
			} else {
				params.Set("status", success)
			}
		} else {
			params.Set("status", success)
		}
	}
	if errMsg != "" {
		params.Set("error", errMsg)
	}
	
	if len(params) > 0 {
		frontendURL += "?" + params.Encode()
	}
	
	http.Redirect(w, r, frontendURL, http.StatusTemporaryRedirect)
}

// writeJSON is a helper that writes a JSON response.
func writeJSON(w http.ResponseWriter, status int, data interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(data)
}

// setSessionCookie sets the sso_session cookie.
func setSessionCookie(w http.ResponseWriter, r *http.Request, token string, expiry time.Duration) {
	cookieSameSite := http.SameSiteLaxMode
	cookieSecure := true
	if isLocalhost(r) {
		cookieSecure = false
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
func isLocalhost(r *http.Request) bool {
	trusted := middleware.IsTrustedProxy(r)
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

// GetProviders handles GET /api/social/providers.
func (h *SocialHandler) GetProviders(w http.ResponseWriter, r *http.Request) {
	var configs []database.SocialConfig
	if err := h.db.WithContext(r.Context()).Find(&configs, "is_active = ?", true).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取第三方登录通道失败"})
		return
	}
	names := make([]string, 0, len(configs))
	for _, sc := range configs {
		if sc.ClientID != "" {
			names = append(names, sc.Provider)
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"providers": names,
	})
}

// GetTempInfo handles GET /api/social/temp-info.
func (h *SocialHandler) GetTempInfo(w http.ResponseWriter, r *http.Request) {
	tempToken := r.URL.Query().Get("temp_token")
	if tempToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少临时凭证"})
		return
	}

	tempLogin, err := h.authService.GetTempSocialLogin(tempToken)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "无效或已过期的临时会话"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"provider": tempLogin.Provider,
		"email":    tempLogin.ProviderEmail,
		"name":     tempLogin.ProviderName,
		"avatar":   tempLogin.ProviderAvatar,
	})
}

// BindExist handles POST /api/social/bind-exist.
func (h *SocialHandler) BindExist(w http.ResponseWriter, r *http.Request) {
	var req struct {
		TempToken          string `json:"temp_token"`
		UserID             string `json:"user_id"`
		Identifier         string `json:"identifier"`
		Password           string `json:"password"`
		Method             string `json:"method"`
		Code               string `json:"code"`
		TwoFactorTempToken string `json:"two_factor_temp_token"`
		ClientID           string `json:"client_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.TempToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足：temp_token 缺失"})
		return
	}

	var provider string
	var tempLoginData *database.TempSocialLogin
	if tempLogin, err := h.authService.GetTempSocialLogin(req.TempToken); err == nil && tempLogin != nil {
		provider = tempLogin.Provider
		tempLoginData = tempLogin
	}

	deviceID := h.getOrSetDeviceID(w, r)
	flowApp, flowPlatform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, "")
	sessOpts := buildSessionCreateOptions(flowApp, flowPlatform, isAppFlow)
	user, session, err := h.authService.BindSocialToExistingUser(
		req.TempToken,
		req.UserID,
		req.Identifier,
		req.Password,
		req.Method,
		req.Code,
		req.TwoFactorTempToken,
		ExtractIP(r),
		r.UserAgent(),
		deviceID,
		sessOpts,
	)

	if err != nil {
		var tfErr *service.TwoFactorError
		if errors.As(err, &tfErr) {
			h.authService.LogAudit(tfErr.UserID, "social_bind_exist", ExtractIP(r), r.UserAgent(), map[string]interface{}{
				"requires_2fa": true,
				"provider":     provider,
				"device_id":    deviceID,
			})
			writeJSON(w, http.StatusOK, map[string]interface{}{
				"requires_2fa": true,
				"user_id":      tfErr.UserID,
				"temp_token":   tfErr.TempToken,
			})
			return
		}
		if errors.Is(err, service.ErrUserNotFound) || errors.Is(err, service.ErrInvalidPassword) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户名或密码错误"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	// 仅信任服务端在临时社交会话（ProviderData）或 OAuth 流态 Cookie 中记录的 client_id，严禁采信请求体任意 client_id
	targetClientID := ""
	if tempLoginData != nil && tempLoginData.ProviderData != "" {
		var pd map[string]interface{}
		if err := json.Unmarshal([]byte(tempLoginData.ProviderData), &pd); err == nil {
			if cid, ok := pd["client_id"].(string); ok && cid != "" {
				targetClientID = cid
			}
		} else {
			targetClientID = strings.TrimSpace(tempLoginData.ProviderData)
		}
	}
	if targetClientID == "" && flowApp != nil {
		targetClientID = flowApp.ClientID
	}
	if targetClientID != "" {
		if app, err := h.oauthService.GetApplicationByClientID(targetClientID); err == nil && app != nil {
			_ = h.oauthService.SaveConsent(user.ID, app.ID, "openid profile email")
		}
	}

	// Generate JWT access token
	accessToken, err := h.tokenService.GenerateAccessToken(user, session.ID, targetClientID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	// Set session cookie（独立应用流不覆写门户 sso_session）
	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "social_bind_exist", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"provider":     provider,
		"device_id":    deviceID,
		"session_type": session.SessionType,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":       "账户绑定并登录成功",
		"user":          user,
		"access_token":  accessToken,
		"session_id":    session.ID,
		"app_auth_flow": isAppFlow,
	})
}

// BindNew handles POST /api/social/bind-new.
func (h *SocialHandler) BindNew(w http.ResponseWriter, r *http.Request) {
	var req struct {
		TempToken   string `json:"temp_token"`
		Username    string `json:"username"`
		DisplayName string `json:"display_name"`
		Password    string `json:"password"`
		Email       string `json:"email"`
		ClientID    string `json:"client_id"`
		AvatarMode  string `json:"avatar_mode"`
		AvatarData  string `json:"avatar_data"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.TempToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足：temp_token 缺失"})
		return
	}

	var provider string
	var tempLoginData *database.TempSocialLogin
	if tempLogin, err := h.authService.GetTempSocialLogin(req.TempToken); err == nil && tempLogin != nil {
		provider = tempLogin.Provider
		tempLoginData = tempLogin
	}

	deviceID := h.getOrSetDeviceID(w, r)
	flowApp, flowPlatform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, "")
	sessOpts := buildSessionCreateOptions(flowApp, flowPlatform, isAppFlow)
	user, session, err := h.authService.BindSocialToNewUserWithAvatar(
		req.TempToken,
		req.Username,
		req.DisplayName,
		req.Password,
		req.Email,
		req.AvatarMode,
		req.AvatarData,
		ExtractIP(r),
		r.UserAgent(),
		deviceID,
		sessOpts,
	)

	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	// 仅信任服务端在临时社交会话（ProviderData）或 OAuth 流态 Cookie 中记录的 client_id，严禁采信请求体任意 client_id
	targetClientID := ""
	if tempLoginData != nil && tempLoginData.ProviderData != "" {
		var pd map[string]interface{}
		if err := json.Unmarshal([]byte(tempLoginData.ProviderData), &pd); err == nil {
			if cid, ok := pd["client_id"].(string); ok && cid != "" {
				targetClientID = cid
			}
		} else {
			targetClientID = strings.TrimSpace(tempLoginData.ProviderData)
		}
	}
	if targetClientID == "" && flowApp != nil {
		targetClientID = flowApp.ClientID
	}
	if targetClientID != "" {
		if app, err := h.oauthService.GetApplicationByClientID(targetClientID); err == nil && app != nil {
			_ = h.oauthService.SaveConsent(user.ID, app.ID, "openid profile email")
		}
	}

	// Generate JWT access token
	accessToken, err := h.tokenService.GenerateAccessToken(user, session.ID, targetClientID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	// Set session cookie（独立应用流不覆写门户 sso_session）
	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "social_bind_new", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"provider":     provider,
		"device_id":    deviceID,
		"session_type": session.SessionType,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":       "账户创建并登录成功",
		"user":          user,
		"access_token":  accessToken,
		"session_id":    session.ID,
		"app_auth_flow": isAppFlow,
	})
}

// MiniAppExchange handles POST /api/auth/miniapp/exchange.
//
// 历史接口：由小程序自有后端完成 jscode2session 后直传 unionid。
// Input: { "client_id": "...", "client_secret": "...", "unionid": "..." }
// 输出三态（与 POST /api/miniapp/login 完全一致）：
//  1. 未注册：{ registered: false, authorized: false, temp_token: "...", bind_url: "..." }
//  2. 已注册未授权：{ registered: true, authorized: false, user_id: "...", consent_token: "...", consent_url: "..." }
//  3. 已注册已授权：{ registered: true, authorized: true, access_token: "...", refresh_token: "...", user: {...} }
//
// 该端点属于 Server-to-Server 调用，按项目规约不记录带 IP 的用户审计，避免泄露三方后端服务器地址。
func (h *SocialHandler) MiniAppExchange(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClientID     string `json:"client_id"`
		ClientSecret string `json:"client_secret"`
		UnionID      string `json:"unionid"`
	}

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体格式无效"})
		return
	}

	req.ClientID = strings.TrimSpace(req.ClientID)
	req.ClientSecret = strings.TrimSpace(req.ClientSecret)
	req.UnionID = strings.TrimSpace(req.UnionID)

	if req.ClientID == "" || req.ClientSecret == "" || req.UnionID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "client_id、client_secret 和 unionid 均为必填项"})
		return
	}

	app, err := h.oauthService.ValidateClientCredentials(req.ClientID, req.ClientSecret)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "应用凭据无效: " + err.Error()})
		return
	}
	if app.IsDynamic {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "动态注册客户端无权调用小程序 unionid 换票接口"})
		return
	}

	flow := &miniAppFlow{
		db:           h.db,
		authService:  h.authService,
		oauthService: h.oauthService,
		tokenService: h.tokenService,
		cfg:          h.cfg,
	}
	// 保持历史语义：该端点不做免绑建号，未注册一律引导至 /social-bind。
	flow.resolve(w, r, app, miniAppIdentity{UnionID: req.UnionID}, miniAppResolveOptions{})
}
