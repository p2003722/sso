package handler

import (
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/provider"
	"sso-server/internal/service"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// miniappProvider 是小程序原生登录使用的社交渠道标识。
const miniappProvider = "wechat_miniapp"

// wechatFamilyProviders 列出所有共享微信开放平台 unionid 的渠道，
// 用于跨端（开放平台网站应用 / 公众号 / 小程序）识别同一微信用户。
var wechatFamilyProviders = []string{"wechat", "wechat_mp", "wechat_miniapp"}

// miniAppFlow 汇集小程序换取登录态所需的依赖。
//
// 它被两个入口复用，保证行为完全一致：
//   - POST /api/auth/miniapp/exchange —— 由小程序自有后端直传 unionid（历史接口）
//   - POST /api/miniapp/login         —— 由 SSO 服务端执行 jscode2session（SDK 推荐入口）
type miniAppFlow struct {
	db           *gorm.DB
	authService  *service.AuthService
	oauthService *service.OAuthService
	tokenService *service.TokenService
	cfg          *config.Config
}

// miniAppIdentity 是一次小程序登录中已确认的微信身份信息。
type miniAppIdentity struct {
	// UnionID 是唯一身份标识：小程序未绑开放平台时微信不下发，登录直接报错，无 openid 兜底。
	UnionID  string
	Nickname string
	Avatar   string
}

// primaryID 返回写入 user_identities.provider_user_id 的标识：unionid，无第二种。
func (i miniAppIdentity) primaryID() string {
	return strings.TrimSpace(i.UnionID)
}

// candidates 返回身份匹配候选集合：仅 unionid。
// 历史 openid 键控记录不再匹配（unionid 是唯一标识，openid 键控记录视为废弃数据）。
func (i miniAppIdentity) candidates() []string {
	if id := strings.TrimSpace(i.UnionID); id != "" {
		return []string{id}
	}
	return nil
}

// miniAppResolveOptions 控制三态机行为。
type miniAppResolveOptions struct {
	// AllowAutoRegister 为 true 时，未注册的微信身份直接建号并签发令牌（免绑定页，零点击）。
	AllowAutoRegister bool
	// Extra 中的字段会合并进最终响应（例如 unionid）。
	Extra map[string]interface{}
	// OnAuthorized 在令牌签发成功后、响应写出前回调，可用于顺带完成手机号绑定等操作。
	// 回调返回的字段会合并进响应体；返回错误时以 phone_bind_error 字段提示，不影响登录本身。
	OnAuthorized func(r *http.Request, user *database.User) (map[string]interface{}, error)
}

// resolve 执行小程序登录三态机并直接写出 JSON 响应：
//  1. 未注册：{ registered:false, authorized:false, temp_token, bind_url }
//  2. 已注册未授权：{ registered:true, authorized:false, user_id, consent_token, consent_url }
//  3. 已注册已授权：{ registered:true, authorized:true, access_token, refresh_token, user }
//
// 返回值为最终取得登录态的用户；处于未注册 / 未授权态时返回 nil，便于调用方补充审计日志。
func (f *miniAppFlow) resolve(w http.ResponseWriter, r *http.Request, app *database.Application, ident miniAppIdentity, opts miniAppResolveOptions) *database.User {
	candidates := ident.candidates()
	if len(candidates) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少微信身份标识 (unionid)"})
		return nil
	}

	var identity database.UserIdentity
	err := f.db.WithContext(r.Context()).
		Where("provider IN ? AND provider_user_id IN ?", wechatFamilyProviders, candidates).
		First(&identity).Error

	if errors.Is(err, gorm.ErrRecordNotFound) {
		if opts.AllowAutoRegister {
			return f.autoRegisterAndIssue(w, r, app, ident, opts)
		}
		f.writeBindState(w, r, app, ident, opts)
		return nil
	}
	if err != nil {
		log.Printf("[MINIAPP] Database query error: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "系统查询错误"})
		return nil
	}

	var user database.User
	if err := f.db.WithContext(r.Context()).First(&user, "id = ?", identity.UserID).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取关联用户失败"})
		return nil
	}

	if !user.IsActive {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "该用户已被禁用"})
		return nil
	}
	if user.DeletionScheduledAt != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "账号正在等待注销"})
		return nil
	}

	if !f.ensureConsent(w, r, app, &user, ident, opts) {
		return nil
	}

	f.issueTokens(w, r, app, &user, "", opts)
	return &user
}

