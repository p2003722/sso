package handler

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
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
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

// UserHandler handles user profile endpoints.
type UserHandler struct {
	userService    *service.UserService
	sessionService *service.SessionService
	emailService   *service.EmailService
	smsService     *service.SMSService
	authService    *service.AuthService
	ipService      *service.IPService
	tokenService   *service.TokenService
	db             *gorm.DB
	cfg            *config.Config
}

// NewUserHandler creates a new UserHandler.
func NewUserHandler(
	userService *service.UserService,
	sessionService *service.SessionService,
	emailService *service.EmailService,
	smsService *service.SMSService,
	authService *service.AuthService,
	ipService *service.IPService,
	tokenService *service.TokenService,
	db *gorm.DB,
	cfg *config.Config,
) *UserHandler {
	return &UserHandler{
		userService:    userService,
		sessionService: sessionService,
		emailService:   emailService,
		smsService:     smsService,
		authService:    authService,
		ipService:      ipService,
		tokenService:   tokenService,
		db:             db,
		cfg:            cfg,
	}
}

func (h *UserHandler) getOrSetDeviceID(w http.ResponseWriter, r *http.Request) string {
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

// GetProfile handles GET /api/user/profile.
func (h *UserHandler) GetProfile(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	profile, err := h.userService.GetProfile(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取个人信息失败"})
		return
	}

	// Prepend frontend URL to relative avatar URLs for API clients
	frontendURL := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
	if frontendURL == "" {
		frontendURL = "http://localhost:3000"
	}

	profileCopy := *profile
	profileCopy.AvatarURL = FormatAvatarURL(profileCopy.AvatarURL, frontendURL)

	forceAll := database.GetSetting(h.db, "force_2fa_all", "false") == "true"
	forceAdmin := database.GetSetting(h.db, "force_2fa_admin", "false") == "true"
	is2FAForced := forceAll || (forceAdmin && profileCopy.Role == "admin")

	type profileResponse struct {
		*database.User
		HasPassword bool `json:"has_password"`
		Is2FAForced bool `json:"is_2fa_forced"`
	}

	writeJSON(w, http.StatusOK, profileResponse{
		User:        &profileCopy,
		HasPassword: profileCopy.PasswordHash != "",
		Is2FAForced: is2FAForced,
	})
}

// UpdateProfile handles PUT /api/user/profile.
func (h *UserHandler) UpdateProfile(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	var req struct {
		DisplayName string `json:"display_name"`
		AvatarURL   string `json:"avatar_url"`
		Username    string `json:"username"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	// Protect Super Admin
	isSuperAdmin := user.Username == "admin" || user.Email == "admin@sso.local"
	if isSuperAdmin {
		if req.Username != "" && req.Username != "admin" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能修改超级管理员的用户名"})
			return
		}
	} else {
		// Prevent regular users from renaming their username to "admin"
		if req.Username == "admin" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能将用户名设置为 'admin'"})
			return
		}
	}

	updated, err := h.userService.UpdateProfile(user.ID, req.DisplayName, req.AvatarURL, req.Username)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	// Prepend frontend URL to relative avatar URLs for API clients
	frontendURL := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
	if frontendURL == "" {
		frontendURL = "http://localhost:3000"
	}

	updatedCopy := *updated
	updatedCopy.AvatarURL = FormatAvatarURL(updatedCopy.AvatarURL, frontendURL)

	writeJSON(w, http.StatusOK, &updatedCopy)
}

// UpdateTwoFactorMode handles PUT /api/user/profile/2fa-mode.
func (h *UserHandler) UpdateTwoFactorMode(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	var req struct {
		Mode string `json:"mode"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	// Validate mode
	if req.Mode != "loose" && req.Mode != "smart" && req.Mode != "flexible" && req.Mode != "strict" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "无效的两步验证模式"})
		return
	}

	// Save to DB
	if err := h.db.Model(user).Update("two_factor_mode", req.Mode).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "更新两步验证模式失败"})
		return
	}

	h.userService.LogAudit(user.ID, "update_2fa_mode", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"mode": req.Mode,
	})

	writeJSON(w, http.StatusOK, map[string]string{"message": "两步验证模式已成功更新", "mode": req.Mode})
}

// GetIdentities handles GET /api/user/identities.
func (h *UserHandler) GetIdentities(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	identities, err := h.userService.GetIdentities(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取绑定关系失败"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"identities": identities,
	})
}

// UnlinkIdentity handles DELETE /api/user/identities/{id}.
func (h *UserHandler) UnlinkIdentity(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	identityID := chi.URLParam(r, "id")
	if identityID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "第三方绑定 ID 不能为空"})
		return
	}

	err := h.userService.UnlinkIdentity(user.ID, identityID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "第三方账号已解绑"})
}

