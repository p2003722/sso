package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// AdminHandler handles admin endpoints.
type AdminHandler struct {
	userService    *service.UserService
	oauthService   *service.OAuthService
	miniappService *service.MiniAppService
	authService    *service.AuthService
	smsService     *service.SMSService
	emailService   *service.EmailService
	db             *gorm.DB
	cfg            *config.Config
	ipService      *service.IPService
	tokenService   *service.TokenService
	brandingCache    *service.BrandingCache
	sigManager       *middleware.SignatureManager
	metricsCollector *MetricsCollector

	setupMu        sync.Mutex
	setupToken     string
	setupTokenFile string
	setupCompleted bool
}

// MetricsCollector 返回绑定当前数据库的 Prometheus 指标采集器实例。
func (h *AdminHandler) MetricsCollector() *MetricsCollector {
	if h.metricsCollector == nil {
		h.metricsCollector = NewMetricsCollector(h.db)
	}
	return h.metricsCollector
}

// SetSignatureManager 注入接口签名管理器，用于向前端签发小时级门户临时票据。
func (h *AdminHandler) SetSignatureManager(sm *middleware.SignatureManager) {
	h.sigManager = sm
}

// InvalidateBrandingCache 清空品牌配置内存缓存。
func (h *AdminHandler) InvalidateBrandingCache() {
	if h != nil && h.brandingCache != nil {
		h.brandingCache.Invalidate()
	}
}

// GetPublicBranding handles GET /api/public/branding（公开免签，禁止缓存以确保后台保存即时热生效）。
// 同时附带 needs_setup 状态与小时级门户临时签名票据，让 SSR 首屏一次拉取全部引导信息。
func (h *AdminHandler) GetPublicBranding(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	b := h.brandingCache.Get(h.db, h.cfg)
	resp := map[string]interface{}{
		"site_title":       b.SiteTitle,
		"site_description": b.SiteDescription,
		"brand_name":       b.BrandName,
		"site_subtitle":    b.SiteSubtitle,
		"copyright_text":   b.CopyrightText,
		"logo_url":         b.LogoURL,
		"favicon_url":      b.FaviconURL,
		"needs_setup":      h.NeedsSetup(),
	}
	if h.sigManager != nil {
		ticket, expiresAt := h.sigManager.IssueWebPortalTicket(time.Now())
		resp["web_ticket"] = ticket
		resp["web_ticket_expires_at"] = expiresAt
	}
	writeJSON(w, http.StatusOK, resp)
}

// GetPublicWebTicket handles GET /api/public/web-ticket（公开免签，下发小时级浏览器门户临时签名票据）。
func (h *AdminHandler) GetPublicWebTicket(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if h.sigManager == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "签名管理器未初始化"})
		return
	}
	ticket, expiresAt := h.sigManager.IssueWebPortalTicket(time.Now())
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"ticket":     ticket,
		"expires_at": expiresAt,
	})
}

// SetSMSService 注入短信服务实例，用于管理端在线测试短信发送。
func (h *AdminHandler) SetSMSService(s *service.SMSService) {
	h.smsService = s
}

// SetEmailService 注入邮件服务实例，用于管理端在线测试邮件发送。
func (h *AdminHandler) SetEmailService(s *service.EmailService) {
	h.emailService = s
}

// Health 健康检查端点（带 2 秒真实数据库探活，用于及时暴露连接阻塞或死锁）。
func (h *AdminHandler) Health(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.db == nil {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	var one int
	if err := h.db.WithContext(ctx).Raw("SELECT 1").Scan(&one).Error; err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"status": "degraded",
			"db":     "error",
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"status": "ok",
		"db":     "ok",
	})
}

// NewAdminHandler creates a new AdminHandler.
func NewAdminHandler(
	userService *service.UserService,
	oauthService *service.OAuthService,
	miniappService *service.MiniAppService,
	db *gorm.DB,
	cfg *config.Config,
	ipService *service.IPService,
	tokenService *service.TokenService,
	authService *service.AuthService,
) *AdminHandler {
	return &AdminHandler{
		userService:    userService,
		oauthService:   oauthService,
		miniappService: miniappService,
		authService:    authService,
		db:             db,
		cfg:            cfg,
		ipService:      ipService,
		tokenService:   tokenService,
		brandingCache:  service.NewBrandingCache(),
	}
}

// ListUsers handles GET /api/admin/users.
func (h *AdminHandler) ListUsers(w http.ResponseWriter, r *http.Request) {
	search := r.URL.Query().Get("search")
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	if page < 1 {
		page = 1
	}
	pageSize, _ := strconv.Atoi(r.URL.Query().Get("page_size"))
	if pageSize < 1 {
		pageSize = 20
	} else if pageSize > 100 {
		pageSize = 100
	}

	users, total, err := h.userService.ListUsers(search, page, pageSize)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取用户列表失败"})
		return
	}

	// Fetch and populate last active times
	userIds := make([]string, len(users))
	for i, u := range users {
		userIds[i] = u.ID
	}
	activeTimes, err := h.userService.GetLastActiveTimes(userIds)
	if err == nil && activeTimes != nil {
		for i := range users {
			if t, ok := activeTimes[users[i].ID]; ok {
				users[i].LastActiveAt = &t
			}
		}
	}

	var statsTotal, statsWith2FA, statsActive, statsDisabled int64
	if h.db != nil {
		h.db.Model(&database.User{}).Count(&statsTotal)
		h.db.Model(&database.User{}).Where("two_factor_enabled = ?", true).Count(&statsWith2FA)
		h.db.Model(&database.User{}).Where("is_active = ?", true).Count(&statsActive)
		h.db.Model(&database.User{}).Where("is_active = ?", false).Count(&statsDisabled)
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"users":     users,
		"total":     total,
		"page":      page,
		"page_size": pageSize,
		"stats": map[string]int64{
			"total":    statsTotal,
			"with_2fa": statsWith2FA,
			"active":   statsActive,
			"disabled": statsDisabled,
		},
	})
}

// SetUserStatus handles PUT /api/admin/users/{id}/status.
func (h *AdminHandler) SetUserStatus(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")

	var req struct {
		IsActive bool `json:"is_active"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	// 先查询目标用户并校验操作者权限，严禁普通管理员启停超级管理员账号
	var target database.User
	if err := h.db.First(&target, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	currentUser := middleware.UserFromContext(r.Context())
	if !canOperateOnUser(currentUser, &target) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权操作超级管理员账号"})
		return
	}
	if isSuperAdminUser(&target) && !req.IsActive {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能禁用超级管理员账号"})
		return
	}

	// 禁止管理员修改自身启用状态
	if currentUser != nil && currentUser.ID == userID {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能修改您自己的启用状态"})
		return
	}

	if err := h.userService.SetUserStatus(userID, req.IsActive); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": sanitizeError(err)})
		return
	}
	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_set_user_status", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"target_user_id": userID,
			"is_active":      req.IsActive,
		})
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "用户状态已更新"})
}

// UpdateUser handles PUT /api/admin/users/{id}.
func (h *AdminHandler) UpdateUser(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")

	var req struct {
		DisplayName string  `json:"display_name"`
		Email       string  `json:"email"`
		Username    string  `json:"username"`
		Phone       string  `json:"phone"`
		Role        string  `json:"role"`
		Groups      *string `json:"groups"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	// Fetch user first to validate current state
	var user database.User
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	// 禁止普通管理员修改超级管理员任何资料
	currentUser := middleware.UserFromContext(r.Context())
	if !canOperateOnUser(currentUser, &user) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权操作超级管理员账号"})
		return
	}

	// 保护超级管理员核心字段
	if isSuperAdminUser(&user) {
		if req.Role != "" && req.Role != "admin" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能更改超级管理员的权限"})
			return
		}
		if req.Username != "" && req.Username != user.Username {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能修改超级管理员的用户名"})
			return
		}
		if req.Email != "" && req.Email != user.Email {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能修改超级管理员的邮箱"})
			return
		}
		if req.Phone != "" && req.Phone != user.Phone {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能修改超级管理员的手机号"})
			return
		}
	} else {
		// Prevent non-super admin from claiming username "admin" or email "admin@sso.local"
		if req.Username == "admin" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能将用户名设置为 'admin'"})
			return
		}
		if req.Email == "admin@sso.local" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能将邮箱设置为 'admin@sso.local'"})
			return
		}
	}

	// Prevent admin from changing their own role
	if currentUser != nil && currentUser.ID == userID && req.Role != "" && req.Role != currentUser.Role {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能修改您自己的角色权限"})
		return
	}

	// Validate role (only super admin can grant or revoke admin role)
	if req.Role != "" && req.Role != "user" && req.Role != "admin" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "角色必须是 'user' 或 'admin'"})
		return
	}
	if req.Role != "" && req.Role != user.Role && !isSuperAdminUser(currentUser) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "仅超级管理员允许调整用户角色权限"})
		return
	}

	// Validate duplicates to return friendly errors
	if req.Username != "" && req.Username != user.Username {
		if err := service.ValidateUsername(req.Username); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		var existing database.User
		if err := h.db.Where("LOWER(username) = LOWER(?) AND id != ?", req.Username, userID).First(&existing).Error; err == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户名已被使用"})
			return
		}
	}
	if req.Email != "" && req.Email != user.Email {
		var existing database.User
		if err := h.db.Where("email = ?", req.Email).First(&existing).Error; err == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "邮箱已被使用"})
			return
		}
	}
	if req.Phone != "" && req.Phone != user.Phone {
		var existing database.User
		if err := h.db.Where("phone = ?", req.Phone).First(&existing).Error; err == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "手机号已被使用"})
			return
		}
	}

	oldGroups := user.Groups
	updates := map[string]interface{}{}
	if req.DisplayName != "" {
		updates["display_name"] = service.NormalizeLegacyEmoji(req.DisplayName)
	}
	if req.Email != "" && req.Email != user.Email {
		updates["email"] = req.Email
		updates["email_verified"] = true
	}
	if req.Username != "" {
		updates["username"] = req.Username
	}
	if req.Phone != "" && req.Phone != user.Phone {
		updates["phone"] = req.Phone
		updates["phone_verified"] = true
	}
	if req.Role != "" {
		updates["role"] = req.Role
	}
	if req.Groups != nil {
		normalizedGroups, _, err := database.NormalizeUserGroups(*req.Groups)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		updates["groups"] = normalizedGroups
	}

	if len(updates) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "没有需要更新的字段"})
		return
	}

	if err := h.db.Model(&user).Updates(updates).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "更新用户信息失败"})
		return
	}
	if currentUser != nil {
		changed := make([]string, 0, len(updates))
		for k := range updates {
			changed = append(changed, k)
		}
		meta := map[string]interface{}{
			"target_user_id": userID,
			"changed_fields": changed,
		}
		if newGroups, ok := updates["groups"].(string); ok && newGroups != oldGroups {
			meta["old_groups"] = oldGroups
			meta["new_groups"] = newGroups
		}
		h.userService.LogAudit(currentUser.ID, "admin_update_user", ExtractIP(r), r.UserAgent(), meta)
	}

	// Reload
	h.db.First(&user, "id = ?", userID)
	writeJSON(w, http.StatusOK, user)
}

