package handler

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
	"gorm.io/gorm"
)

// AgentHandler 承载 AI Agent 接入 SSO 的 HTTP 端点：
//   - Device Authorization Grant（RFC 8628）设备授权与确认；
//   - Agent 委托授权（Phase C）代人操作的实时人审流程。
//
// 令牌签发统一委托 TokenService.GenerateAgentAccessToken，
// 令牌领取的状态机与防重放在 AgentService 中收口。
type AgentHandler struct {
	agentService *service.AgentService
	oauthService *service.OAuthService
	tokenService *service.TokenService
	authService  *service.AuthService
	emailService *service.EmailService
	smsService   *service.SMSService
	db           *gorm.DB
	cfg          *config.Config
}

func NewAgentHandler(
	agentService *service.AgentService,
	oauthService *service.OAuthService,
	tokenService *service.TokenService,
	authService *service.AuthService,
	emailService *service.EmailService,
	smsService *service.SMSService,
	db *gorm.DB,
	cfg *config.Config,
) *AgentHandler {
	return &AgentHandler{
		agentService: agentService,
		oauthService: oauthService,
		tokenService: tokenService,
		authService:  authService,
		emailService: emailService,
		smsService:   smsService,
		db:           db,
		cfg:          cfg,
	}
}

// frontendURL 读取系统设置中的前端地址，用于拼装确认页 URL。
func (h *AgentHandler) frontendURL() string {
	u := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
	return strings.TrimRight(u, "/")
}

// ---------- Device Authorization Grant (RFC 8628) ----------

// DeviceAuthorize handles POST /api/oauth/device_authorization.
// 设备/Agent 侧发起：client 认证 + 请求 scope，返回 device_code 与人类可读 user_code。
func (h *AgentHandler) DeviceAuthorize(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request"})
		return
	}

	app, err := h.authenticateAgentClient(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_client"})
		return
	}

	scopes := strings.TrimSpace(r.FormValue("scope"))
	if scopes == "" {
		scopes = "openid profile"
	}
	if !h.oauthService.ValidateScopes(app, scopes) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_scope"})
		return
	}

	nonce := r.FormValue("nonce")
	resp, err := h.agentService.CreateDeviceCode(app, scopes, h.frontendURL(), nonce)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "server_error"})
		return
	}

	// 完整 URL（RFC 8628 建议同时给出 verification_uri_complete，扫码即用）
	resp2 := map[string]interface{}{
		"device_code":               resp.DeviceCode,
		"user_code":                 resp.UserCode,
		"verification_uri":          resp.VerificationURI,
		"verification_uri_complete": resp.VerificationURI + "?user_code=" + resp.UserCode,
		"expires_in":                resp.ExpiresIn,
		"interval":                  resp.Interval,
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp2)
}

// DeviceVerifyInfo handles GET /api/oauth/device/verify?user_code=XXXX-XXXX.
// 供浏览器确认页读取待授权请求的只读展示信息（应用名、scope），不含任何敏感码。
func (h *AgentHandler) DeviceVerifyInfo(w http.ResponseWriter, r *http.Request) {
	userCode := r.URL.Query().Get("user_code")
	if userCode == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 user_code"})
		return
	}
	dc, err := h.agentService.LookupDeviceCodeByUserCode(userCode)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": mapAgentErr(err)})
		return
	}
	var app database.Application
	appName := dc.ClientID
	if err := h.db.Where("client_id = ?", dc.ClientID).First(&app).Error; err == nil {
		appName = app.Name
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"user_code":  dc.UserCode,
		"app_name":   appName,
		"scopes":     strings.Fields(dc.Scopes),
		"status":     dc.Status,
		"expires_at": dc.ExpiresAt,
	})
}