// GetSessions handles GET /api/user/sessions（兼容旧 sessions 数组，新增门户/应用双轨分区与配额用量）。
func (h *UserHandler) GetSessions(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	sessions, err := h.sessionService.GetUserSessions(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取会话列表失败"})
		return
	}

	var currentSessionID string
	if currentSession := middleware.SessionFromContext(r.Context()); currentSession != nil {
		currentSessionID = currentSession.ID
	}

	// 批量拉取关联应用元数据
	appsByClientID := map[string]database.Application{}
	var allApps []database.Application
	if err := h.db.Select("id, name, client_id, logo_url, session_mode, max_app_sessions_per_user, app_session_ttl_hours").Find(&allApps).Error; err == nil {
		for _, app := range allApps {
			appsByClientID[app.ClientID] = app
		}
	}

	portalLimit := database.GetSettingInt(h.db, "max_user_sessions", 10)

	type ipHistoryResponse struct {
		IPAddress string    `json:"ip_address"`
		Location  string    `json:"location"`
		CreatedAt time.Time `json:"created_at"`
	}

	type sessionResponse struct {
		ID                 string              `json:"id"`
		UserID             string              `json:"user_id"`
		SessionType        string              `json:"session_type"`
		ClientID           string              `json:"client_id"`
		ClientName         string              `json:"client_name"`
		ClientLogoURL      string              `json:"client_logo_url"`
		ClientPlatform     string              `json:"client_platform"`
		IPAddress          string              `json:"ip_address"`
		LastActiveIP       string              `json:"last_active_ip"`
		Location           string              `json:"location"`
		LastActiveLocation string              `json:"last_active_location"`
		UserAgent          string              `json:"user_agent"`
		ExpiresAt          time.Time           `json:"expires_at"`
		LastActiveAt       time.Time           `json:"last_active_at"`
		CreatedAt          time.Time           `json:"created_at"`
		IsCurrent          bool                `json:"is_current"`
		IPHistory          []ipHistoryResponse `json:"ip_history"`
	}

	type appSessionGroup struct {
		ClientID    string            `json:"client_id"`
		AppID       string            `json:"app_id"`
		AppName     string            `json:"app_name"`
		AppLogoURL  string            `json:"app_logo_url"`
		SessionMode string            `json:"session_mode"`
		MaxSessions int               `json:"max_sessions"`
		ActiveCount int               `json:"active_count"`
		Sessions    []sessionResponse `json:"sessions"`
	}

	res := make([]sessionResponse, len(sessions))
	portalSessions := make([]sessionResponse, 0)
	appGroupMap := map[string]*appSessionGroup{}
	appGroupOrder := make([]string, 0)

	for i, s := range sessions {
		loc := formatUserLocation(h.ipService.Lookup(s.IPAddress))
		activeLoc := formatUserLocation(h.ipService.Lookup(s.LastActiveIP))

		history, _ := h.sessionService.GetSessionIPHistory(s.ID)
		historyRes := make([]ipHistoryResponse, len(history))
		for j, hItem := range history {
			historyRes[j] = ipHistoryResponse{
				IPAddress: maskIPAddress(hItem.IPAddress),
				Location:  formatUserLocation(hItem.Location),
				CreatedAt: hItem.CreatedAt,
			}
		}

		sessionType := s.SessionType
		if sessionType == "" {
			sessionType = service.SessionTypePortal
		}
		clientName := ""
		clientLogo := ""
		if app, ok := appsByClientID[s.ClientID]; ok && s.ClientID != "" {
			clientName = app.Name
			clientLogo = app.LogoURL
		}

		item := sessionResponse{
			ID:                 s.ID,
			UserID:             s.UserID,
			SessionType:        sessionType,
			ClientID:           s.ClientID,
			ClientName:         clientName,
			ClientLogoURL:      clientLogo,
			ClientPlatform:     s.ClientPlatform,
			IPAddress:          maskIPAddress(s.IPAddress),
			LastActiveIP:       maskIPAddress(s.LastActiveIP),
			Location:           loc,
			LastActiveLocation: activeLoc,
			UserAgent:          s.UserAgent,
			ExpiresAt:          s.ExpiresAt,
			LastActiveAt:       s.LastActiveAt,
			CreatedAt:          s.CreatedAt,
			IsCurrent:          s.ID == currentSessionID,
			IPHistory:          historyRes,
		}
		res[i] = item

		if sessionType == service.SessionTypeApp && s.ClientID != "" {
			grp, exists := appGroupMap[s.ClientID]
			if !exists {
				app := appsByClientID[s.ClientID]
				appName := app.Name
				if appName == "" {
					appName = s.ClientID
				}
				mode := app.SessionMode
				if mode == "" {
					mode = service.SessionTypeApp
				}
				grp = &appSessionGroup{
					ClientID:    s.ClientID,
					AppID:       app.ID,
					AppName:     appName,
					AppLogoURL:  app.LogoURL,
					SessionMode: mode,
					MaxSessions: app.MaxAppSessionsPerUser,
					Sessions:    make([]sessionResponse, 0),
				}
				appGroupMap[s.ClientID] = grp
				appGroupOrder = append(appGroupOrder, s.ClientID)
			}
			grp.Sessions = append(grp.Sessions, item)
			grp.ActiveCount = len(grp.Sessions)
		} else {
			portalSessions = append(portalSessions, item)
		}
	}

	appGroups := make([]appSessionGroup, 0, len(appGroupOrder))
	for _, cid := range appGroupOrder {
		appGroups = append(appGroups, *appGroupMap[cid])
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"sessions":        res,
		"portal_limit":    portalLimit,
		"portal_count":    len(portalSessions),
		"portal_sessions": portalSessions,
		"app_groups":      appGroups,
	})
}