// DeleteUser handles DELETE /api/admin/users/{id}.
func (h *AdminHandler) DeleteUser(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")

	// Ensure the current user is the superadmin
	currentUser := middleware.UserFromContext(r.Context())
	if currentUser == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未登录"})
		return
	}

	if !isSuperAdminUser(currentUser) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "只有超级管理员可以删除账号"})
		return
	}

	// Prevent superadmin from deleting themselves
	if userID == currentUser.ID {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能删除超级管理员自身账号"})
		return
	}

	// Fetch target user first to validate they exist
	var user database.User
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	// Prevent deleting other admins if they are also superadmin
	if isSuperAdminUser(&user) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能删除超级管理员账号"})
		return
	}

	// Trigger backchannel logout for all user sessions before deleting
	var sessions []database.Session
	if err := h.db.Where("user_id = ?", userID).Find(&sessions).Error; err == nil {
		var sessionIDs []string
		for _, sess := range sessions {
			sessionIDs = append(sessionIDs, sess.ID)
		}
		if len(sessionIDs) > 0 {
			h.tokenService.TriggerBackchannelLogout(sessionIDs)
		}
	}

	// Delete in a transaction to handle foreign key dependencies (like user_identities, sessions, consents, user_passkeys, etc.)
	err := h.db.Transaction(func(tx *gorm.DB) error {
		// Delete related records
		if err := tx.Where("user_id = ?", userID).Delete(&database.UserIdentity{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", userID).Delete(&database.Session{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", userID).Delete(&database.RefreshToken{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", userID).Delete(&database.AuthorizationCode{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", userID).Delete(&database.Consent{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", userID).Delete(&database.UserPasskey{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", userID).Delete(&database.PasswordHistory{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", userID).Delete(&database.PasswordResetToken{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", userID).Delete(&database.DeviceCode{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", userID).Delete(&database.AgentDelegation{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", userID).Delete(&database.LoginRelay{}).Error; err != nil {
			return err
		}
		// Finally delete the user
		if err := tx.Delete(&user).Error; err != nil {
			return err
		}
		return nil
	})

	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "删除用户失败: " + err.Error()})
		return
	}

	// Log audit trail
	h.userService.LogAudit(currentUser.ID, "admin_delete_user", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"deleted_user_id":  userID,
		"deleted_username": user.Username,
	})

	writeJSON(w, http.StatusOK, map[string]string{"message": "用户删除成功"})
}

// ListApps handles GET /api/admin/apps.
func (h *AdminHandler) ListApps(w http.ResponseWriter, r *http.Request) {
	apps, err := h.oauthService.ListApplications()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取应用列表失败"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"applications": apps,
	})
}

// CreateApp handles POST /api/admin/apps.
func (h *AdminHandler) CreateApp(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name                 string   `json:"name"`
		RedirectURIs         []string `json:"redirect_uris"`
		AllowedScopes        []string `json:"allowed_scopes"`
		IsConfidential       bool     `json:"is_confidential"`
		BackchannelLogoutURI string   `json:"backchannel_logout_uri"`
		LogoURL              string   `json:"logo_url"`
		HomepageURL          string   `json:"homepage_url"`
		ForceHTTPS           bool     `json:"force_https"`
		IsLaxRedirect        bool     `json:"is_lax_redirect"`
		AppType               string   `json:"app_type"`
		AllowAutoRegister     bool     `json:"allow_auto_register"`
		SessionMode           string   `json:"session_mode"`
		MaxAppSessionsPerUser *int     `json:"max_app_sessions_per_user"`
		AppSessionTTLHours    *int     `json:"app_session_ttl_hours"`
		PreferCustomUsername  *bool    `json:"prefer_custom_username"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Name == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "应用名称不能为空"})
		return
	}

	cleanedURIs, err := service.ValidateRegisteredRedirectURIs(req.RedirectURIs, true)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	req.RedirectURIs = cleanedURIs

	if len(req.AllowedScopes) == 0 {
		req.AllowedScopes = []string{"openid", "profile", "email"}
	}

	if req.AppType == "" {
		req.AppType = "universal"
	}

	maxAppSessions := 5
	if req.MaxAppSessionsPerUser != nil {
		maxAppSessions = *req.MaxAppSessionsPerUser
	}
	ttlHours := 0
	if req.AppSessionTTLHours != nil {
		ttlHours = *req.AppSessionTTLHours
	}
	sessionMode, err := service.ValidateSessionPolicy(req.SessionMode, maxAppSessions, ttlHours)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	app, clientSecret, err := h.oauthService.CreateApplication(req.Name, req.RedirectURIs, req.AllowedScopes, req.IsConfidential, req.BackchannelLogoutURI, req.LogoURL, req.HomepageURL, req.ForceHTTPS, req.IsLaxRedirect, req.AppType, req.AllowAutoRegister)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建应用失败"})
		return
	}
	if updated, err := h.oauthService.UpdateApplicationSessionPolicy(app.ID, sessionMode, maxAppSessions, ttlHours); err == nil {
		app = updated
	}
	if req.PreferCustomUsername != nil {
		if updated, err := h.oauthService.UpdateApplicationOIDCOptions(app.ID, *req.PreferCustomUsername); err == nil {
			app = updated
		}
	}
	if currentUser := middleware.UserFromContext(r.Context()); currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_create_app", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"app_id":    app.ID,
			"client_id": app.ClientID,
			"app_name":  app.Name,
		})
	}

	writeJSON(w, http.StatusCreated, map[string]interface{}{
		"application":   app,
		"client_secret": clientSecret,
		"message":       "请立即保存 client_secret，后续将无法再次获取",
	})
}

// UpdateApp handles PUT /api/admin/apps/{id}.
func (h *AdminHandler) UpdateApp(w http.ResponseWriter, r *http.Request) {
	appID := chi.URLParam(r, "id")

	var req struct {
		Name                 string   `json:"name"`
		RedirectURIs         []string `json:"redirect_uris"`
		AllowedScopes        []string `json:"allowed_scopes"`
		BackchannelLogoutURI string   `json:"backchannel_logout_uri"`
		LogoURL              string   `json:"logo_url"`
		HomepageURL          string   `json:"homepage_url"`
		ForceHTTPS           bool     `json:"force_https"`
		IsLaxRedirect        bool     `json:"is_lax_redirect"`
		AppType               string   `json:"app_type"`
		AllowAutoRegister     bool     `json:"allow_auto_register"`
		IsConfidential        bool     `json:"is_confidential"`
		SessionMode           string   `json:"session_mode"`
		MaxAppSessionsPerUser *int     `json:"max_app_sessions_per_user"`
		AppSessionTTLHours    *int     `json:"app_session_ttl_hours"`
		PreferCustomUsername  *bool    `json:"prefer_custom_username"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	cleanedURIs, err := service.ValidateRegisteredRedirectURIs(req.RedirectURIs, true)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	req.RedirectURIs = cleanedURIs

	if req.AppType == "" {
		req.AppType = "universal"
	}

	existingApp, err := h.oauthService.GetApplication(appID)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "应用不存在"})
		return
	}

	sessionMode := existingApp.SessionMode
	if req.SessionMode != "" {
		sessionMode = req.SessionMode
	}
	maxAppSessions := existingApp.MaxAppSessionsPerUser
	if req.MaxAppSessionsPerUser != nil {
		maxAppSessions = *req.MaxAppSessionsPerUser
	}
	ttlHours := existingApp.AppSessionTTLHours
	if req.AppSessionTTLHours != nil {
		ttlHours = *req.AppSessionTTLHours
	}
	sessionMode, err = service.ValidateSessionPolicy(sessionMode, maxAppSessions, ttlHours)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	app, err := h.oauthService.UpdateApplication(appID, req.Name, req.RedirectURIs, req.AllowedScopes, req.BackchannelLogoutURI, req.LogoURL, req.HomepageURL, req.ForceHTTPS, req.IsLaxRedirect, req.AppType, req.AllowAutoRegister, req.IsConfidential)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	if updated, err := h.oauthService.UpdateApplicationSessionPolicy(app.ID, sessionMode, maxAppSessions, ttlHours); err == nil {
		app = updated
	}
	if req.PreferCustomUsername != nil {
		if updated, err := h.oauthService.UpdateApplicationOIDCOptions(app.ID, *req.PreferCustomUsername); err == nil {
			app = updated
		}
	}
	if currentUser := middleware.UserFromContext(r.Context()); currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_update_app", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"app_id":    app.ID,
			"client_id": app.ClientID,
			"app_name":  app.Name,
		})
	}

	writeJSON(w, http.StatusOK, app)
}

// DeleteApp handles DELETE /api/admin/apps/{id}.
func (h *AdminHandler) DeleteApp(w http.ResponseWriter, r *http.Request) {
	appID := chi.URLParam(r, "id")

	if err := h.oauthService.DeleteApplication(appID); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": sanitizeError(err)})
		return
	}
	if currentUser := middleware.UserFromContext(r.Context()); currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_delete_app", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"app_id": appID,
		})
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "应用已删除"})
}