// writeBindState 输出「未注册」态：签发临时令牌并返回前端绑定页地址。
func (f *miniAppFlow) writeBindState(w http.ResponseWriter, r *http.Request, app *database.Application, ident miniAppIdentity, opts miniAppResolveOptions) {
	userInfo := &provider.UserInfo{
		ProviderUserID: ident.primaryID(),
		Name:           ident.Nickname,
		AvatarURL:      ident.Avatar,
		RawData: map[string]interface{}{
			"client_id": app.ClientID,
			"unionid":   ident.UnionID,
		},
	}

	tempToken, err := f.authService.CreateTempSocialLogin(miniappProvider, userInfo)
	if err != nil {
		log.Printf("[MINIAPP] CreateTempSocialLogin failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "初始化注册绑定会话失败"})
		return
	}

	bindURL := fmt.Sprintf("%s/social-bind?temp_token=%s&provider=%s&client_id=%s&from=miniapp",
		strings.TrimRight(f.frontendURL(), "/"), tempToken, miniappProvider, url.QueryEscape(app.ClientID))

	writeJSON(w, http.StatusOK, mergeExtra(map[string]interface{}{
		"registered": false,
		"authorized": false,
		"temp_token": tempToken,
		"bind_url":   bindURL,
	}, opts.Extra))
}

// autoRegisterAndIssue 输出「免绑建号」态：直接创建账号、授予 consent 并签发令牌。
func (f *miniAppFlow) autoRegisterAndIssue(w http.ResponseWriter, r *http.Request, app *database.Application, ident miniAppIdentity, opts miniAppResolveOptions) *database.User {
	userInfo := &provider.UserInfo{
		ProviderUserID: ident.primaryID(),
		Name:           ident.Nickname,
		AvatarURL:      ident.Avatar,
		RawData: map[string]interface{}{
			"client_id": app.ClientID,
			"unionid":   ident.UnionID,
			"source":    "miniapp_auto_register",
		},
	}

	// 复用 SocialLogin：它会生成唯一用户名、几何头像，并建立 wechat_miniapp 身份绑定。
	user, session, err := f.authService.SocialLogin(miniappProvider, userInfo, ExtractIP(r), r.UserAgent(), "")
	if err != nil {
		log.Printf("[MINIAPP] auto register SocialLogin failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "自动建号失败：" + sanitizeError(err)})
		return nil
	}

	sessionID := ""
	if session != nil {
		sessionID = session.ID
		_ = f.tokenService.RegisterSessionClient(sessionID, app.ClientID)
	}

	defaultScopes := allowedDefaultMiniAppScopes(f.oauthService, app)
	if err := f.oauthService.SaveConsent(user.ID, app.ID, defaultScopes); err != nil {
		log.Printf("[MINIAPP] auto register SaveConsent failed: %v", err)
	}

	f.authService.LogAudit(user.ID, "miniapp_auto_register", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"client_id": app.ClientID,
		"provider":  miniappProvider,
	})

	f.issueTokens(w, r, app, user, sessionID, opts)
	return user
}

// ensureConsent 校验（或按全局设置自动授予）用户对该应用的授权。
// 返回 false 表示已写出「未授权」态响应，调用方应直接 return。
func (f *miniAppFlow) ensureConsent(w http.ResponseWriter, r *http.Request, app *database.Application, user *database.User, ident miniAppIdentity, opts miniAppResolveOptions) bool {
	var consent database.Consent
	consentErr := f.db.WithContext(r.Context()).Where("user_id = ? AND app_id = ?", user.ID, app.ID).First(&consent).Error

	autoConsent := database.GetSetting(f.db, "auto_consent", "false") == "true"
	if autoConsent && errors.Is(consentErr, gorm.ErrRecordNotFound) {
		defaultScopes := allowedDefaultMiniAppScopes(f.oauthService, app)
		if err := f.oauthService.SaveConsent(user.ID, app.ID, defaultScopes); err != nil {
			log.Printf("[MINIAPP] auto consent save failed: %v", err)
		}
		consentErr = nil
	}

	if errors.Is(consentErr, gorm.ErrRecordNotFound) {
		// 已注册但未授权：签发一次性 consent_token，引导前端授权页。
		tempConsentID := uuid.New().String()
		tempConsent := database.TempSocialLogin{
			ID:             tempConsentID,
			Provider:       "miniapp_consent",
			ProviderUserID: user.ID,
			ProviderName:   user.DisplayName,
			ProviderEmail:  user.Email,
			ProviderAvatar: user.AvatarURL,
			ProviderData:   app.ClientID,
			ExpiresAt:      time.Now().Add(10 * time.Minute),
			CreatedAt:      time.Now(),
		}
		if err := f.db.WithContext(r.Context()).Create(&tempConsent).Error; err != nil {
			log.Printf("[MINIAPP] Create TempSocialLogin for consent failed: %v", err)
		}

		consentURL := fmt.Sprintf("%s/consent?consent_token=%s&client_id=%s&scope=openid+profile+email&response_type=code&state=miniapp&from=miniapp",
			strings.TrimRight(f.frontendURL(), "/"), tempConsentID, url.QueryEscape(app.ClientID))

		writeJSON(w, http.StatusOK, mergeExtra(map[string]interface{}{
			"registered":    true,
			"authorized":    false,
			"user_id":       user.ID,
			"consent_token": tempConsentID,
			"consent_url":   consentURL,
		}, opts.Extra))
		return false
	}
	if consentErr != nil {
		log.Printf("[MINIAPP] Consent query error: %v", consentErr)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "检查应用授权状态失败"})
		return false
	}
	return true
}