// RevokeSession handles DELETE /api/user/sessions/{id}.
func (h *UserHandler) RevokeSession(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	sessionID := chi.URLParam(r, "id")
	if sessionID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "会话 ID 不能为空"})
		return
	}

	currentSession := middleware.SessionFromContext(r.Context())
	if currentSession == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "无法确定当前会话"})
		return
	}

	// Check if sudo verified cookie is valid
	sudoVerified := false
	if cookie, err := r.Cookie("revoke_sudo_token"); err == nil && cookie.Value != "" {
		if verifySudoToken(currentSession.ID, cookie.Value) {
			sudoVerified = true
		}
	}

	// Verify password if not already verified via sudo cookie
	if !sudoVerified {
		var req struct {
			Password    string `json:"password"`
			Method      string `json:"method"`
			Code        string `json:"code"`
			VerifyToken string `json:"verify_token"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil && err != io.EOF {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
			return
		}

		deviceID := h.getOrSetDeviceID(w, r)
		if err := h.authService.VerifySecurityAction(user.ID, req.Password, req.Method, req.Code, req.VerifyToken, deviceID); err != nil {
			if (user.PasswordHash != "" && req.Password == "") && req.VerifyToken == "" {
				writeJSON(w, http.StatusForbidden, map[string]string{
					"error":   "password_required",
					"message": "敏感操作需要验证身份",
				})
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}

		// Set sudo token cookie
		tokenVal := signSudoToken(currentSession.ID, time.Now().Unix())
		http.SetCookie(w, &http.Cookie{
			Name:     "revoke_sudo_token",
			Value:    tokenVal,
			Path:     "/",
			MaxAge:   600, // 10 minutes
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			Secure:   !isLocalhost(r),
		})
	}

	// 先校验会话归属，避免对他人或不存在会话误触发 Backchannel Logout
	targetSess, err := h.sessionService.GetSessionByIDForUser(user.ID, sessionID)
	if err != nil || targetSess == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "会话不存在"})
		return
	}

	if h.tokenService != nil {
		h.tokenService.TriggerBackchannelLogout([]string{targetSess.ID})
	}
	err = h.sessionService.RevokeSession(user.ID, targetSess.ID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "会话已成功下线"})
}

// RevokeAppSessions handles DELETE /api/user/sessions/apps/{clientId}（下线当前用户在指定应用下的全部独立会话）。
func (h *UserHandler) RevokeAppSessions(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	clientID := strings.TrimSpace(chi.URLParam(r, "clientId"))
	if clientID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 client_id 参数"})
		return
	}

	currentSession := middleware.SessionFromContext(r.Context())
	if currentSession == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "无法确定当前会话"})
		return
	}

	sudoVerified := false
	if cookie, err := r.Cookie("revoke_sudo_token"); err == nil && cookie.Value != "" {
		if verifySudoToken(currentSession.ID, cookie.Value) {
			sudoVerified = true
		}
	}

	if !sudoVerified {
		var req struct {
			Password    string `json:"password"`
			Method      string `json:"method"`
			Code        string `json:"code"`
			VerifyToken string `json:"verify_token"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil && err != io.EOF {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
			return
		}
		deviceID := h.getOrSetDeviceID(w, r)
		if err := h.authService.VerifySecurityAction(user.ID, req.Password, req.Method, req.Code, req.VerifyToken, deviceID); err != nil {
			if (user.PasswordHash != "" && req.Password == "") && req.VerifyToken == "" {
				writeJSON(w, http.StatusForbidden, map[string]string{
					"error":   "password_required",
					"message": "敏感操作需要验证身份",
				})
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}

		tokenVal := signSudoToken(currentSession.ID, time.Now().Unix())
		http.SetCookie(w, &http.Cookie{
			Name:     "revoke_sudo_token",
			Value:    tokenVal,
			Path:     "/",
			MaxAge:   600,
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			Secure:   !isLocalhost(r),
		})
	}

	appSessions, err := h.sessionService.GetUserAppSessions(user.ID, clientID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "查询应用会话失败"})
		return
	}
	ids := make([]string, 0, len(appSessions))
	for _, s := range appSessions {
		ids = append(ids, s.ID)
	}
	if len(ids) > 0 && h.tokenService != nil {
		h.tokenService.TriggerBackchannelLogout(ids)
	}
	deleted, err := h.sessionService.RevokeUserAppSessions(user.ID, clientID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "下线应用会话失败"})
		return
	}

	h.userService.LogAudit(user.ID, "revoke_app_sessions", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"client_id":    clientID,
		"session_type": service.SessionTypeApp,
		"count":        deleted,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message": "已下线该应用全部设备",
		"revoked": deleted,
	})
}

var (
	sudoHMACKeyOnce sync.Once
	sudoHMACKeyVal  []byte
)

// getSudoHMACKey 惰性派生 sudo Cookie HMAC 密钥，确保在 godotenv.Load() 执行之后读取环境变量。
func getSudoHMACKey() []byte {
	sudoHMACKeyOnce.Do(func() {
		seed := strings.TrimSpace(os.Getenv("ENCRYPTION_KEY"))
		if seed == "" {
			seed = strings.TrimSpace(os.Getenv("SSO_SIGN_KEY"))
		}
		if seed != "" {
			sum := sha256.Sum256([]byte("sso-sudo-hmac:" + seed))
			sudoHMACKeyVal = sum[:]
			return
		}
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		sudoHMACKeyVal = b
	})
	return sudoHMACKeyVal
}