// GetAuditLogs handles GET /api/admin/logs.
func (h *AdminHandler) GetAuditLogs(w http.ResponseWriter, r *http.Request) {
	userID := r.URL.Query().Get("user_id")
	action := r.URL.Query().Get("action")
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	if page < 1 {
		page = 1
	}
	pageSize, _ := strconv.Atoi(r.URL.Query().Get("page_size"))
	if pageSize < 1 {
		pageSize = 20
	} else if pageSize > 100 {
		pageSize = 100
	}

	logs, total, err := h.oauthService.GetAuditLogs(userID, action, page, pageSize)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取系统日志失败"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"logs":      logs,
		"total":     total,
		"page":      page,
		"page_size": pageSize,
	})
}

// GetStats handles GET /api/admin/stats.
func (h *AdminHandler) GetStats(w http.ResponseWriter, r *http.Request) {
	now := time.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())

	var totalUsers int64
	if err := h.db.Model(&database.User{}).Count(&totalUsers).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "统计用户总数失败"})
		return
	}

	var todayUsers int64
	if err := h.db.Model(&database.User{}).Where("created_at >= ?", today).Count(&todayUsers).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "统计今日新增用户失败"})
		return
	}

	var activeSessions int64
	if err := h.db.Model(&database.Session{}).Where("expires_at > ?", now).Count(&activeSessions).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "统计活跃会话失败"})
		return
	}

	var totalApps int64
	if err := h.db.Model(&database.Application{}).Count(&totalApps).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "统计应用总数失败"})
		return
	}

	var recentLogs []database.AuditLog
	if err := h.db.Order("created_at DESC").Limit(8).Find(&recentLogs).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取近期日志失败"})
		return
	}

	// Enrich logs with user info (batch query to avoid N+1)
	type enrichedLog struct {
		database.AuditLog
		User *struct {
			Username    string `json:"username"`
			DisplayName string `json:"display_name"`
			AvatarURL   string `json:"avatar_url"`
		} `json:"user,omitempty"`
	}

	userIDSet := make(map[string]struct{}, len(recentLogs))
	userIDs := make([]string, 0, len(recentLogs))
	for _, l := range recentLogs {
		if l.UserID != "" {
			if _, ok := userIDSet[l.UserID]; !ok {
				userIDSet[l.UserID] = struct{}{}
				userIDs = append(userIDs, l.UserID)
			}
		}
	}
	usersByID := make(map[string]database.User, len(userIDs))
	if len(userIDs) > 0 {
		var users []database.User
		if err := h.db.Select("id, username, display_name, avatar_url").Where("id IN ?", userIDs).Find(&users).Error; err == nil {
			for _, u := range users {
				usersByID[u.ID] = u
			}
		}
	}

	enriched := make([]enrichedLog, len(recentLogs))
	for i, l := range recentLogs {
		enriched[i] = enrichedLog{AuditLog: l}
		if user, ok := usersByID[l.UserID]; ok {
			enriched[i].User = &struct {
				Username    string `json:"username"`
				DisplayName string `json:"display_name"`
				AvatarURL   string `json:"avatar_url"`
			}{
				Username:    user.Username,
				DisplayName: user.DisplayName,
				AvatarURL:   user.AvatarURL,
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"total_users":     totalUsers,
		"today_users":     todayUsers,
		"active_sessions": activeSessions,
		"total_apps":      totalApps,
		"recent_logs":     enriched,
	})
}

// UploadXDB handles POST /api/admin/ip2region/upload.
func (h *AdminHandler) UploadXDB(w http.ResponseWriter, r *http.Request) {
	// 大文件上传：为本请求单独放宽读写超时（全局 Server 超时为 120s）
	rc := http.NewResponseController(w)
	uploadDeadline := time.Now().Add(15 * time.Minute)
	_ = rc.SetReadDeadline(uploadDeadline)
	_ = rc.SetWriteDeadline(uploadDeadline)

	// Parse multipart form
	// 官方 ip2region base_full_v4.xdb 已达 ~280MB，外层已限 512MB，此处仅使用 32MB 内存缓冲防止 OOM
	err := r.ParseMultipartForm(32 << 20)
	if err != nil {
		if isMaxBytesError(err) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "文件大小超出 512MB 限制"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "解析表单数据失败，请检查上传文件"})
		return
	}

	file, header, err := r.FormFile("file")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "文件字段不能为空"})
		return
	}
	defer file.Close()

	dbType := r.FormValue("type") // "v4" or "v6"
	if dbType != "v4" && dbType != "v6" {
		// try to guess from filename
		filename := strings.ToLower(header.Filename)
		if strings.Contains(filename, "v4") {
			dbType = "v4"
		} else if strings.Contains(filename, "v6") {
			dbType = "v6"
		} else {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "无效的数据库类型，必须是 'v4' 或 'v6'"})
			return
		}
	}

	// Make sure target directory exists
	dir := filepath.Join(h.cfg.DataDir(), "ip2region")
	if err := os.MkdirAll(dir, 0755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建目标目录失败"})
		return
	}

	targetPath := filepath.Join(dir, "base_full_"+dbType+".xdb")
	tmpFile, err := os.CreateTemp(dir, "base_full_"+dbType+".*.tmp")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建临时文件失败"})
		return
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := io.Copy(tmpFile, file); err != nil {
		_ = tmpFile.Close()
		if isMaxBytesError(err) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "文件大小超出 512MB 限制"})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "写入文件内容失败"})
		return
	}
	if err := tmpFile.Close(); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "保存临时文件失败"})
		return
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "替换 IP 数据库文件失败"})
		return
	}
	cleanupTmp = false
	if h.ipService != nil {
		h.ipService.Reload()
	}

	// Log audit
	currentUser := middleware.UserFromContext(r.Context())
	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "upload_ip2region_db", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"db_type": dbType,
		})
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "成功上传 base_full_" + dbType + ".xdb"})
}

type IPDBStatusResponse struct {
	V4 IPDBInfo `json:"v4"`
	V6 IPDBInfo `json:"v6"`
}

type IPDBInfo struct {
	Exists    bool   `json:"exists"`
	Size      string `json:"size"`
	UpdatedAt string `json:"updated_at"`
}

func formatFileSize(bytes int64) string {
	const unit = 1024
	if bytes < unit {
		return fmt.Sprintf("%d B", bytes)
	}
	div, exp := int64(unit), 0
	for n := bytes / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(bytes)/float64(div), "KMGTPE"[exp])
}

// GetIPDBStatus handles GET /api/admin/ip2region/status.
func (h *AdminHandler) GetIPDBStatus(w http.ResponseWriter, r *http.Request) {
	dir := filepath.Join(h.cfg.DataDir(), "ip2region")
	v4Path := filepath.Join(dir, "base_full_v4.xdb")
	v6Path := filepath.Join(dir, "base_full_v6.xdb")

	getDBInfo := func(path string) IPDBInfo {
		info, err := os.Stat(path)
		if err != nil {
			return IPDBInfo{
				Exists:    false,
				Size:      "-",
				UpdatedAt: "-",
			}
		}
		return IPDBInfo{
			Exists:    true,
			Size:      formatFileSize(info.Size()),
			UpdatedAt: info.ModTime().Format("2006-01-02 15:04:05"),
		}
	}

	writeJSON(w, http.StatusOK, IPDBStatusResponse{
		V4: getDBInfo(v4Path),
		V6: getDBInfo(v6Path),
	})
}

// GetSocialConfigs handles GET /api/admin/social-configs.
func (h *AdminHandler) GetSocialConfigs(w http.ResponseWriter, r *http.Request) {
	var configs []database.SocialConfig
	if err := h.db.Order("provider asc").Find(&configs).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取第三方配置失败"})
		return
	}

	type socialConfigResponse struct {
		Provider       string    `json:"provider"`
		ClientID       string    `json:"client_id"`
		HasSecret      bool      `json:"has_secret"`
		RedirectURL    string    `json:"redirect_url"`
		TeamID         string    `json:"team_id,omitempty"`
		KeyID          string    `json:"key_id,omitempty"`
		HasPrivateKey  bool      `json:"has_private_key"`
		PrivateKeyPath string    `json:"private_key_path,omitempty"`
		IsActive       bool      `json:"is_active"`
		UpdatedAt      time.Time `json:"updated_at"`
	}

	var responses []socialConfigResponse
	for _, c := range configs {
		responses = append(responses, socialConfigResponse{
			Provider:       c.Provider,
			ClientID:       c.ClientID,
			HasSecret:      c.ClientSecret != "",
			RedirectURL:    c.RedirectURL,
			TeamID:         c.TeamID,
			KeyID:          c.KeyID,
			HasPrivateKey:  c.PrivateKeyPEM != "" || c.PrivateKeyPath != "",
			PrivateKeyPath: c.PrivateKeyPath,
			IsActive:       c.IsActive,
			UpdatedAt:      c.UpdatedAt,
		})
	}
	writeJSON(w, http.StatusOK, responses)
}

// UpdateSocialConfig handles PUT /api/admin/social-configs/{provider}.
func (h *AdminHandler) UpdateSocialConfig(w http.ResponseWriter, r *http.Request) {
	providerName := chi.URLParam(r, "provider")

	var req database.SocialConfig
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	// Fetch existing to preserve fields or make sure it's valid
	var config database.SocialConfig
	if err := h.db.First(&config, "provider = ?", providerName).Error; err != nil {
		// If not found, set the provider name
		config.Provider = providerName
	}

	config.ClientID = req.ClientID
	// 掩码占位符（MaskSecret 生成）表示前端回显未修改，跳过写入；提交 clear 显式清除；真实值（允许包含单个 '*'）以 AES-256-GCM 加密落库
	if strings.EqualFold(strings.TrimSpace(req.ClientSecret), "clear") {
		config.ClientSecret = ""
	} else if req.ClientSecret != "" && !IsMaskedSecretPlaceholder(req.ClientSecret) {
		config.ClientSecret = service.EncryptSecretWithKey(h.cfg.EncryptionKey, req.ClientSecret)
	}
	config.RedirectURL = req.RedirectURL
	config.IsActive = req.IsActive
	config.TeamID = req.TeamID
	config.KeyID = req.KeyID
	config.PrivateKeyPath = req.PrivateKeyPath
	// Apple 私钥 PEM 同样是高敏感凭据，掩码跳过、真实值加密存储
	if strings.EqualFold(strings.TrimSpace(req.PrivateKeyPEM), "clear") {
		config.PrivateKeyPEM = ""
	} else if req.PrivateKeyPEM != "" && !IsMaskedSecretPlaceholder(req.PrivateKeyPEM) {
		config.PrivateKeyPEM = service.EncryptSecretWithKey(h.cfg.EncryptionKey, req.PrivateKeyPEM)
	}
	config.UpdatedAt = time.Now()

	if err := h.db.Save(&config).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "保存第三方配置失败"})
		return
	}

	// Log audit
	currentUser := middleware.UserFromContext(r.Context())
	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "update_social_config", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"provider":  providerName,
			"is_active": config.IsActive,
		})
	}

	// 响应中不回传任何密钥明文/密文，统一掩码
	resp := config
	if resp.ClientSecret != "" {
		resp.ClientSecret = MaskSecret(service.DecryptSecretWithKey(h.cfg.EncryptionKey, resp.ClientSecret))
	}
	if resp.PrivateKeyPEM != "" {
		resp.PrivateKeyPEM = "****"
	}
	writeJSON(w, http.StatusOK, resp)
}