// DeviceApprove handles POST /api/oauth/device/approve（需登录）。
func (h *AgentHandler) DeviceApprove(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}
	var req struct {
		UserCode string `json:"user_code"`
	}
	if err := decodeJSONBody(r, &req); err != nil || req.UserCode == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 user_code"})
		return
	}

	dc, err := h.agentService.LookupDeviceCodeByUserCode(req.UserCode)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": mapAgentErr(err)})
		return
	}
	sessionID := ""
	if sess := middleware.SessionFromContext(r.Context()); sess != nil {
		sessionID = sess.ID
	}
	if err := h.agentService.ApproveDeviceCode(req.UserCode, user.ID, sessionID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": mapAgentErr(err)})
		return
	}

	if cu := middleware.UserFromContext(r.Context()); cu != nil {
		h.logAudit(cu.ID, "device_flow_approve", r, map[string]interface{}{
			"client_id": dc.ClientID,
			"scopes":    dc.Scopes,
		})
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "approved"})
}

// DeviceDeny handles POST /api/oauth/device/deny（需登录）。
func (h *AgentHandler) DeviceDeny(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}
	var req struct {
		UserCode string `json:"user_code"`
	}
	if err := decodeJSONBody(r, &req); err != nil || req.UserCode == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 user_code"})
		return
	}
	if err := h.agentService.DenyDeviceCode(req.UserCode); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": mapAgentErr(err)})
		return
	}
	h.logAudit(user.ID, "device_flow_deny", r, map[string]interface{}{"user_code": req.UserCode})
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "denied"})
}

// HandleDeviceTokenGrant 是 token 端点 grant_type=urn:ietf:params:oauth:grant-type:device_code 的实现。
// 由 OAuthHandler.Token 分发调用，强制认证调用方客户端并核对设备码归属（RFC 8628 §3.4）。
func (h *AgentHandler) HandleDeviceTokenGrant(w http.ResponseWriter, r *http.Request) {
	app, err := h.authenticateAgentClient(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_client"})
		return
	}
	deviceCode := r.FormValue("device_code")
	if deviceCode == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request", "error_description": "缺少 device_code"})
		return
	}

	result, err := h.agentService.PollDeviceToken(deviceCode, app.ClientID)
	if err != nil {
		code, desc := deviceErrCode(err)
		resp := map[string]string{"error": code}
		if desc != "" {
			resp["error_description"] = desc
		}
		if code == "slow_down" || code == "authorization_pending" {
			resp["interval"] = "5"
		}
		writeJSON(w, http.StatusBadRequest, resp)
		return
	}

	dc := result.DeviceCode
	accessToken, expiry, err := h.tokenService.GenerateAgentAccessToken(service.AgentTokenOptions{
		User:      result.User,
		SessionID: dc.SessionID,
		Audience:  dc.ClientID,
		Scope:     dc.Scopes,
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "server_error"})
		return
	}

	resp := map[string]interface{}{
		"access_token": accessToken,
		"token_type":   "Bearer",
		"expires_in":   int(expiry.Seconds()),
		"scope":        dc.Scopes,
	}
	if hasExactScope(dc.Scopes, "openid") {
		if idToken, err := h.tokenService.GenerateIDTokenWithScope(result.User, dc.ClientID, dc.SessionID, dc.Nonce, dc.Scopes); err == nil {
			resp["id_token"] = idToken
		}
	}
	if dc.SessionID != "" {
		_ = h.tokenService.RegisterSessionClient(dc.SessionID, dc.ClientID)
	}
	h.logAudit(result.User.ID, "device_flow_token", r, map[string]interface{}{"client_id": dc.ClientID})

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp)
}

// HandleClientCredentialsGrant 是 grant_type=client_credentials 的实现：
// 纯机器对机器令牌，subject 为 Agent 自身，不代表任何用户。
func (h *AgentHandler) HandleClientCredentialsGrant(w http.ResponseWriter, r *http.Request) {
	app, err := h.authenticateAgentClient(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_client"})
		return
	}
	if !app.IsConfidential {
		writeJSON(w, http.StatusUnauthorized, map[string]string{
			"error":             "invalid_client",
			"error_description": "client_credentials 仅限机密客户端使用",
		})
		return
	}

	scopes := strings.TrimSpace(r.FormValue("scope"))
	if scopes == "" {
		scopes = "openid"
	}
	if !h.oauthService.ValidateScopes(app, scopes) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_scope"})
		return
	}

	accessToken, expiry, err := h.tokenService.GenerateAgentAccessToken(service.AgentTokenOptions{
		User:     nil,
		Audience: app.ClientID,
		Scope:    scopes,
		Expiry:   1 * time.Hour,
		Act:      &service.ActorClaim{Sub: app.ClientID, ClientID: app.ClientID, Type: "agent"},
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "server_error"})
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"access_token": accessToken,
		"token_type":   "Bearer",
		"expires_in":   int(expiry.Seconds()),
		"scope":        scopes,
	})
}