func signSudoToken(sessionID string, timestamp int64) string {
	mac := hmac.New(sha256.New, getSudoHMACKey())
	mac.Write([]byte(fmt.Sprintf("%d:%s", timestamp, sessionID)))
	signature := hex.EncodeToString(mac.Sum(nil))
	return fmt.Sprintf("%d:%s", timestamp, signature)
}

func verifySudoToken(sessionID string, tokenStr string) bool {
	parts := strings.Split(tokenStr, ":")
	if len(parts) != 2 {
		return false
	}
	timestampStr, signature := parts[0], parts[1]
	timestamp, err := strconv.ParseInt(timestampStr, 10, 64)
	if err != nil {
		return false
	}
	if time.Now().Unix()-timestamp > 600 || time.Now().Unix() < timestamp {
		return false
	}
	expectedSignature := signSudoToken(sessionID, timestamp)
	expectedParts := strings.Split(expectedSignature, ":")
	if len(expectedParts) != 2 {
		return false
	}
	return hmac.Equal([]byte(signature), []byte(expectedParts[1]))
}

// RevokeOtherSessions handles POST /api/user/sessions/revoke-others.
func (h *UserHandler) RevokeOtherSessions(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	currentSession := middleware.SessionFromContext(r.Context())
	if currentSession == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "无法确定当前会话"})
		return
	}

	// Check if sudo verified cookie is valid
	sudoVerified := false
	if cookie, err := r.Cookie("revoke_sudo_token"); err == nil && cookie.Value != "" {
		if verifySudoToken(currentSession.ID, cookie.Value) {
			sudoVerified = true
		}
	}

	// 提前解析可选 scope（"" / "all" / "portal" / "app"）与 client_id
	var reqBody struct {
		Password    string `json:"password"`
		Method      string `json:"method"`
		Code        string `json:"code"`
		VerifyToken string `json:"verify_token"`
		Scope       string `json:"scope"`
		ClientID    string `json:"client_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&reqBody); err != nil && err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	// Verify password if not already verified via sudo cookie
	if !sudoVerified {
		deviceID := h.getOrSetDeviceID(w, r)
		if err := h.authService.VerifySecurityAction(user.ID, reqBody.Password, reqBody.Method, reqBody.Code, reqBody.VerifyToken, deviceID); err != nil {
			if (user.PasswordHash != "" && reqBody.Password == "") && reqBody.VerifyToken == "" {
				writeJSON(w, http.StatusForbidden, map[string]string{
					"error":   "password_required",
					"message": "敏感操作需要验证身份",
				})
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}

		// Set sudo token cookie
		tokenVal := signSudoToken(currentSession.ID, time.Now().Unix())
		http.SetCookie(w, &http.Cookie{
			Name:     "revoke_sudo_token",
			Value:    tokenVal,
			Path:     "/",
			MaxAge:   600, // 10 minutes
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			Secure:   !isLocalhost(r),
		})
	}

	scope := strings.ToLower(strings.TrimSpace(reqBody.Scope))
	if scope == service.SessionTypeApp && strings.TrimSpace(reqBody.ClientID) != "" {
		appSessions, qErr := h.sessionService.GetUserAppSessions(user.ID, strings.TrimSpace(reqBody.ClientID))
		if qErr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "查询应用会话失败"})
			return
		}
		var ids []string
		for _, s := range appSessions {
			if s.ID != currentSession.ID {
				ids = append(ids, s.ID)
			}
		}
		if len(ids) > 0 && h.tokenService != nil {
			h.tokenService.TriggerBackchannelLogout(ids)
		}
		_, err := h.sessionService.RevokeUserAppSessions(user.ID, strings.TrimSpace(reqBody.ClientID))
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "注销应用会话失败"})
			return
		}
		h.userService.LogAudit(user.ID, "revoke_app_sessions", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"client_id":    strings.TrimSpace(reqBody.ClientID),
			"session_type": service.SessionTypeApp,
			"count":        len(ids),
		})
		writeJSON(w, http.StatusOK, map[string]string{"message": "该应用所有设备已下线"})
		return
	}

	sessions, err := h.sessionService.GetUserSessions(user.ID)
	if err == nil {
		var sessionIDs []string
		for _, sess := range sessions {
			if sess.ID == currentSession.ID {
				continue
			}
			if scope == service.SessionTypePortal && sess.SessionType == service.SessionTypeApp {
				continue
			}
			sessionIDs = append(sessionIDs, sess.ID)
		}
		if len(sessionIDs) > 0 && h.tokenService != nil {
			h.tokenService.TriggerBackchannelLogout(sessionIDs)
		}
	}

	if scope == service.SessionTypePortal {
		err = h.sessionService.RevokeOtherPortalSessions(user.ID, currentSession.ID)
	} else {
		err = h.sessionService.RevokeAllSessions(user.ID, currentSession.ID)
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "注销其他会话失败"})
		return
	}

	h.userService.LogAudit(user.ID, "revoke_other_sessions", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"scope": scope,
	})

	writeJSON(w, http.StatusOK, map[string]string{"message": "其他会话已全部强制下线"})
}

// decodeJSON is a helper to decode JSON request body.
func decodeJSON(r *http.Request, v interface{}) error {
	return decodeJSONBody(r, v)
}

// VerifySecurityIdentity 处理 POST /api/user/security/verify，预核验密码与两步验证并签发 5 分钟短效凭证。
func (h *UserHandler) VerifySecurityIdentity(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	var req struct {
		Password     string `json:"password"`
		Method       string `json:"method"`
		Code         string `json:"code"`
		VerifyMethod string `json:"verify_method"`
		VerifyCode   string `json:"verify_code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil && err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	method := req.Method
	if method == "" {
		method = req.VerifyMethod
	}
	code := req.Code
	if code == "" {
		code = req.VerifyCode
	}

	deviceID := h.getOrSetDeviceID(w, r)
	if err := h.authService.VerifySecurityAction(user.ID, req.Password, method, code, "", deviceID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	verifyToken, err := h.authService.GenerateSecurityVerifyToken(user.ID, deviceID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "生成安全校验凭证失败"})
		return
	}

	h.userService.LogAudit(user.ID, "security_verify", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"method":    method,
		"device_id": deviceID,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":      "身份验证成功",
		"verify_token": verifyToken,
		"expires_in":   300,
	})
}