// GetSystemSettings handles GET /api/admin/system-settings.
func (h *AdminHandler) GetSystemSettings(w http.ResponseWriter, r *http.Request) {
	var settings []database.SystemSetting
	if err := h.db.Find(&settings).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "加载系统设置失败"})
		return
	}

	res := make(map[string]string)
	for _, s := range settings {
		if strings.HasPrefix(s.Key, "well_known_") || strings.HasPrefix(s.Key, "wechat_verify_") {
			continue
		}
		res[s.Key] = s.Value
	}

	h.maskSensitiveSettings(res)

	// Fallback to config if session_expiry not configured in database
	if _, ok := res["session_expiry"]; !ok {
		res["session_expiry"] = h.cfg.SessionExpiry.String()
	}
	if _, ok := res["max_user_sessions"]; !ok {
		res["max_user_sessions"] = "10"
	}
	if _, ok := res["frontend_url"]; !ok {
		res["frontend_url"] = h.cfg.FrontendURL
	}
	if _, ok := res["additional_cors_origins"]; !ok {
		res["additional_cors_origins"] = strings.Join(h.cfg.AdditionalCORSOrigins, ",")
	}
	if _, ok := res["jwt_expiry"]; !ok {
		res["jwt_expiry"] = h.cfg.JWTExpiry.String()
	}
	if _, ok := res["rate_limit_auth"]; !ok {
		res["rate_limit_auth"] = strconv.Itoa(h.cfg.RateLimitAuth)
	}
	if _, ok := res["rate_limit_code"]; !ok {
		res["rate_limit_code"] = strconv.Itoa(h.cfg.RateLimitCode)
	}
	if _, ok := res["rate_limit_general"]; !ok {
		res["rate_limit_general"] = strconv.Itoa(h.cfg.RateLimitGeneral)
	}
	if _, ok := res["auto_consent"]; !ok {
		res["auto_consent"] = "false"
	}
	if _, ok := res[service.SettingPKCEMethodPolicy]; !ok {
		res[service.SettingPKCEMethodPolicy] = service.PKCEPolicyS256Only
	}
	if _, ok := res[service.SettingAdaptiveRiskMode]; !ok {
		res[service.SettingAdaptiveRiskMode] = service.AdaptiveRiskModeStrict
	}
	if _, ok := res[service.SettingAuthTimingFloorMs]; !ok {
		res[service.SettingAuthTimingFloorMs] = "400"
	}
	if _, ok := res[service.SettingPayGateEnabled]; !ok {
		if h.cfg.PayGate.Enabled {
			res[service.SettingPayGateEnabled] = "true"
		} else {
			res[service.SettingPayGateEnabled] = "false"
		}
	}
	if _, ok := res[service.SettingPayGateBaseURL]; !ok {
		res[service.SettingPayGateBaseURL] = h.cfg.PayGate.BaseURL
	}
	if _, ok := res[service.SettingPayGateSecret]; !ok && h.cfg.PayGate.QuerySecret != "" {
		res[service.SettingPayGateSecret] = MaskSecret(h.cfg.PayGate.QuerySecret)
	}
	if v, ok := res[service.SettingSMSProvider]; ok {
		if norm := service.NormalizeSMSProvider(v); norm != "" {
			res[service.SettingSMSProvider] = norm
		}
	} else {
		if norm := service.NormalizeSMSProvider(h.cfg.SMS.Provider); norm != "" {
			res[service.SettingSMSProvider] = norm
		} else {
			res[service.SettingSMSProvider] = service.SMSProviderNone
		}
	}
	if v, ok := res[service.SettingSMSExpireMinutes]; !ok || strings.TrimSpace(v) == "" {
		exp := h.cfg.SMS.ExpireMinutes
		if exp < 1 || exp > 60 {
			exp = 5
		}
		res[service.SettingSMSExpireMinutes] = strconv.Itoa(exp)
	}
	if _, ok := res[service.SettingSMSAccessSecret]; !ok && h.cfg.SMS.AccessSecret != "" {
		res[service.SettingSMSAccessSecret] = MaskSecret(h.cfg.SMS.AccessSecret)
	}
	if v, ok := res[service.SettingTurnstileMode]; ok {
		if norm := service.NormalizeTurnstileMode(v); norm != "" {
			res[service.SettingTurnstileMode] = norm
		} else {
			res[service.SettingTurnstileMode] = service.TurnstileModeOff
		}
	} else {
		if norm := service.NormalizeTurnstileMode(h.cfg.Turnstile.Mode); norm != "" {
			res[service.SettingTurnstileMode] = norm
		} else {
			res[service.SettingTurnstileMode] = service.TurnstileModeOff
		}
	}
	if v, ok := res[service.SettingTurnstileAppearance]; ok {
		if norm := service.NormalizeTurnstileAppearance(v); norm != "" {
			res[service.SettingTurnstileAppearance] = norm
		} else {
			res[service.SettingTurnstileAppearance] = service.TurnstileAppearanceInteractionOnly
		}
	} else {
		if norm := service.NormalizeTurnstileAppearance(h.cfg.Turnstile.Appearance); norm != "" {
			res[service.SettingTurnstileAppearance] = norm
		} else {
			res[service.SettingTurnstileAppearance] = service.TurnstileAppearanceInteractionOnly
		}
	}
	if _, ok := res[service.SettingTurnstileSiteKey]; !ok {
		res[service.SettingTurnstileSiteKey] = h.cfg.Turnstile.SiteKey
	}
	if _, ok := res[service.SettingTurnstileHostnames]; !ok {
		res[service.SettingTurnstileHostnames] = h.cfg.Turnstile.Hostnames
	}
	if _, ok := res["smtp_password"]; !ok && h.cfg.SMTP.Password != "" {
		res["smtp_password"] = MaskSecret(h.cfg.SMTP.Password)
	}
	if _, ok := res[service.SettingTurnstileSecretKey]; !ok && h.cfg.Turnstile.SecretKey != "" {
		res[service.SettingTurnstileSecretKey] = MaskSecret(h.cfg.Turnstile.SecretKey)
	}

	// 附带 .env 兜底值供前端「外观与品牌」设置页作为 placeholder 提示（只读辅助键，提交时忽略）
	envBranding := service.ResolveEnvBranding(h.cfg)
	res["_default_"+service.SettingSiteTitle] = envBranding.SiteTitle
	res["_default_"+service.SettingSiteDescription] = envBranding.SiteDescription
	res["_default_"+service.SettingBrandName] = envBranding.BrandName
	res["_default_"+service.SettingSiteSubtitle] = envBranding.SiteSubtitle
	res["_default_"+service.SettingCopyrightText] = envBranding.CopyrightText
	res["_default_"+service.SettingLogoURL] = envBranding.LogoURL
	res["_default_"+service.SettingFaviconURL] = envBranding.FaviconURL

	writeJSON(w, http.StatusOK, res)
}