// ---------- Agent 委托授权（Phase C） ----------

// CreateDelegation handles POST /api/agent-auth/request（Agent 用 client 凭证发起）。
func (h *AgentHandler) CreateDelegation(w http.ResponseWriter, r *http.Request) {
	app, err := h.authenticateAgentClient(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_client"})
		return
	}

	var req struct {
		TargetEmail string `json:"target_email"`
		TargetPhone string `json:"target_phone"`
		Action      string `json:"action"`
		Scopes      string `json:"scopes"`
	}
	if err := decodeJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}
	req.TargetEmail = strings.TrimSpace(req.TargetEmail)
	req.TargetPhone = strings.TrimSpace(req.TargetPhone)
	if req.TargetEmail == "" && req.TargetPhone == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "必须提供 target_email 或 target_phone"})
		return
	}
	if req.Action == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "必须说明委托动作 action"})
		return
	}

	req.Scopes = strings.TrimSpace(req.Scopes)
	if req.Scopes == "" {
		req.Scopes = "openid"
	}
	if !h.oauthService.ValidateScopes(app, req.Scopes) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_scope", "error_description": "请求的委托范围超出应用允许范围"})
		return
	}

	// 定位目标用户：统一错误响应防邮箱/手机号账号枚举
	var target database.User
	q := h.db
	if req.TargetEmail != "" {
		q = q.Where("LOWER(email) = LOWER(?)", req.TargetEmail)
	} else {
		q = q.Where("phone = ?", req.TargetPhone)
	}
	if err := q.First(&target).Error; err != nil || !target.IsActive || target.DeletionScheduledAt != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error":             "invalid_target",
			"error_description": "无法向该目标发起委托授权",
		})
		return
	}
	// 单目标用户 5 分钟内委托请求限频（防短信/邮件轰炸）
	var recentCount int64
	if err := h.db.Model(&database.AgentDelegation{}).
		Where("user_id = ? AND created_at > ?", target.ID, time.Now().Add(-5*time.Minute)).
		Count(&recentCount).Error; err == nil && recentCount >= 3 {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{
			"error":             "slow_down",
			"error_description": "该目标近期委托请求过于频繁，请稍后重试",
		})
		return
	}

	d, confirmCode, err := h.agentService.CreateDelegationRequest(app, target.ID, req.TargetEmail, req.TargetPhone, req.Action, req.Scopes)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "server_error"})
		return
	}

	// 通过既有通知通道下发确认码（失败不阻断，Agent 仍可轮询）
	h.notifyDelegation(&target, app.Name, req.Action, confirmCode)

	h.logAudit(target.ID, "agent_delegation_request", r, map[string]interface{}{
		"client_id": app.ClientID,
		"action":    req.Action,
		"scopes":    req.Scopes,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"delegation_id":    d.ID,
		"status":           d.Status,
		"verification_uri": h.frontendURL() + "/agent-delegations",
		"expires_in":       int(time.Until(d.ExpiresAt).Seconds()),
		"interval":         d.IntervalSec,
	})
}

// notifyDelegation 优先短信、其次邮件下发 6 位确认码。
func (h *AgentHandler) notifyDelegation(user *database.User, appName, action, code string) {
	if h.smsService != nil && user.Phone != "" && user.PhoneVerified {
		if err := h.smsService.SendCustomCode(user.Phone, code, "agent_delegation"); err == nil {
			return
		}
	}
	if h.emailService != nil && user.Email != "" {
		subject := "【安全确认】" + appName + " 请求代您操作"
		body := appName + " 请求代表您执行：" + action + "\n\n确认码：" + code + "\n\n如非本人操作，请忽略并尽快修改密码。该确认码 15 分钟内有效。"
		_ = h.emailService.SendRawEmail(user.Email, subject, body)
	}
}