// BindEmail handles POST /api/user/bind-email.
func (h *UserHandler) BindEmail(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	var req struct {
		Email        string `json:"email"`
		Code         string `json:"code"`
		Password     string `json:"password"`
		VerifyMethod string `json:"verify_method"`
		VerifyCode   string `json:"verify_code"`
		VerifyToken  string `json:"verify_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Email == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "邮箱和验证码不能为空"})
		return
	}

	// Protect Super Admin
	isSuperAdmin := user.Username == "admin" || user.Email == "admin@sso.local"
	if isSuperAdmin {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能修改超级管理员的邮箱"})
		return
	}

	// Verify current password + existing 2FA methods if any, or verify_token
	deviceID := h.getOrSetDeviceID(w, r)
	if err := h.authService.VerifySecurityAction(user.ID, req.Password, req.VerifyMethod, req.VerifyCode, req.VerifyToken, deviceID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "安全验证失败: " + sanitizeError(err)})
		return
	}

	// Verify verification code
	if err := h.emailService.VerifyCode(req.Email, req.Code, "email_verify"); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	// Bind email in DB
	updatedUser, err := h.userService.BindEmail(user.ID, req.Email)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": sanitizeError(err)})
		return
	}

	// Log audit
	h.userService.LogAudit(user.ID, "bind_email", ExtractIP(r), r.UserAgent(), map[string]interface{}{"email": req.Email})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message": "邮箱绑定成功",
		"user":    updatedUser,
	})
}

// UnbindEmail handles DELETE /api/user/unbind-email.
func (h *UserHandler) UnbindEmail(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	var req struct {
		Password     string `json:"password"`
		VerifyMethod string `json:"verify_method"`
		VerifyCode   string `json:"verify_code"`
		VerifyToken  string `json:"verify_token"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	deviceID := h.getOrSetDeviceID(w, r)
	if err := h.authService.VerifySecurityAction(user.ID, req.Password, req.VerifyMethod, req.VerifyCode, req.VerifyToken, deviceID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "安全验证失败: " + sanitizeError(err)})
		return
	}

	// Protect Super Admin
	isSuperAdmin := user.Username == "admin" || user.Email == "admin@sso.local"
	if isSuperAdmin {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能解绑超级管理员的邮箱"})
		return
	}

	fullUser, err := h.userService.GetProfile(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取个人信息失败"})
		return
	}

	identities, err := h.userService.GetIdentities(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取绑定关系失败"})
		return
	}

	// Prevent leaving user with no login methods (Email, Phone, Password, Social)
	hasPassword := fullUser.PasswordHash != ""
	hasPhone := fullUser.Phone != "" && fullUser.PhoneVerified
	hasSocial := len(identities) > 0

	if !hasPassword && !hasPhone && !hasSocial {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "无法解绑，请先绑定手机号、设置密码或绑定第三方账号"})
		return
	}

	updatedUser, err := h.userService.UnbindEmail(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": sanitizeError(err)})
		return
	}

	h.userService.LogAudit(user.ID, "unbind_email", ExtractIP(r), r.UserAgent(), nil)

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message": "邮箱解绑成功",
		"user":    updatedUser,
	})
}