// UpdateSystemSettings handles PUT /api/admin/system-settings.
func (h *AdminHandler) UpdateSystemSettings(w http.ResponseWriter, r *http.Request) {
	var req map[string]string
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	operator := middleware.UserFromContext(r.Context())
	superAdminOnlyKeys := map[string]bool{
		"frontend_url":               true,
		"additional_cors_origins":    true,
		"allow_dynamic_registration": true,
		service.SettingLLMBaseURL:    true,
		"smtp_host":                  true,
		"smtp_port":                  true,
		service.SettingPayGateBaseURL: true,
	}
	// 安全边界键仅超级管理员允许修改，且切换上游地址时禁止复用旧的已掩码密钥
	for key, val := range req {
		if !superAdminOnlyKeys[key] {
			continue
		}
		currentVal := database.GetSetting(h.db, key, "")
		if strings.TrimSpace(val) != strings.TrimSpace(currentVal) && !isSuperAdminUser(operator) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "仅超级管理员可修改关键安全配置：" + key})
			return
		}
	}
	if newHost, ok := req["smtp_host"]; ok {
		oldHost := strings.TrimSpace(database.GetSetting(h.db, "smtp_host", ""))
		if strings.TrimSpace(newHost) != "" && !strings.EqualFold(strings.TrimSpace(newHost), oldHost) {
			pw := strings.TrimSpace(req["smtp_password"])
			if pw == "" || IsMaskedSecretPlaceholder(pw) {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "变更 SMTP 服务器地址时必须重新输入密码，禁止复用旧凭据"})
				return
			}
		}
	}
	if newLLMBase, ok := req[service.SettingLLMBaseURL]; ok {
		oldLLMBase := strings.TrimSpace(database.GetSetting(h.db, service.SettingLLMBaseURL, ""))
		if strings.TrimSpace(newLLMBase) != "" && !strings.EqualFold(strings.TrimRight(strings.TrimSpace(newLLMBase), "/"), strings.TrimRight(oldLLMBase, "/")) {
			ak := strings.TrimSpace(req[service.SettingLLMAPIKey])
			if ak == "" || IsMaskedSecretPlaceholder(ak) {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "变更 LLM 接口地址时必须重新输入 API Key，禁止复用旧凭据"})
				return
			}
		}
	}

	// Begin transaction to save all settings
	err := h.db.Transaction(func(tx *gorm.DB) error {
		for key, val := range req {
			if strings.HasPrefix(key, "well_known_") || strings.HasPrefix(key, "wechat_verify_") || strings.HasPrefix(key, "_default_") {
				continue
			}

			// 外观与品牌配置：校验安全边界；留空时删除 DB 覆盖行以恢复 .env 默认兜底
			if service.IsBrandingKey(key) {
				if key == service.SettingLogoURL || key == service.SettingFaviconURL {
					cleaned, err := service.SanitizeBrandingAssetURL(val)
					if err != nil {
						return err
					}
					val = cleaned
				} else {
					cleaned, err := service.ValidateBrandingText(key, val)
					if err != nil {
						return err
					}
					val = cleaned
				}
				if val == "" {
					if err := tx.Where("key = ?", key).Delete(&database.SystemSetting{}).Error; err != nil {
						return err
					}
					continue
				}
			}

			// Validate session_expiry if present
			if key == "session_expiry" {
				if val == "" {
					return fmt.Errorf("会话有效时长不能为空")
				}
				dur, err := time.ParseDuration(val)
				if err != nil {
					return fmt.Errorf("无效的会话有效时长格式: %v", err)
				}
				if dur < 1*time.Minute {
					return fmt.Errorf("会话有效时长不能少于 1 分钟")
				}
			}

			// Validate max_user_sessions if present
			if key == "max_user_sessions" && val != "" {
				limit, err := strconv.Atoi(val)
				if err != nil || limit <= 0 {
					return fmt.Errorf("最大活动会话数必须是大于 0 的有效整数")
				}
			}

			// Validate jwt_expiry if present
			if key == "jwt_expiry" && val != "" {
				dur, err := time.ParseDuration(val)
				if err != nil {
					return fmt.Errorf("无效的 JWT 有效时长格式: %v", err)
				}
				if dur <= 0 {
					return fmt.Errorf("JWT 有效时长必须大于 0")
				}
			}

			// Validate rate limits if present (must be integer and > 0)
			if (key == "rate_limit_auth" || key == "rate_limit_code" || key == "rate_limit_general") && val != "" {
				limit, err := strconv.Atoi(val)
				if err != nil || limit <= 0 {
					return fmt.Errorf("限流值必须是大于 0 的有效整数")
				}
			}

			// Validate smtp_port if present (must be integer)
			if key == "smtp_port" && val != "" {
				if _, err := strconv.Atoi(val); err != nil {
					return fmt.Errorf("SMTP 端口必须是有效的整数")
				}
			}

			// 校验 SMTP EHLO 主机名，禁止填入 localhost 或本地回环地址
			if key == "smtp_helo_host" && val != "" {
				helo := strings.ToLower(strings.TrimSpace(val))
				if helo == "localhost" || helo == "localhost.localdomain" || helo == "127.0.0.1" || helo == "::1" {
					return fmt.Errorf("SMTP EHLO 主机名不能为 localhost 或本地回环地址")
				}
				val = strings.TrimSpace(val)
			}

			// 校验邮件 Logo URL 必须为合法 http/https 地址
			if key == "smtp_logo_url" && strings.TrimSpace(val) != "" {
				trimmed := strings.TrimSpace(val)
				u, perr := url.Parse(trimmed)
				if perr != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
					return fmt.Errorf("邮件 Logo 地址必须是合法的 http/https URL")
				}
				val = trimmed
			}

			// SMTP 密码 / 授权码：留空或含掩码字符 * 时保持原值不覆盖，输入 clear 清除，非空加密落库。
			if key == "smtp_password" {
				trimmed := strings.TrimSpace(val)
				if trimmed == "" || IsMaskedSecretPlaceholder(trimmed) {
					continue
				}
				if trimmed == "clear" {
					val = ""
				} else {
					val = service.EncryptSecretWithKey(h.cfg.EncryptionKey, trimmed)
				}
			}

			if key == service.SettingPKCEMethodPolicy {
				if val != service.PKCEPolicyS256Only && val != service.PKCEPolicyAllowPlain {
					return fmt.Errorf("无效的 PKCE 校验策略，仅支持 s256_only 或 allow_plain")
				}
			}

			if key == service.SettingAdaptiveRiskMode {
				if val != service.AdaptiveRiskModeStrict && val != service.AdaptiveRiskModeBalanced && val != service.AdaptiveRiskModeOff {
					return fmt.Errorf("无效的自适应风控策略，仅支持 strict、balanced 或 off")
				}
			}

			if key == service.SettingAuthTimingFloorMs && val != "" {
				ms, err := strconv.Atoi(val)
				if err != nil || ms < 0 || ms > 2000 {
					return fmt.Errorf("认证最小核验耗时窗口必须是 0 至 2000 之间的整数（毫秒）")
				}
			}

			if key == service.SettingPayGateEnabled {
				if val != "true" && val != "false" {
					return fmt.Errorf("无效的支付订单中心开关值，仅支持 true 或 false")
				}
			}

			if key == service.SettingPayGateBaseURL && val != "" {
				trimmed := strings.TrimRight(strings.TrimSpace(val), "/")
				u, perr := url.Parse(trimmed)
				if perr != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
					return fmt.Errorf("支付网关地址必须是合法的 http/https URL")
				}
				val = trimmed
			}

			if key == service.SettingSMSProvider {
				norm := service.NormalizeSMSProvider(val)
				if norm == "" {
					return fmt.Errorf("无效的短信服务商，仅支持 none、aliyun_sms 或 aliyun_pnvs")
				}
				val = norm
			}

			if key == service.SettingSMSExpireMinutes && strings.TrimSpace(val) != "" {
				mins, err := strconv.Atoi(strings.TrimSpace(val))
				if err != nil || mins < 1 || mins > 60 {
					return fmt.Errorf("短信验证码有效时长必须是 1 至 60 之间的整数（分钟）")
				}
				val = strconv.Itoa(mins)
			}

			if key == service.SettingSMSTemplateParam {
				if err := service.ValidateSMSTemplateParamSetting(val); err != nil {
					return err
				}
				val = strings.TrimSpace(val)
			}

			// 阿里云短信 AccessKey Secret：留空或含掩码字符 * 时保持原值不覆盖，输入 clear 清除。
			if key == service.SettingSMSAccessSecret {
				trimmed := strings.TrimSpace(val)
				if trimmed == "" || IsMaskedSecretPlaceholder(trimmed) {
					continue
				}
				if trimmed == "clear" {
					val = ""
				} else {
					val = service.EncryptSecretWithKey(h.cfg.EncryptionKey, trimmed)
				}
			}

			if key == service.SettingTurnstileMode {
				norm := service.NormalizeTurnstileMode(val)
				if norm == "" {
					return fmt.Errorf("无效的人机验证模式，仅支持 off、smart 或 always")
				}
				val = norm
			}

			if key == service.SettingTurnstileAppearance {
				norm := service.NormalizeTurnstileAppearance(val)
				if norm == "" {
					return fmt.Errorf("无效的人机验证外观模式，仅支持 interaction-only 或 always")
				}
				val = norm
			}

			if key == service.SettingTurnstileSecretKey {
				trimmed := strings.TrimSpace(val)
				if trimmed == "" || IsMaskedSecretPlaceholder(trimmed) {
					continue
				}
				if trimmed == "clear" {
					val = ""
				} else {
					val = service.EncryptSecretWithKey(h.cfg.EncryptionKey, trimmed)
				}
			}

			// 全局微信小程序 AppSecret / LLM API Key / PayGate 服务间密钥：AES-256-GCM 加密存储；
			// 留空或含掩码字符 * 时视为「不修改」，避免覆盖真实密钥；输入 clear 明确清空。
			if key == service.SettingMiniAppSecret || key == service.SettingLLMAPIKey || key == service.SettingPayGateSecret {
				trimmed := strings.TrimSpace(val)
				if trimmed == "" || IsMaskedSecretPlaceholder(trimmed) {
					continue
				}
				if trimmed == "clear" {
					val = ""
				} else {
					val = service.EncryptSecretWithKey(h.cfg.EncryptionKey, trimmed)
				}
			}

			// Save or update key
			var setting database.SystemSetting
			err := tx.First(&setting, "key = ?", key).Error
			if err != nil {
				// Create new
				setting = database.SystemSetting{
					Key:       key,
					Value:     val,
					UpdatedAt: time.Now(),
				}
			} else {
				// Update existing
				setting.Value = val
				setting.UpdatedAt = time.Now()
			}
			if err := tx.Save(&setting).Error; err != nil {
				return err
			}
		}
		return nil
	})

	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	// 事务提交后再次强制失效运行时缓存，消除并发回填旧值竞态
	database.InvalidateRuntimeCaches(h.db)
	if h.brandingCache != nil {
		h.brandingCache.Invalidate()
	}

	// Log audit
	currentUser := middleware.UserFromContext(r.Context())
	if currentUser != nil {
		meta := make(map[string]interface{})
		for k, v := range req {
			if k == "smtp_password" || k == "sms_access_secret" || k == service.SettingMiniAppSecret || k == service.SettingLLMAPIKey || k == service.SettingPayGateSecret || k == service.SettingTurnstileSecretKey {
				meta[k] = "****"
			} else {
				meta[k] = v
			}
		}
		h.userService.LogAudit(currentUser.ID, "update_system_settings", ExtractIP(r), r.UserAgent(), meta)
	}

	// Fetch and return the full map of current settings
	var settings []database.SystemSetting
	res := make(map[string]string)
	if err := h.db.Find(&settings).Error; err == nil {
		for _, s := range settings {
			if strings.HasPrefix(s.Key, "well_known_") || strings.HasPrefix(s.Key, "wechat_verify_") {
				continue
			}
			res[s.Key] = s.Value
		}
	} else {
		res = req
	}
	h.maskSensitiveSettings(res)

	writeJSON(w, http.StatusOK, res)
}

// GetUserIdentities handles GET /api/admin/users/{id}/identities.
func (h *AdminHandler) GetUserIdentities(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")

	var identities []database.UserIdentity
	if err := h.db.Where("user_id = ?", userID).Find(&identities).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "加载用户绑定关系失败"})
		return
	}

	writeJSON(w, http.StatusOK, identities)
}