// ConfirmDelegation handles POST /api/agent-auth/confirm（目标用户凭确认码批准，需登录）。
func (h *AgentHandler) ConfirmDelegation(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}
	var req struct {
		DelegationID string `json:"delegation_id"`
		Code         string `json:"code"`
	}
	if err := decodeJSONBody(r, &req); err != nil || req.DelegationID == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 delegation_id 或 code"})
		return
	}
	if err := h.agentService.ConfirmDelegation(req.DelegationID, user.ID, req.Code); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": mapAgentErr(err)})
		return
	}
	h.logAudit(user.ID, "agent_delegation_approve", r, map[string]interface{}{"delegation_id": req.DelegationID})
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "approved"})
}

// DenyDelegation handles POST /api/agent-auth/deny（需登录）。
func (h *AgentHandler) DenyDelegation(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}
	var req struct {
		DelegationID string `json:"delegation_id"`
	}
	if err := decodeJSONBody(r, &req); err != nil || req.DelegationID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 delegation_id"})
		return
	}
	if err := h.agentService.DenyDelegation(req.DelegationID, user.ID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": mapAgentErr(err)})
		return
	}
	h.logAudit(user.ID, "agent_delegation_deny", r, map[string]interface{}{"delegation_id": req.DelegationID})
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "denied"})
}

// PollDelegation handles POST /api/agent-auth/poll（Agent 用 client 凭证轮询领取委托令牌）。
func (h *AgentHandler) PollDelegation(w http.ResponseWriter, r *http.Request) {
	app, err := h.authenticateAgentClient(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_client"})
		return
	}
	var req struct {
		DelegationID string `json:"delegation_id"`
	}
	if err := decodeJSONBody(r, &req); err != nil || req.DelegationID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 delegation_id"})
		return
	}

	result, rawToken, err := h.agentService.PollDelegationToken(req.DelegationID, app.ClientID)
	if err != nil {
		if errors.Is(err, service.ErrAccessDenied) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "access_denied", "error_description": "委托归属不符"})
			return
		}
		code, desc := delegationErrCode(err)
		resp := map[string]string{"error": code}
		if desc != "" {
			resp["error_description"] = desc
		}
		writeJSON(w, http.StatusBadRequest, resp)
		return
	}

	d := result.Delegation
	accessToken, expiry, err := h.tokenService.GenerateAgentAccessToken(service.AgentTokenOptions{
		User:     result.User,
		Audience: d.ClientID,
		Scope:    d.Scopes,
		Expiry:   10 * time.Minute, // 委托令牌短时效
		Act:      &service.ActorClaim{Sub: d.ClientID, ClientID: d.ClientID, Type: "agent"},
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "server_error"})
		return
	}
	_ = rawToken // 一次性领取凭证的哈希已落库；此处直接签发 JWT 委托令牌

	h.logAudit(result.User.ID, "agent_delegation_consume", r, map[string]interface{}{
		"client_id": d.ClientID,
		"action":    d.Action,
	})

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"access_token":    accessToken,
		"token_type":      "Bearer",
		"expires_in":      int(expiry.Seconds()),
		"scope":           d.Scopes,
		"delegation_id":   d.ID,
		"delegated_action": d.Action,
	})
}