// BindPhone handles POST /api/user/bind-phone.
func (h *UserHandler) BindPhone(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	var req struct {
		Phone        string `json:"phone"`
		Code         string `json:"code"`
		Password     string `json:"password"`
		VerifyMethod string `json:"verify_method"`
		VerifyCode   string `json:"verify_code"`
		VerifyToken  string `json:"verify_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Phone == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "手机号和验证码不能为空"})
		return
	}

	// Verify current password + existing 2FA methods if any, or verify_token
	deviceID := h.getOrSetDeviceID(w, r)
	if err := h.authService.VerifySecurityAction(user.ID, req.Password, req.VerifyMethod, req.VerifyCode, req.VerifyToken, deviceID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "安全验证失败: " + sanitizeError(err)})
		return
	}

	// Protect Super Admin
	isSuperAdmin := user.Username == "admin" || user.Email == "admin@sso.local"
	if isSuperAdmin {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能修改超级管理员的手机号"})
		return
	}

	// Verify verification code
	if err := h.smsService.VerifyCode(req.Phone, req.Code, "phone_verify"); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	// Bind phone in DB
	updatedUser, err := h.userService.BindPhone(user.ID, req.Phone)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": sanitizeError(err)})
		return
	}

	// Log audit
	h.userService.LogAudit(user.ID, "bind_phone", ExtractIP(r), r.UserAgent(), map[string]interface{}{"phone": req.Phone})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message": "手机号绑定成功",
		"user":    updatedUser,
	})
}

// UnbindPhone handles DELETE /api/user/unbind-phone.
func (h *UserHandler) UnbindPhone(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	var req struct {
		Password     string `json:"password"`
		VerifyMethod string `json:"verify_method"`
		VerifyCode   string `json:"verify_code"`
		VerifyToken  string `json:"verify_token"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	deviceID := h.getOrSetDeviceID(w, r)
	if err := h.authService.VerifySecurityAction(user.ID, req.Password, req.VerifyMethod, req.VerifyCode, req.VerifyToken, deviceID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "安全验证失败: " + sanitizeError(err)})
		return
	}

	// Protect Super Admin
	isSuperAdmin := user.Username == "admin" || user.Email == "admin@sso.local"
	if isSuperAdmin {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能解绑超级管理员的手机号"})
		return
	}

	fullUser, err := h.userService.GetProfile(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取个人信息失败"})
		return
	}

	identities, err := h.userService.GetIdentities(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取绑定关系失败"})
		return
	}

	// Prevent leaving user with no login methods
	hasPassword := fullUser.PasswordHash != ""
	hasEmail := fullUser.Email != "" && fullUser.EmailVerified
	hasSocial := len(identities) > 0

	if !hasPassword && !hasEmail && !hasSocial {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "无法解绑，请先绑定邮箱、设置密码或绑定第三方账号"})
		return
	}

	updatedUser, err := h.userService.UnbindPhone(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": sanitizeError(err)})
		return
	}

	h.userService.LogAudit(user.ID, "unbind_phone", ExtractIP(r), r.UserAgent(), nil)

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message": "手机号解绑成功",
		"user":    updatedUser,
	})
}

// UnbindTOTP handles DELETE /api/user/unbind-totp.
func (h *UserHandler) UnbindTOTP(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	var req struct {
		Password     string `json:"password"`
		VerifyMethod string `json:"verify_method"`
		VerifyCode   string `json:"verify_code"`
		VerifyToken  string `json:"verify_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "无效的请求参数"})
		return
	}

	deviceID := h.getOrSetDeviceID(w, r)
	if err := h.authService.VerifySecurityAction(user.ID, req.Password, req.VerifyMethod, req.VerifyCode, req.VerifyToken, deviceID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "安全验证失败: " + sanitizeError(err)})
		return
	}

	updatedUser, err := h.userService.UnbindTOTP(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": sanitizeError(err)})
		return
	}

	h.userService.LogAudit(user.ID, "unbind_totp", ExtractIP(r), r.UserAgent(), nil)

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message": "验证器解绑成功",
		"user":    updatedUser,
	})
}

// UpdatePassword handles POST /api/user/password for changing or setting a password.
func (h *UserHandler) UpdatePassword(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	var req struct {
		OldPassword string `json:"old_password"`
		NewPassword string `json:"new_password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.NewPassword == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "新密码不能为空"})
		return
	}

	// Validate password strength
	if msg := ValidatePasswordStrength(req.NewPassword); msg != "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": msg})
		return
	}

	// Check password history
	if err := h.authService.CheckPasswordHistory(user.ID, req.NewPassword); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	err := h.userService.UpdatePassword(user.ID, req.OldPassword, req.NewPassword)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	// Save password history
	var updatedUser database.User
	if dbErr := h.db.First(&updatedUser, "id = ?", user.ID).Error; dbErr == nil {
		h.authService.SavePasswordHistory(user.ID, updatedUser.PasswordHash)
	}

	// 改密后立即作废已签发的安全验证短效令牌，并吊销除当前会话外的全部其他会话与 Refresh Token
	_ = h.authService.ClearSecurityVerifyToken(user.ID)
	currentSessionID := ""
	if curSess := middleware.SessionFromContext(r.Context()); curSess != nil {
		currentSessionID = curSess.ID
	}
	var otherSessions []database.Session
	q := h.db.Select("id").Where("user_id = ?", user.ID)
	if currentSessionID != "" {
		q = q.Where("id != ?", currentSessionID)
	}
	if qErr := q.Find(&otherSessions).Error; qErr == nil && len(otherSessions) > 0 {
		ids := make([]string, 0, len(otherSessions))
		for _, s := range otherSessions {
			ids = append(ids, s.ID)
		}
		// 必须先触发单点登出（查询 sessions 表及关联应用）再删除 sessions 记录，否则 SLO 永远查出空集
		if h.tokenService != nil {
			h.tokenService.TriggerBackchannelLogout(ids)
		}
		_ = h.db.Where("id IN ?", ids).Delete(&database.Session{}).Error
	}
	// 无论是否存在其他在线浏览器会话，均吊销除当前门户会话外的所有 RefreshToken（含小程序等 session_id='' 的无状态令牌）
	rtQuery := h.db.Model(&database.RefreshToken{}).Where("user_id = ? AND is_revoked = ?", user.ID, false)
	if currentSessionID != "" {
		rtQuery = rtQuery.Where("(session_id = '' OR session_id != ?)", currentSessionID)
	}
	_ = rtQuery.Update("is_revoked", true).Error

	h.userService.LogAudit(user.ID, "update_password", ExtractIP(r), r.UserAgent(), nil)

	writeJSON(w, http.StatusOK, map[string]string{"message": "密码修改成功"})
}