// DeleteUserIdentity handles DELETE /api/admin/users/{id}/identities/{identityId}.
func (h *AdminHandler) DeleteUserIdentity(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")
	identityID := chi.URLParam(r, "identityId")

	var user database.User
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	currentUser := middleware.UserFromContext(r.Context())
	if !canOperateOnUser(currentUser, &user) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权操作超级管理员账号"})
		return
	}

	var identity database.UserIdentity
	if err := h.db.Where("id = ? AND user_id = ?", identityID, userID).First(&identity).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "未找到该绑定关系"})
		return
	}

	if err := h.db.Delete(&identity).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "解除绑定失败"})
		return
	}

	// Log audit
	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_unbind_social", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"target_user_id":  userID,
			"target_username": user.Username,
			"provider":        identity.Provider,
		})
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "绑定关系解除成功"})
}

// UnbindUserEmail handles DELETE /api/admin/users/{id}/email.
func (h *AdminHandler) UnbindUserEmail(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")

	var user database.User
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	currentUser := middleware.UserFromContext(r.Context())
	if !canOperateOnUser(currentUser, &user) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权操作超级管理员账号"})
		return
	}

	// 保护超级管理员核心邮箱
	if isSuperAdminUser(&user) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能解绑超级管理员的邮箱"})
		return
	}

	oldEmail := user.Email
	if oldEmail == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "邮箱已处于解绑状态"})
		return
	}

	// Clear email fields
	err := h.db.Model(&user).Updates(map[string]interface{}{
		"email":          "",
		"email_verified": false,
		"email_bound_at": nil,
	}).Error
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "解绑邮箱失败"})
		return
	}

	// Log audit
	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_unbind_email", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"target_user_id":  userID,
			"target_username": user.Username,
			"email":           oldEmail,
		})
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "邮箱解绑成功"})
}

// UnbindUserPhone handles DELETE /api/admin/users/{id}/phone.
func (h *AdminHandler) UnbindUserPhone(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")

	var user database.User
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	currentUser := middleware.UserFromContext(r.Context())
	if !canOperateOnUser(currentUser, &user) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权操作超级管理员账号"})
		return
	}

	// 保护超级管理员核心手机号
	if isSuperAdminUser(&user) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能解绑超级管理员的手机号"})
		return
	}

	oldPhone := user.Phone
	if oldPhone == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "手机号已处于解绑状态"})
		return
	}

	// Clear phone fields
	err := h.db.Model(&user).Updates(map[string]interface{}{
		"phone":          "",
		"phone_verified": false,
		"phone_bound_at": nil,
	}).Error
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "解绑手机号失败"})
		return
	}

	// Log audit
	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_unbind_phone", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"target_user_id":  userID,
			"target_username": user.Username,
			"phone":           oldPhone,
		})
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "手机号解绑成功"})
}

// ResetUser2FA handles POST /api/admin/users/{id}/2fa/disable.
func (h *AdminHandler) ResetUser2FA(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")

	var user database.User
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	currentUser := middleware.UserFromContext(r.Context())
	if !canOperateOnUser(currentUser, &user) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权操作超级管理员账号"})
		return
	}

	// Disable 2FA
	err := h.db.Model(&user).Update("two_factor_enabled", false).Error
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "重置两步验证失败"})
		return
	}

	// Log audit
	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_reset_2fa", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"target_user_id":  userID,
			"target_username": user.Username,
		})
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "两步验证已成功重置为禁用状态"})
}

// AdminUnbindTOTP handles DELETE /api/admin/users/{id}/totp.
func (h *AdminHandler) AdminUnbindTOTP(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")

	var user database.User
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	currentUser := middleware.UserFromContext(r.Context())
	if !canOperateOnUser(currentUser, &user) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权操作超级管理员账号"})
		return
	}

	_, err := h.userService.UnbindTOTP(userID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "解绑验证器失败"})
		return
	}

	// Log audit
	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_unbind_totp", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"target_user_id":  userID,
			"target_username": user.Username,
		})
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "已成功解绑身份验证器"})
}

// GenerateUserPasswordResetCode 处理 POST /api/admin/users/{id}/password-reset-code，
// 为指定用户生成一次性找回密码重置码并记录管理员操作审计（不记录重置码明文）。
func (h *AdminHandler) GenerateUserPasswordResetCode(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")

	var req struct {
		ExpiresInMinutes int `json:"expires_in_minutes"`
	}
	if r.Body != nil {
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
			return
		}
	}

	expiresInMinutes := 30
	if req.ExpiresInMinutes != 0 {
		if req.ExpiresInMinutes < 5 || req.ExpiresInMinutes > 1440 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "有效期需在 5 分钟至 24 小时之间"})
			return
		}
		expiresInMinutes = req.ExpiresInMinutes
	}

	var user database.User
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	currentUser := middleware.UserFromContext(r.Context())
	if !canOperateOnUser(currentUser, &user) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权为超级管理员生成密码重置码"})
		return
	}

	code, expiresAt, err := h.authService.GenerateAdminPasswordResetCode(user.ID, time.Duration(expiresInMinutes)*time.Minute)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_generate_password_reset_code", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"target_user_id":     user.ID,
			"target_username":    user.Username,
			"expires_in_minutes": expiresInMinutes,
			"expires_at":         expiresAt.Format(time.RFC3339),
		})
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"code":               code,
		"expires_at":         expiresAt.Format(time.RFC3339),
		"expires_in_minutes": expiresInMinutes,
		"reset_path":         "/reset-password?code=" + code,
		"user": map[string]interface{}{
			"id":           user.ID,
			"username":     user.Username,
			"display_name": user.DisplayName,
		},
	})
}

// GetUserSessions handles GET /api/admin/users/{id}/sessions
func (h *AdminHandler) GetUserSessions(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")
	var sessions []database.Session
	err := h.db.Where("user_id = ?", userID).Order("created_at DESC").Find(&sessions).Error
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取会话列表失败"})
		return
	}

	// 批量读取应用信息，为应用独立会话补充名称、Logo 与并发上限
	appsByClientID := map[string]database.Application{}
	var allApps []database.Application
	if err := h.db.Select("id, name, client_id, logo_url, max_app_sessions_per_user").Find(&allApps).Error; err == nil {
		for _, a := range allApps {
			appsByClientID[a.ClientID] = a
		}
	}
	portalLimit := database.GetSettingInt(h.db, "max_user_sessions", 10)

	type ipHistoryResponse struct {
		IPAddress string    `json:"ip_address"`
		Location  string    `json:"location"`
		CreatedAt time.Time `json:"created_at"`
	}

	type sessionResponse struct {
		database.Session
		ClientName         string              `json:"client_name"`
		ClientLogoURL      string              `json:"client_logo_url"`
		AppMaxSessions     int                 `json:"app_max_sessions"`
		PortalLimit        int                 `json:"portal_limit"`
		Location           string              `json:"location"`
		LastActiveLocation string              `json:"last_active_location"`
		IPHistory          []ipHistoryResponse `json:"ip_history"`
	}

	sessionIDs := make([]string, 0, len(sessions))
	for _, s := range sessions {
		sessionIDs = append(sessionIDs, s.ID)
	}
	historyBySession := make(map[string][]database.SessionIPHistory, len(sessionIDs))
	if len(sessionIDs) > 0 {
		var allHistory []database.SessionIPHistory
		if err := h.db.Where("session_id IN ?", sessionIDs).Order("created_at DESC").Find(&allHistory).Error; err == nil {
			for _, hItem := range allHistory {
				historyBySession[hItem.SessionID] = append(historyBySession[hItem.SessionID], hItem)
			}
		}
	}

	res := make([]sessionResponse, len(sessions))
	for i, s := range sessions {
		history := historyBySession[s.ID]

		historyRes := make([]ipHistoryResponse, len(history))
		for j, hItem := range history {
			historyRes[j] = ipHistoryResponse{
				IPAddress: hItem.IPAddress, // Admin gets unmasked IP
				Location:  formatFullLocation(hItem.Location),
				CreatedAt: hItem.CreatedAt,
			}
		}

		if s.SessionType == "" {
			s.SessionType = service.SessionTypePortal
		}
		clientName := ""
		clientLogo := ""
		appMax := 0
		if s.ClientID != "" {
			if a, ok := appsByClientID[s.ClientID]; ok {
				clientName = a.Name
				clientLogo = a.LogoURL
				appMax = a.MaxAppSessionsPerUser
			} else {
				clientName = s.ClientID
			}
		}

		res[i] = sessionResponse{
			Session:            s,
			ClientName:         clientName,
			ClientLogoURL:      clientLogo,
			AppMaxSessions:     appMax,
			PortalLimit:        portalLimit,
			Location:           formatFullLocation(h.ipService.Lookup(s.IPAddress)),
			LastActiveLocation: formatFullLocation(h.ipService.Lookup(s.LastActiveIP)),
			IPHistory:          historyRes,
		}
	}

	writeJSON(w, http.StatusOK, res)
}

func formatFullLocation(loc string) string {
	if loc == "本地内网" || loc == "未知" || loc == "" {
		return loc
	}
	loc = strings.ReplaceAll(loc, " 0 ", " ")
	loc = strings.TrimSuffix(loc, " 0")
	return loc
}

// RevokeUserSession handles DELETE /api/admin/users/{id}/sessions/{sessionId}
func (h *AdminHandler) RevokeUserSession(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")
	sessionID := chi.URLParam(r, "sessionId")

	var user database.User
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	currentUser := middleware.UserFromContext(r.Context())
	if !canOperateOnUser(currentUser, &user) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权强退超级管理员会话"})
		return
	}

	// 先校验会话确实属于目标用户，避免跨用户注入触发 Backchannel Logout
	var session database.Session
	if err := h.db.Where("id = ? AND user_id = ?", sessionID, userID).First(&session).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "会话不存在"})
		return
	}

	if h.tokenService != nil {
		h.tokenService.TriggerBackchannelLogout([]string{session.ID})
	}
	if err := h.db.Delete(&session).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "撤销会话失败"})
		return
	}

	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_revoke_session", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"target_user_id":  userID,
			"target_username": user.Username,
			"session_id":      session.ID,
		})
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "会话已成功撤销"})
}

