package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"gorm.io/gorm"
)

// MiniappHandler 处理小程序 / 原生 App 的免浏览器登录与资料维护端点。
//
// 与面向浏览器的 /api/auth、/api/user 不同，这里的接口全部以 Bearer Access Token 为凭证，
// 不依赖 Cookie 与设备指纹，可直接被微信小程序、uni-app、iOS / Android 原生客户端调用。
type MiniappHandler struct {
	authService    *service.AuthService
	tokenService   *service.TokenService
	oauthService   *service.OAuthService
	userService    *service.UserService
	miniappService *service.MiniAppService
	db             *gorm.DB
	cfg            *config.Config
}

// NewMiniappHandler 创建 MiniappHandler。
func NewMiniappHandler(
	authService *service.AuthService,
	tokenService *service.TokenService,
	oauthService *service.OAuthService,
	userService *service.UserService,
	miniappService *service.MiniAppService,
	db *gorm.DB,
	cfg *config.Config,
) *MiniappHandler {
	return &MiniappHandler{
		authService:    authService,
		tokenService:   tokenService,
		oauthService:   oauthService,
		userService:    userService,
		miniappService: miniappService,
		db:             db,
		cfg:            cfg,
	}
}

// flow 构造小程序登录三态机所需的依赖集合。
func (h *MiniappHandler) flow() *miniAppFlow {
	return &miniAppFlow{
		db:           h.db,
		authService:  h.authService,
		oauthService: h.oauthService,
		tokenService: h.tokenService,
		cfg:          h.cfg,
	}
}