// UploadAvatar handles POST /api/user/upload-avatar.
func (h *UserHandler) UploadAvatar(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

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

	file, _, err := r.FormFile("avatar")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "未找到上传的文件"})
		return
	}
	defer file.Close()

	// Read first 512 bytes for content detection (magic bytes)
	buf := make([]byte, 512)
	n, _ := file.Read(buf)
	detectedType := http.DetectContentType(buf[:n])
	file.Seek(0, io.SeekStart) // Reset read position

	allowedTypes := map[string]string{
		"image/jpeg": ".jpg",
		"image/png":  ".png",
		"image/gif":  ".gif",
		"image/webp": ".webp",
	}

	ext, ok := allowedTypes[detectedType]
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不支持的文件类型，仅支持 JPEG、PNG、GIF、WebP"})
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

	avatarURL := "/uploads/" + filename

	// Update in database using UserService
	updatedUser, err := h.userService.UpdateProfile(user.ID, "", avatarURL, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "更新用户头像失败"})
		return
	}

	// Prepend frontend URL to relative avatar URLs for API clients
	frontendURL := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
	if frontendURL == "" {
		frontendURL = "http://localhost:3000"
	}
	frontendURL = strings.TrimSuffix(frontendURL, "/")

	retURL := updatedUser.AvatarURL
	if retURL != "" && strings.HasPrefix(retURL, "/") {
		retURL = frontendURL + retURL
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"avatar_url": retURL,
	})
}