// RevokeUserAppSessions handles DELETE /api/admin/users/{id}/sessions/apps/{clientId}（强制下线用户某应用全部独立会话）。
func (h *AdminHandler) RevokeUserAppSessions(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")
	clientID := strings.TrimSpace(chi.URLParam(r, "clientId"))
	if clientID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 client_id 参数"})
		return
	}

	var user database.User
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	currentUser := middleware.UserFromContext(r.Context())
	if !canOperateOnUser(currentUser, &user) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权强退超级管理员会话"})
		return
	}

	var appSessions []database.Session
	if err := h.db.Where("user_id = ? AND session_type = ? AND client_id = ?",
		userID, service.SessionTypeApp, clientID).Find(&appSessions).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "查询应用会话失败"})
		return
	}

	ids := make([]string, 0, len(appSessions))
	for _, s := range appSessions {
		ids = append(ids, s.ID)
	}
	if len(ids) > 0 {
		if h.tokenService != nil {
			h.tokenService.TriggerBackchannelLogout(ids)
		} else {
			_ = h.db.Model(&database.RefreshToken{}).Where("session_id IN ?", ids).Update("is_revoked", true).Error
		}
		if err := h.db.Where("id IN ?", ids).Delete(&database.Session{}).Error; err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "撤销应用会话失败"})
			return
		}
	}

	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_revoke_app_sessions", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"target_user_id":  userID,
			"target_username": user.Username,
			"client_id":       clientID,
			"session_type":    service.SessionTypeApp,
			"count":           len(ids),
		})
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message": "已强退该应用全部会话",
		"revoked": len(ids),
	})
}

// GetUserPasskeys handles GET /api/admin/users/{id}/passkeys.
func (h *AdminHandler) GetUserPasskeys(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")

	var passkeys []database.UserPasskey
	if err := h.db.Where("user_id = ?", userID).Find(&passkeys).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "加载用户通行密钥失败"})
		return
	}

	writeJSON(w, http.StatusOK, passkeys)
}

// DeleteUserPasskey handles DELETE /api/admin/users/{id}/passkeys/{passkeyId}.
func (h *AdminHandler) DeleteUserPasskey(w http.ResponseWriter, r *http.Request) {
	userID := chi.URLParam(r, "id")
	passkeyID := chi.URLParam(r, "passkeyId")

	var user database.User
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}

	currentUser := middleware.UserFromContext(r.Context())
	if !canOperateOnUser(currentUser, &user) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权操作超级管理员账号"})
		return
	}

	var passkey database.UserPasskey
	if err := h.db.Where("id = ? AND user_id = ?", passkeyID, userID).First(&passkey).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "未找到该通行密钥"})
		return
	}

	if err := h.db.Delete(&passkey).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "删除通行密钥失败"})
		return
	}

	// Log audit
	if currentUser != nil {
		h.userService.LogAudit(currentUser.ID, "admin_unbind_passkey", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"target_user_id":  userID,
			"target_username": user.Username,
			"credential_id":   passkeyID,
			"display_name":    passkey.DisplayName,
		})
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "通行密钥解绑成功"})
}

// GetAppAuthorizedUsers handles GET /api/admin/apps/{id}/authorized-users.
func (h *AdminHandler) GetAppAuthorizedUsers(w http.ResponseWriter, r *http.Request) {
	appID := chi.URLParam(r, "id")
	if appID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少应用 ID"})
		return
	}

	type AuthUser struct {
		ConsentID     string    `json:"consent_id"`
		UserID        string    `json:"user_id"`
		Username      string    `json:"username"`
		DisplayName   string    `json:"display_name"`
		Email         string    `json:"email"`
		Phone         string    `json:"phone"`
		AvatarURL     string    `json:"avatar_url"`
		GrantedScopes string    `json:"granted_scopes"`
		AuthorizedAt  time.Time `json:"authorized_at"`
	}

	var users []AuthUser
	err := h.db.Table("consents").
		Select("consents.id as consent_id, consents.user_id, users.username, users.display_name, users.email, users.phone, users.avatar_url, consents.granted_scopes, consents.created_at as authorized_at").
		Joins("JOIN users ON consents.user_id = users.id").
		Where("consents.app_id = ?", appID).
		Order("consents.created_at DESC").
		Scan(&users).Error

	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取已授权用户列表失败"})
		return
	}

	writeJSON(w, http.StatusOK, users)
}

// GetAppLogs handles GET /api/admin/apps/{id}/logs.
func (h *AdminHandler) GetAppLogs(w http.ResponseWriter, r *http.Request) {
	appID := chi.URLParam(r, "id")
	if appID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少应用 ID"})
		return
	}

	// Fetch client ID of the app
	var app database.Application
	if err := h.db.First(&app, "id = ?", appID).Error; err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "应用不存在"})
		return
	}

	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	if page < 1 {
		page = 1
	}
	pageSize, _ := strconv.Atoi(r.URL.Query().Get("page_size"))
	if pageSize < 1 {
		pageSize = 10
	} else if pageSize > 100 {
		pageSize = 100
	}
	userIDFilter := strings.TrimSpace(r.URL.Query().Get("user_id"))

	// Count total logs matching client_id（可选按 user_id 精准过滤，支撑「用户授权详情」独立审计轨迹）
	var total int64
	query := h.db.Model(&database.AuditLog{}).Where("metadata LIKE ?", "%\"client_id\":\""+app.ClientID+"\"%")
	if userIDFilter != "" {
		query = query.Where("user_id = ?", userIDFilter)
	}
	if err := query.Count(&total).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "统计日志数量失败"})
		return
	}

	// Fetch logs where metadata contains client_id with pagination
	type enrichedLog struct {
		database.AuditLog
		User *struct {
			Username    string `json:"username"`
			DisplayName string `json:"display_name"`
			AvatarURL   string `json:"avatar_url"`
		} `json:"user,omitempty"`
	}

	var logs []database.AuditLog
	offset := (page - 1) * pageSize
	err := query.Order("created_at DESC").Offset(offset).Limit(pageSize).Find(&logs).Error

	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取日志失败"})
		return
	}

	// Enrich logs with user info (batch query to avoid N+1)
	userIDSet := make(map[string]struct{}, len(logs))
	userIDs := make([]string, 0, len(logs))
	for _, l := range logs {
		if l.UserID != "" {
			if _, ok := userIDSet[l.UserID]; !ok {
				userIDSet[l.UserID] = struct{}{}
				userIDs = append(userIDs, l.UserID)
			}
		}
	}
	usersByID := make(map[string]database.User, len(userIDs))
	if len(userIDs) > 0 {
		var users []database.User
		if err := h.db.Select("id, username, display_name, avatar_url").Where("id IN ?", userIDs).Find(&users).Error; err == nil {
			for _, u := range users {
				usersByID[u.ID] = u
			}
		}
	}

	enriched := make([]enrichedLog, len(logs))
	for i, l := range logs {
		enriched[i] = enrichedLog{AuditLog: l}
		if user, ok := usersByID[l.UserID]; ok {
			enriched[i].User = &struct {
				Username    string `json:"username"`
				DisplayName string `json:"display_name"`
				AvatarURL   string `json:"avatar_url"`
			}{
				Username:    user.Username,
				DisplayName: user.DisplayName,
				AvatarURL:   user.AvatarURL,
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"logs":      enriched,
		"total":     total,
		"page":      page,
		"page_size": pageSize,
	})
}

// RevokeConsentByAdmin handles DELETE /api/admin/consents/{id}.
func (h *AdminHandler) RevokeConsentByAdmin(w http.ResponseWriter, r *http.Request) {
	consentID := chi.URLParam(r, "id")
	if consentID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少授权 ID"})
		return
	}

	// Fetch consent first
	var consent database.Consent
	if err := h.db.First(&consent, "id = ?", consentID).Error; err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "未找到授权记录"})
		return
	}

	// 校验目标用户权限，禁止普通管理员撤销超级管理员的应用授权
	var targetUser database.User
	currentUser := middleware.UserFromContext(r.Context())
	if err := h.db.First(&targetUser, "id = ?", consent.UserID).Error; err == nil {
		if !canOperateOnUser(currentUser, &targetUser) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权撤销超级管理员的应用授权"})
			return
		}
	}

	// Fetch app name and client id
	var app database.Application
	_ = h.db.Select("name, client_id").First(&app, "id = ?", consent.AppID)

	// Delete consent
	if err := h.db.Delete(&consent).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "取消授权失败"})
		return
	}

	// Log audit event
	auditMeta := map[string]interface{}{
		"app_name":  app.Name,
		"client_id": app.ClientID,
		"by_admin":  true,
	}
	if currentUser != nil {
		auditMeta["operator_id"] = currentUser.ID
	}
	h.userService.LogAudit(consent.UserID, "app_unauthorize", ExtractIP(r), r.UserAgent(), auditMeta)

	writeJSON(w, http.StatusOK, map[string]string{"message": "已成功取消该用户的应用授权"})
}

// UploadAppLogo handles POST /api/admin/apps/upload-logo.
func (h *AdminHandler) UploadAppLogo(w http.ResponseWriter, r *http.Request) {
	// Limit body size to 2MB
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	if err := r.ParseMultipartForm(2 << 20); err != nil {
		if isMaxBytesError(err) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "文件大小超出 2MB 限制"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "解析上传文件失败"})
		return
	}

	file, _, err := r.FormFile("logo")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "未找到上传的文件"})
		return
	}
	defer file.Close()

	// 读取文件头魔数校验真实图片类型，防伪造 Content-Type/后缀
	buf := make([]byte, 512)
	n, _ := file.Read(buf)
	detectedType := http.DetectContentType(buf[:n])
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取上传文件失败"})
		return
	}

	allowedTypes := map[string]string{
		"image/jpeg": ".jpg",
		"image/png":  ".png",
		"image/gif":  ".gif",
		"image/webp": ".webp",
	}

	ext, ok := allowedTypes[detectedType]
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "仅支持真实的 JPG、PNG、GIF、WebP 格式图片"})
		return
	}

	// Generate filename using UUID
	filename := uuid.New().String() + ext
	uploadDir := filepath.Join(h.cfg.DataDir(), "uploads")

	if err := os.MkdirAll(uploadDir, 0755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "无法创建上传目录"})
		return
	}

	destPath := filepath.Join(uploadDir, filename)
	out, err := os.Create(destPath)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "无法保存文件"})
		return
	}
	defer out.Close()

	if _, err := io.Copy(out, file); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "复制文件失败"})
		return
	}

	logoURL := "/uploads/" + filename
	writeJSON(w, http.StatusOK, map[string]string{"logo_url": logoURL})
}