func allowedDefaultMiniAppScopes(oauthSvc *service.OAuthService, app *database.Application) string {
	var allowed []string
	for _, sc := range []string{"openid", "profile", "email"} {
		if oauthSvc == nil || app == nil || oauthSvc.ValidateScopes(app, sc) {
			allowed = append(allowed, sc)
		}
	}
	if len(allowed) == 0 {
		return "openid"
	}
	return strings.Join(allowed, " ")
}

// issueTokens 签发 access_token / refresh_token 并输出用户资料。
// sessionID 非空时签发有状态令牌（可被后台强制下线），为空时签发纯无状态令牌。
func (f *miniAppFlow) issueTokens(w http.ResponseWriter, r *http.Request, app *database.Application, user *database.User, sessionID string, opts miniAppResolveOptions) {
	grantedScopes := allowedDefaultMiniAppScopes(f.oauthService, app)
	var consent database.Consent
	if err := f.db.WithContext(r.Context()).Select("granted_scopes").Where("user_id = ? AND app_id = ?", user.ID, app.ID).First(&consent).Error; err == nil && strings.TrimSpace(consent.GrantedScopes) != "" {
		grantedScopes = strings.TrimSpace(consent.GrantedScopes)
	}

	accessToken, err := f.tokenService.GenerateAccessTokenWithScope(user, sessionID, app.ClientID, grantedScopes)
	if err != nil {
		log.Printf("[MINIAPP] GenerateAccessToken failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "生成访问凭证失败"})
		return
	}

	refreshToken, err := f.tokenService.GenerateRefreshTokenWithSessionAndScope(user, app.ID, sessionID, grantedScopes)
	if err != nil {
		log.Printf("[MINIAPP] GenerateRefreshToken failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "生成刷新凭证失败"})
		return
	}

	resp := map[string]interface{}{
		"registered":    true,
		"authorized":    true,
		"access_token":  accessToken,
		"token_type":    "Bearer",
		"expires_in":    int(f.tokenService.GetJWTExpiry().Seconds()),
		"refresh_token": refreshToken,
		"user": map[string]interface{}{
			"id":             user.ID,
			"username":       user.Username,
			"display_name":   user.DisplayName,
			"avatar_url":     FormatAvatarURL(user.AvatarURL, f.frontendURL()),
			"email":          user.Email,
			"phone":          user.Phone,
			"phone_verified": user.PhoneVerified,
			"role":           user.Role,
		},
	}
	mergeExtra(resp, opts.Extra)

	// 登录成功后的附加动作（如小程序手机号快捷绑定）。
	if opts.OnAuthorized != nil {
		extra, hookErr := opts.OnAuthorized(r, user)
		mergeExtra(resp, extra)
		if hookErr != nil {
			log.Printf("[MINIAPP] OnAuthorized hook failed for user %s: %v", user.ID, hookErr)
			resp["phone_bind_error"] = sanitizeError(hookErr)
		} else if len(extra) > 0 {
			// 资料可能已被回调更新（如新绑定的手机号），同步刷新响应中的 user 字段。
			var refreshed database.User
			if err := f.db.First(&refreshed, "id = ?", user.ID).Error; err == nil {
				resp["user"] = map[string]interface{}{
					"id":             refreshed.ID,
					"username":       refreshed.Username,
					"display_name":   refreshed.DisplayName,
					"avatar_url":     FormatAvatarURL(refreshed.AvatarURL, f.frontendURL()),
					"email":          refreshed.Email,
					"phone":          refreshed.Phone,
					"phone_verified": refreshed.PhoneVerified,
					"role":           refreshed.Role,
				}
			}
		}
	}

	writeJSON(w, http.StatusOK, resp)
}

func (f *miniAppFlow) frontendURL() string {
	frontendURL := database.GetSetting(f.db, "frontend_url", f.cfg.FrontendURL)
	if frontendURL == "" {
		frontendURL = "http://localhost:3000"
	}
	return frontendURL
}

// mergeExtra 将额外字段合并进响应体，不覆盖三态机的保留字段。
func mergeExtra(resp map[string]interface{}, extra map[string]interface{}) map[string]interface{} {
	for k, v := range extra {
		if _, exists := resp[k]; exists {
			continue
		}
		resp[k] = v
	}
	return resp
}