// CancelAccount handles POST /api/user/cancel-account.
func (h *UserHandler) CancelAccount(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	// Protect Super Admin
	isSuperAdmin := user.Username == "admin" || user.Email == "admin@sso.local"
	if isSuperAdmin {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "超级管理员账号不允许注销"})
		return
	}

	var req struct {
		Password         string `json:"password"`
		VerificationType string `json:"verification_type"` // "email" | "sms" | "totp"
		Code             string `json:"code"`
		VerifyToken      string `json:"verify_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	// 1. Fetch complete user profile from DB to get the password hash
	fullUser, err := h.userService.GetProfile(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取个人信息失败"})
		return
	}

	usePasskey := false
	if req.VerifyToken != "" {
		deviceID := h.getOrSetDeviceID(w, r)
		if err := h.authService.VerifySecurityAction(fullUser.ID, "", "", "", req.VerifyToken, deviceID); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}
		// 注销属于高危不可逆操作，核验通过后立即作废凭证确保单次消费
		_ = h.authService.ClearSecurityVerifyToken(fullUser.ID)
		usePasskey = true
	}

	if !usePasskey {
		if req.Password == "" || req.VerificationType == "" || req.Code == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "密码、验证类型和验证码均不能为空"})
			return
		}

		// 2. Validate password
		if fullUser.PasswordHash != "" {
			if err := bcrypt.CompareHashAndPassword([]byte(fullUser.PasswordHash), []byte(req.Password)); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "密码错误"})
				return
			}
		} else {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "未设置密码，请先设置密码"})
			return
		}

		// 3. Validate verification code
		switch req.VerificationType {
		case "email":
			if fullUser.Email == "" || !fullUser.EmailVerified {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "邮箱未绑定或未验证"})
				return
			}
			checkTime := fullUser.CreatedAt
			if fullUser.EmailBoundAt != nil {
				checkTime = *fullUser.EmailBoundAt
			}
			if time.Since(checkTime) < 3*24*time.Hour {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "安全校验失败：该验证邮箱绑定时间未满 3 天，无法用于注销验证"})
				return
			}
			if err := h.emailService.VerifyCode(fullUser.Email, req.Code, "email_cancel"); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证码错误: " + sanitizeError(err)})
				return
			}
		case "sms":
			if fullUser.Phone == "" || !fullUser.PhoneVerified {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "手机号未绑定或未验证"})
				return
			}
			checkTime := fullUser.CreatedAt
			if fullUser.PhoneBoundAt != nil {
				checkTime = *fullUser.PhoneBoundAt
			}
			if time.Since(checkTime) < 3*24*time.Hour {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "安全校验失败：该验证手机号绑定时间未满 3 天，无法用于注销验证"})
				return
			}
			if err := h.smsService.VerifyCode(fullUser.Phone, req.Code, "sms_cancel"); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证码错误: " + sanitizeError(err)})
				return
			}
		case "totp":
			if fullUser.TwoFactorSecret == "" {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "未设置或未启用验证器两步验证"})
				return
			}
			valid := h.authService.ValidateUserTOTP(fullUser.ID, fullUser.TwoFactorSecret, req.Code) == nil
			if !valid {
				// Try backup codes
				if fullUser.TwoFactorBackupCodes != "" {
					var backupCodes []string
					if err := json.Unmarshal([]byte(fullUser.TwoFactorBackupCodes), &backupCodes); err == nil {
						foundIdx := -1
						for i, hashedCode := range backupCodes {
							if bcrypt.CompareHashAndPassword([]byte(hashedCode), []byte(req.Code)) == nil {
								foundIdx = i
								break
							}
						}
						if foundIdx != -1 {
							backupCodes = append(backupCodes[:foundIdx], backupCodes[foundIdx+1:]...)
							newCodesJSON, _ := json.Marshal(backupCodes)
							fullUser.TwoFactorBackupCodes = string(newCodesJSON)
							h.userService.UpdateUserBackupCodes(fullUser.ID, fullUser.TwoFactorBackupCodes)
							valid = true
						}
					}
				}
			}
			if !valid {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "两步验证码或备份码错误"})
				return
			}
		default:
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不支持的验证方式"})
			return
		}
	}

	// 4. Mark account for deletion in 24 hours
	scheduledTime := time.Now().Add(24 * time.Hour)
	if err := h.userService.SetDeletionScheduledAt(user.ID, &scheduledTime); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "注销失败，请稍后重试"})
		return
	}

	// 5. Revoke all user sessions
	sessions, err := h.sessionService.GetUserSessions(user.ID)
	if err == nil {
		var sessionIDs []string
		for _, sess := range sessions {
			sessionIDs = append(sessionIDs, sess.ID)
		}
		if len(sessionIDs) > 0 {
			h.tokenService.TriggerBackchannelLogout(sessionIDs)
		}
	}
	h.sessionService.RevokeAllUserSessions(user.ID)

	// 6. 同步清除当前门户会话 Cookie，并从多账号槽位 sso_accounts 中移除被注销账号
	clearPortalSessionCookie(w, r)
	existingSlots := readAccountSlotTokens(r, h.cfg)
	keptTokens := make([]string, 0, len(existingSlots))
	now := time.Now()
	for _, tok := range existingSlots {
		hSum := sha256.Sum256([]byte(tok))
		tokenHash := hex.EncodeToString(hSum[:])
		var sess database.Session
		if err := h.db.Where("token_hash = ? AND expires_at > ?", tokenHash, now).First(&sess).Error; err != nil {
			continue
		}
		if sess.UserID == user.ID || sess.SessionType == service.SessionTypeApp {
			continue
		}
		keptTokens = append(keptTokens, tok)
	}
	writeAccountSlotTokens(w, r, h.cfg, keptTokens, h.authService.GetSessionExpiry())

	h.userService.LogAudit(user.ID, "cancel_account", ExtractIP(r), r.UserAgent(), nil)

	writeJSON(w, http.StatusOK, map[string]string{"message": "账号注销已申请，进入24小时冷静期"})
}

// GetAuditLogs handles GET /api/user/logs.
func (h *UserHandler) GetAuditLogs(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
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

	logs, total, err := h.userService.GetAuditLogs(user.ID, page, pageSize)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取审计日志失败"})
		return
	}

	// Mask IP address and format location in the response
	for i := range logs {
		logs[i].IPAddress = maskIPAddress(logs[i].IPAddress)
		logs[i].Location = formatUserLocation(logs[i].Location)
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"logs":      logs,
		"total":     total,
		"page":      page,
		"page_size": pageSize,
		"size":      pageSize,
	})
}

// formatUserLocation trims regional location string to city level and omits ISP.
func formatUserLocation(loc string) string {
	if loc == "" || loc == "未知" || loc == "本地内网" {
		return loc
	}
	parts := strings.Fields(loc)
	if len(parts) < 3 {
		return loc
	}

	country := parts[0]
	province := parts[1]
	city := parts[2]

	if country == "中国" {
		province = strings.TrimSuffix(province, "省")
		city = strings.TrimSuffix(city, "市")
		if province == city {
			return province
		}
		return fmt.Sprintf("%s %s", province, city)
	}

	province = strings.TrimSuffix(province, "州")
	province = strings.TrimSuffix(province, "市")
	city = strings.TrimSuffix(city, "市")
	if province == "" || province == "0" {
		return country
	}
	if city == "" || city == "0" {
		return fmt.Sprintf("%s %s", country, province)
	}
	return fmt.Sprintf("%s %s", province, city)
}

// maskIPAddress masks IP addresses (IPv4 & IPv6) for user-side privacy.
func maskIPAddress(ip string) string {
	if strings.Contains(ip, ".") {
		parts := strings.Split(ip, ".")
		if len(parts) == 4 {
			return fmt.Sprintf("%s.%s.*.*", parts[0], parts[1])
		}
		return ip
	} else if strings.Contains(ip, ":") {
		parts := strings.Split(ip, ":")
		if len(parts) >= 2 {
			return fmt.Sprintf("%s:%s::*", parts[0], parts[1])
		}
		return ip
	}
	return ip
}

// GetConsents handles GET /api/user/consents.
func (h *UserHandler) GetConsents(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "需要登录"})
		return
	}

	apps, err := h.userService.GetAuthorizedApps(user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取授权应用失败"})
		return
	}

	writeJSON(w, http.StatusOK, apps)
}

// RevokeConsent handles DELETE /api/user/consents/{id}.
func (h *UserHandler) RevokeConsent(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "需要登录"})
		return
	}

	consentID := chi.URLParam(r, "id")
	if consentID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 consent_id"})
		return
	}

	appName, clientID, err := h.userService.RevokeConsent(user.ID, consentID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": sanitizeError(err)})
		return
	}

	// Log audit event for revocation
	h.userService.LogAudit(user.ID, "app_unauthorize", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"app_name":  appName,
		"client_id": clientID,
	})

	writeJSON(w, http.StatusOK, map[string]string{"message": "成功撤销授权"})
}