// GetMiniAppCredentials handles GET /api/admin/apps/{id}/miniapp-credentials.
//
// 返回该应用独立的微信小程序凭据。AppSecret 永不回传明文，只给出掩码与配置状态。
func (h *AdminHandler) GetMiniAppCredentials(w http.ResponseWriter, r *http.Request) {
	appID := chi.URLParam(r, "id")

	if _, err := h.applicationOr404(w, appID); err != nil {
		return
	}

	rows, err := h.miniappService.ListMiniapps(appID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": sanitizeError(err)})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"items": h.miniappItemsJSON(rows),
		// 应用未挂任何小程序时，请求回落到全局设置（系统设置中的 wechat_miniapp_app_id / _secret）。
		"global_fallback": h.globalMiniAppConfigured(),
	})
}

// UpdateMiniAppCredentials handles PUT /api/admin/apps/{id}/miniapp-credentials.
//
// 入参：{ "app_id": "wx...", "app_secret": "..." }
// AppSecret 以 AES-256-GCM 加密存储（ENC: 前缀，需配置 ENCRYPTION_KEY）；
// 若提交的是掩码值（含 *）则保留原有密文，避免前端回填导致密钥被覆盖。
func (h *AdminHandler) UpdateMiniAppCredentials(w http.ResponseWriter, r *http.Request) {
	appID := chi.URLParam(r, "id")

	app, err := h.applicationOr404(w, appID)
	if err != nil {
		return
	}

	var req struct {
		Items []service.MiniAppInput `json:"items"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	// 掩码占位符 = 不修改密钥：置空后 service 层视为保留原密文（允许真实密钥包含单个 '*'）
	for i := range req.Items {
		if IsMaskedSecretPlaceholder(req.Items[i].WxSecret) {
			req.Items[i].WxSecret = ""
		}
	}

	rows, err := h.miniappService.ReplaceMiniApps(appID, req.Items)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	if currentUser := middleware.UserFromContext(r.Context()); currentUser != nil {
		wxIDs := make([]string, 0, len(rows))
		for _, row := range rows {
			wxIDs = append(wxIDs, row.WxAppID)
		}
		h.userService.LogAudit(currentUser.ID, "update_app_miniapp_credentials", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"app_id":     app.ID,
			"app_name":   app.Name,
			"wx_app_ids": wxIDs,
		})
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message": "微信小程序凭据已保存",
		"items":   h.miniappItemsJSON(rows),
	})
}

// applicationOr404 校验应用存在；不存在时写 404 响应并返回错误。
func (h *AdminHandler) applicationOr404(w http.ResponseWriter, appID string) (*database.Application, error) {
	var app database.Application
	if err := h.db.First(&app, "id = ?", appID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "应用不存在"})
		return nil, err
	}
	return &app, nil
}

// miniappItemsJSON 将小程序凭据条目转为管理端视图（secret 仅掩码）。
func (h *AdminHandler) miniappItemsJSON(rows []database.ApplicationMiniapp) []map[string]interface{} {
	items := make([]map[string]interface{}, 0, len(rows))
	for _, row := range rows {
		items = append(items, map[string]interface{}{
			"id":                row.ID,
			"wx_app_id":         row.WxAppID,
			"remark":            row.Remark,
			"app_secret_masked": MaskSecret(service.DecryptSecretWithKey(h.cfg.EncryptionKey, row.WxSecret)),
			"configured":        row.WxAppID != "" && row.WxSecret != "",
			"encrypted":         service.IsEncryptedSecret(row.WxSecret),
		})
	}
	return items
}

// globalMiniAppConfigured 报告系统设置中是否配置了全局兜底的小程序凭据。
func (h *AdminHandler) globalMiniAppConfigured() bool {
	return database.GetSetting(h.db, service.SettingMiniAppID, "") != "" &&
		database.GetSetting(h.db, service.SettingMiniAppSecret, "") != ""
}

// maskSensitiveSettings 将系统设置中的敏感值替换为掩码后再回传给管理端，
// 目前覆盖全局微信小程序 AppSecret（以 ENC: 密文存储，需先解密再掩码）。
func (h *AdminHandler) maskSensitiveSettings(res map[string]string) {
	if res == nil {
		return
	}
	if v, ok := res["smtp_password"]; ok && v != "" {
		res["smtp_password"] = MaskSecret(service.DecryptSecretWithKey(h.cfg.EncryptionKey, v))
	}
	if v, ok := res[service.SettingMiniAppSecret]; ok && v != "" {
		res[service.SettingMiniAppSecret] = MaskSecret(service.DecryptSecretWithKey(h.cfg.EncryptionKey, v))
	}
	if v, ok := res[service.SettingLLMAPIKey]; ok && v != "" {
		res[service.SettingLLMAPIKey] = MaskSecret(service.DecryptSecretWithKey(h.cfg.EncryptionKey, v))
	}
	if v, ok := res[service.SettingPayGateSecret]; ok && v != "" {
		res[service.SettingPayGateSecret] = MaskSecret(service.DecryptSecretWithKey(h.cfg.EncryptionKey, v))
	}
	if v, ok := res[service.SettingSMSAccessSecret]; ok && v != "" {
		res[service.SettingSMSAccessSecret] = MaskSecret(service.DecryptSecretWithKey(h.cfg.EncryptionKey, v))
	}
	if v, ok := res[service.SettingTurnstileSecretKey]; ok && v != "" {
		res[service.SettingTurnstileSecretKey] = MaskSecret(service.DecryptSecretWithKey(h.cfg.EncryptionKey, v))
	}
}

// TestSMS 处理 POST /api/admin/sms/test，允许管理员使用表单当前配置向测试手机号真实下发一条验证码短信。
func (h *AdminHandler) TestSMS(w http.ResponseWriter, r *http.Request) {
	if h.smsService == nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "短信服务未初始化"})
		return
	}

	var req struct {
		Phone          string  `json:"phone"`
		Provider       string  `json:"provider"`
		AccessKey      string  `json:"access_key"`
		AccessSecret   string  `json:"access_secret"`
		SignName       string  `json:"sign_name"`
		TemplateCode   string  `json:"template_code"`
		TemplateParam  *string `json:"template_param"`
		ExpireMinutes  int     `json:"expire_minutes"`
		PNVSSchemeName *string `json:"pnvs_scheme_name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	preview, err := h.smsService.SendTestSMS(service.TestSMSParams{
		Phone:          req.Phone,
		Provider:       req.Provider,
		AccessKey:      req.AccessKey,
		AccessSecret:   req.AccessSecret,
		SignName:       req.SignName,
		TemplateCode:   req.TemplateCode,
		TemplateParam:  req.TemplateParam,
		ExpireMinutes:  req.ExpireMinutes,
		PNVSSchemeName: req.PNVSSchemeName,
	})

	currentUser := middleware.UserFromContext(r.Context())
	if currentUser != nil && h.userService != nil {
		maskedPhone := "****"
		if norm, pErr := service.NormalizeCNPhone(req.Phone); pErr == nil && len(norm) == 11 {
			maskedPhone = norm[:3] + "****" + norm[7:]
		}
		h.userService.LogAudit(currentUser.ID, "admin_test_sms", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"provider":      service.NormalizeSMSProvider(req.Provider),
			"phone":         maskedPhone,
			"sign_name":     strings.TrimSpace(req.SignName),
			"template_code": strings.TrimSpace(req.TemplateCode),
			"success":       err == nil,
		})
	}

	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{
		"message":       "测试短信已成功提交至阿里云网关，请留意手机查收",
		"param_preview": preview,
	})
}

// TestSMTP 处理 POST /api/admin/smtp/test，使用表单当前 SMTP 配置向目标邮箱真实发送测试邮件。
func (h *AdminHandler) TestSMTP(w http.ResponseWriter, r *http.Request) {
	if h.emailService == nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "邮件服务未初始化"})
		return
	}

	var req struct {
		To       string `json:"to"`
		Host     string `json:"host"`
		Port     string `json:"port"`
		Username string `json:"username"`
		Password string `json:"password"`
		From     string `json:"from"`
		FromName string `json:"from_name"`
		HeloHost string `json:"helo_host"`
		LogoURL  string `json:"logo_url"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	// 严禁利用 SMTP 测试接口将新 host 与库里已保存的旧密码组合，导致凭据外泄至外部服务器
	savedSMTPHost := strings.TrimSpace(database.GetSetting(h.db, "smtp_host", h.cfg.SMTP.Host))
	reqHost := strings.TrimSpace(req.Host)
	reqPass := strings.TrimSpace(req.Password)
	if reqHost != "" && !strings.EqualFold(reqHost, savedSMTPHost) && (reqPass == "" || strings.Contains(reqPass, "*")) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "测试新 SMTP 服务器时必须显式提供密码，禁止复用已保存的旧密码"})
		return
	}

	err := h.emailService.SendTestEmail(service.TestEmailParams{
		To:       req.To,
		Host:     req.Host,
		Port:     req.Port,
		Username: req.Username,
		Password: req.Password,
		From:     req.From,
		FromName: req.FromName,
		HeloHost: req.HeloHost,
		LogoURL:  req.LogoURL,
	})

	currentUser := middleware.UserFromContext(r.Context())
	if currentUser != nil && h.userService != nil {
		h.userService.LogAudit(currentUser.ID, "admin_test_smtp", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"host":    strings.TrimSpace(req.Host),
			"port":    strings.TrimSpace(req.Port),
			"to":      MaskEmail(strings.TrimSpace(req.To)),
			"success": err == nil,
		})
	}

	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{
		"message": "测试邮件已成功发出，请前往目标邮箱（含垃圾箱）查收",
	})
}