// Login 处理 POST /api/miniapp/login。
//
// 入参：
//
//	{
//	  "client_id":     "必填，SSO 应用 Client ID",
//	  "client_secret": "机密客户端必填；公开客户端可省略",
//	  "code":          "必填，wx.login() 返回的临时登录凭证",
//	  "phone_code":    "可选，button open-type=getPhoneNumber 返回的手机号凭证，登录成功后顺带绑定",
//	  "nickname":      "可选，wx.getUserProfile 得到的昵称，仅首次建号时使用",
//	  "avatar_url":    "可选，微信头像地址，仅首次建号时使用"
//	}
//
// 服务端自行调用 jscode2session，小程序端无需自建后端、也无需接触 AppSecret。
// 响应与 /api/auth/miniapp/exchange 完全一致（三态机），并额外返回 unionid。
func (h *MiniappHandler) Login(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClientID     string `json:"client_id"`
		ClientSecret string `json:"client_secret"`
		Code         string `json:"code"`
		PhoneCode    string `json:"phone_code"`
		Nickname     string `json:"nickname"`
		AvatarURL    string `json:"avatar_url"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体格式无效"})
		return
	}

	req.ClientID = strings.TrimSpace(req.ClientID)
	req.ClientSecret = strings.TrimSpace(req.ClientSecret)
	req.Code = strings.TrimSpace(req.Code)
	req.PhoneCode = strings.TrimSpace(req.PhoneCode)

	if req.ClientID == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "client_id 与 code 均为必填项"})
		return
	}

	// 1. 校验应用身份：机密客户端必须携带 client_secret，公开客户端（如小程序）可省略。
	app, err := h.oauthService.GetApplicationByClientID(req.ClientID)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "应用凭据无效"})
		return
	}
	if app.IsConfidential {
		if req.ClientSecret == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "机密客户端需要 client_secret"})
			return
		}
		if _, err := h.oauthService.ValidateClientCredentials(req.ClientID, req.ClientSecret); err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "应用凭据无效"})
			return
		}
	}

	// 2. 解析该应用的小程序凭据：以微信客户端 Referer 的 appid 匹配多小程序列表，
	// 无 Referer 取默认条目，再回落全局兜底。
	_, creds, err := h.miniappService.ResolveCredentials(req.ClientID, r.Referer())
	if err != nil {
		status := http.StatusBadRequest
		if !errors.Is(err, service.ErrMiniAppNotConfigured) && !errors.Is(err, service.ErrMiniAppRefererUnknown) {
			status = http.StatusInternalServerError
			log.Printf("[MINIAPP] ResolveCredentials failed: %v", err)
			err = errors.New("解析小程序凭据失败")
		}
		writeJSON(w, status, map[string]string{"error": err.Error()})
		return
	}

	// 3. 服务端换取 unionid（拿不到即报错，不做 openid 降级）。
	wxSession, err := h.miniappService.Code2Session(r.Context(), creds, req.Code)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	extra := map[string]interface{}{
		"unionid": wxSession.UnionID,
	}

	opts := miniAppResolveOptions{
		AllowAutoRegister: app.AllowAutoRegister,
		Extra:             extra,
	}

	// 4. 可选：登录成功后用 phone_code 直接完成手机号绑定（一次调用搞定登录 + 绑定）。
	if req.PhoneCode != "" {
		phoneCode := req.PhoneCode
		opts.OnAuthorized = func(req2 *http.Request, user *database.User) (map[string]interface{}, error) {
			return h.bindPhoneWithWeChat(req2.Context(), req2, user, app.ClientID, phoneCode)
		}
	}

	loggedInUser := h.flow().resolve(w, r, app, miniAppIdentity{
		UnionID:  wxSession.UnionID,
		Nickname: strings.TrimSpace(req.Nickname),
		Avatar:   strings.TrimSpace(req.AvatarURL),
	}, opts)

	// 仅在真正取得登录态时记录带 IP 的审计（小程序由用户设备直连，非三方后端转发）。
	if loggedInUser != nil {
		h.authService.LogAudit(loggedInUser.ID, "miniapp_login", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"client_id":       app.ClientID,
			"unionid":         wxSession.UnionID,
			"auto_register":   app.AllowAutoRegister,
			"credential_from": creds.Source,
			"phone_bound":     req.PhoneCode != "",
		})
	}
}

// BindPhoneNumber 处理 POST /api/miniapp/phone-bind。
//
// 入参：{ "client_id": "...", "code": "<button open-type=getPhoneNumber 返回的 code>" }
// 凭证：Bearer Access Token（或已认证的会话）。
func (h *MiniappHandler) BindPhoneNumber(w http.ResponseWriter, r *http.Request) {
	user := h.resolveUser(r)
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或凭证已过期"})
		return
	}

	var req struct {
		ClientID string `json:"client_id"`
		Code     string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体格式无效"})
		return
	}

	req.ClientID = strings.TrimSpace(req.ClientID)
	req.Code = strings.TrimSpace(req.Code)
	if req.ClientID == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "client_id 与 code 均为必填项"})
		return
	}

	if isSuperAdminUser(user) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能修改超级管理员的手机号"})
		return
	}

	if _, err := h.bindPhoneWithWeChat(r.Context(), r, user, req.ClientID, req.Code); err != nil {
		status := http.StatusBadRequest
		switch {
		case errors.Is(err, service.ErrMiniAppNotConfigured):
			// 配置缺失属于服务端问题，但需要让小程序端能直接展示给运营人员。
			status = http.StatusBadRequest
		case errors.Is(err, errPhoneConflict):
			status = http.StatusConflict
		default:
			if strings.Contains(err.Error(), "系统") || strings.Contains(err.Error(), "网络") {
				status = http.StatusBadGateway
			}
		}
		writeJSON(w, status, map[string]string{"error": sanitizeError(err)})
		return
	}

	updated, err := h.userService.GetProfile(user.ID)
	if err != nil {
		updated = user
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"success":        true,
		"message":        "手机号绑定成功",
		"phone":          updated.Phone,
		"phone_verified": updated.PhoneVerified,
	})
}

// errPhoneConflict 表示手机号已被其他账号占用。
var errPhoneConflict = errors.New("该手机号已被其他账号绑定，无法重复绑定")

// bindPhoneWithWeChat 通过微信动态 code 换取手机号并绑定到指定账号。
// 返回的 map 会被合并进登录响应（当作为 OnAuthorized 钩子调用时）。
func (h *MiniappHandler) bindPhoneWithWeChat(ctx context.Context, r *http.Request, user *database.User, clientID, phoneCode string) (map[string]interface{}, error) {
	_, creds, err := h.miniappService.ResolveCredentials(clientID, r.Referer())
	if err != nil {
		return nil, err
	}

	phone, err := h.miniappService.GetPhoneNumber(ctx, creds, phoneCode)
	if err != nil {
		return nil, err
	}

	// 幂等：已经是当前账号的已验证手机号则直接返回。
	if user.Phone == phone && user.PhoneVerified {
		return map[string]interface{}{"phone_bound": false, "phone": phone}, nil
	}

	if _, err := h.userService.BindPhone(user.ID, phone); err != nil {
		if strings.Contains(err.Error(), "已被其他账号绑定") {
			return nil, errPhoneConflict
		}
		return nil, err
	}

	h.userService.LogAudit(user.ID, "bind_phone_miniapp", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"phone":     phone,
		"client_id": clientID,
		"channel":   "wechat_miniapp",
	})

	return map[string]interface{}{"phone_bound": true, "phone": phone}, nil
}

// resolveUser 从请求上下文中取出已认证用户；若无中间件注入则回退解析 Bearer Access Token。
// 这让该 handler 既能挂在 Authenticate 中间件之后，也能被独立调用（含单元测试）。
func (h *MiniappHandler) resolveUser(r *http.Request) *database.User {
	if user := middleware.UserFromContext(r.Context()); user != nil {
		return user
	}

	authHeader := r.Header.Get("Authorization")
	if !strings.HasPrefix(authHeader, "Bearer ") {
		return nil
	}
	tokenStr := strings.TrimPrefix(authHeader, "Bearer ")

	claims, err := h.tokenService.ValidateAccessToken(tokenStr)
	if err != nil || claims == nil {
		return nil
	}
	userID := claims.UserID
	if userID == "" {
		userID = claims.Subject
	}
	if userID == "" {
		return nil
	}

	user, err := h.authService.GetUserByID(userID)
	if err != nil {
		return nil
	}
	return user
}

// isSuperAdminUser 与管理端超管保护策略保持一致。
func isSuperAdminUser(user *database.User) bool {
	return user != nil && (user.Username == "admin" || user.Email == "admin@sso.local")
}

// canOperateOnUser 判断当前操作者是否有权对目标用户执行管理写操作：
// 普通管理员不得操作超级管理员的任何资料、凭据、会话或应用授权；
// 仅超级管理员可操作超级管理员账号（仍受核心字段与防自锁策略约束）。
func canOperateOnUser(actor, target *database.User) bool {
	if actor == nil {
		return false
	}
	if isSuperAdminUser(target) {
		return isSuperAdminUser(actor)
	}
	return true
}