// ListMyDelegations handles GET /api/user/agent-delegations（需登录，用户中心「Agent 授权」页）。
func (h *AgentHandler) ListMyDelegations(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}
	list, err := h.agentService.ListUserDelegations(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "加载失败"})
		return
	}
	type item struct {
		ID         string     `json:"id"`
		ClientID   string     `json:"client_id"`
		AppName    string     `json:"app_name"`
		Action     string     `json:"action"`
		Scopes     []string   `json:"scopes"`
		Status     string     `json:"status"`
		ExpiresAt  time.Time  `json:"expires_at"`
		ConfirmedAt *time.Time `json:"confirmed_at"`
		CreatedAt  time.Time  `json:"created_at"`
	}
	out := make([]item, 0, len(list))
	for _, d := range list {
		appName := d.ClientID
		var app database.Application
		if err := h.db.Select("name").Where("client_id = ?", d.ClientID).First(&app).Error; err == nil {
			appName = app.Name
		}
		out = append(out, item{
			ID: d.ID, ClientID: d.ClientID, AppName: appName,
			Action: d.Action, Scopes: strings.Fields(d.Scopes), Status: d.Status,
			ExpiresAt: d.ExpiresAt, ConfirmedAt: d.ConfirmedAt, CreatedAt: d.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, out)
}

// ---------- 共享工具 ----------

// authenticateAgentClient 复用 OAuth 的 client 认证：机密客户端校验 secret，
// 公开客户端（device flow 常见）仅凭 client_id 定位。
func (h *AgentHandler) authenticateAgentClient(r *http.Request) (*database.Application, error) {
	clientID, clientSecret, _ := r.BasicAuth()
	if clientID == "" {
		clientID = r.FormValue("client_id")
		clientSecret = r.FormValue("client_secret")
	}
	if clientID == "" {
		return nil, errors.New("missing client_id")
	}
	var app database.Application
	if err := h.db.Where("client_id = ?", clientID).First(&app).Error; err != nil {
		return nil, errors.New("invalid client")
	}
	if app.IsConfidential {
		if clientSecret == "" {
			return nil, errors.New("secret required")
		}
		if _, err := h.oauthService.ValidateClientCredentials(clientID, clientSecret); err != nil {
			return nil, err
		}
	}
	return &app, nil
}

// logAudit 统一记录 Agent 相关审计（敏感字段交由 AuditService 脱敏）。
func (h *AgentHandler) logAudit(userID, action string, r *http.Request, meta map[string]interface{}) {
	h.authService.LogAudit(userID, action, ExtractIP(r), r.UserAgent(), meta)
}

// mapAgentErr 把服务层错误映射为面向用户的中文提示（不泄露内部细节）。
func mapAgentErr(err error) string {
	switch {
	case errors.Is(err, service.ErrDeviceCodeNotFound), errors.Is(err, service.ErrDelegationNotFound):
		return "请求不存在或已过期"
	case errors.Is(err, service.ErrExpiredToken):
		return "请求已过期"
	case errors.Is(err, service.ErrAccessDenied), errors.Is(err, service.ErrDelegationDenied):
		return "授权被拒绝"
	case errors.Is(err, service.ErrInvalidConfirmCode):
		return "确认码无效"
	default:
		return "操作失败"
	}
}

// deviceErrCode 将设备轮询错误映射为标准 OAuth error code。
func deviceErrCode(err error) (string, string) {
	switch {
	case errors.Is(err, service.ErrAuthorizationPending):
		return "authorization_pending", "用户尚未完成授权"
	case errors.Is(err, service.ErrSlowDown):
		return "slow_down", "轮询过于频繁"
	case errors.Is(err, service.ErrAccessDenied):
		return "access_denied", "用户拒绝了授权"
	case errors.Is(err, service.ErrExpiredToken):
		return "expired_token", "device_code 已过期"
	default:
		return "invalid_grant", "device_code 无效"
	}
}

// delegationErrCode 将委托轮询错误映射为标准 OAuth error code。
func delegationErrCode(err error) (string, string) {
	switch {
	case errors.Is(err, service.ErrDelegationPending):
		return "authorization_pending", "用户尚未确认委托"
	case errors.Is(err, service.ErrSlowDown):
		return "slow_down", "轮询过于频繁"
	case errors.Is(err, service.ErrDelegationDenied):
		return "access_denied", "用户拒绝了委托"
	case errors.Is(err, service.ErrExpiredToken):
		return "expired_token", "委托请求已过期"
	default:
		return "invalid_grant", "委托请求无效"
	}
}

// 确保 chi 包被引用（路由参数在 router 中绑定，这里保留以备 handler 内扩展）。
var _ = chi.URLParam
