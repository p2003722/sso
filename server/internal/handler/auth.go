package handler

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// AuthHandler handles authentication endpoints.
type AuthHandler struct {
	authService  *service.AuthService
	tokenService *service.TokenService
	emailService *service.EmailService
	smsService   *service.SMSService
	db           *gorm.DB
	cfg          *config.Config
}

// NewAuthHandler creates a new AuthHandler.
func NewAuthHandler(
	authService *service.AuthService,
	tokenService *service.TokenService,
	emailService *service.EmailService,
	smsService *service.SMSService,
	db *gorm.DB,
	cfg *config.Config,
) *AuthHandler {
	return &AuthHandler{
		authService:  authService,
		tokenService: tokenService,
		emailService: emailService,
		smsService:   smsService,
		db:           db,
		cfg:          cfg,
	}
}

func (h *AuthHandler) getOrSetDeviceID(w http.ResponseWriter, r *http.Request) string {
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

// Register handles POST /api/auth/register.
func (h *AuthHandler) Register(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Email       string `json:"email"`
		Password    string `json:"password"`
		Username    string `json:"username"`
		DisplayName string `json:"display_name"`
		AvatarData  string `json:"avatar_data"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Username == "" || req.Password == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户名和密码不能为空"})
		return
	}

	// Validate username format and reserved words
	if err := service.ValidateUsername(req.Username); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	// Validate password strength
	if msg := ValidatePasswordStrength(req.Password); msg != "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": msg})
		return
	}

	// 预校验可选的自定义头像
	if strings.TrimSpace(req.AvatarData) != "" {
		if _, _, err := service.DecodeAvatarDataURL(req.AvatarData); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}
	}

	user, err := h.authService.RegisterWithProfile(req.Email, req.Password, req.Username, req.DisplayName, req.AvatarData)
	if err != nil {
		if errors.Is(err, service.ErrInvalidUsernameFormat) || errors.Is(err, service.ErrReservedUsername) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		if errors.Is(err, service.ErrUserExists) {
			writeJSON(w, http.StatusConflict, map[string]string{"error": sanitizeError(err)})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "注册失败，请稍后重试"})
		return
	}

	h.authService.LogAudit(user.ID, "register", ExtractIP(r), r.UserAgent(), nil)

	// Send registration verification email if email is provided
	if req.Email != "" {
		go func() {
			_ = h.emailService.SendVerificationCode(req.Email, "email_register_verify")
		}()
	}

	// Automatically log the user in（使用用户名登录，兼容未填写选填邮箱的注册）
	deviceID := h.getOrSetDeviceID(w, r)
	loggedInUser, session, err := h.authService.Login(req.Username, req.Password, ExtractIP(r), r.UserAgent(), deviceID)
	if err != nil {
		// Log the error but return StatusCreated since user was registered
		resp := map[string]interface{}{
			"message": "注册成功",
			"user":    user,
		}
		if req.Email != "" {
			resp["email_verification_sent"] = true
		}
		writeJSON(w, http.StatusCreated, resp)
		return
	}

	// Generate JWT access token
	accessToken, err := h.tokenService.GenerateAccessToken(loggedInUser, session.TokenHash, "")
	if err != nil {
		writeJSON(w, http.StatusCreated, map[string]interface{}{
			"message": "注册成功",
			"user":    user,
		})
		return
	}

	// Set session cookie
	setSessionCookie(w, r, session.TokenHash, h.authService.GetSessionExpiry())

	h.authService.LogAudit(loggedInUser.ID, "login", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"auto_login": true,
	})

	resp := map[string]interface{}{
		"message":      "注册成功",
		"user":         loggedInUser,
		"access_token": accessToken,
		"session_id":   session.ID,
	}
	if req.Email != "" {
		resp["email_verification_sent"] = true
	}
	writeJSON(w, http.StatusCreated, resp)
}

// Login handles POST /api/auth/login.
func (h *AuthHandler) Login(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Email == "" || req.Password == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户名/邮箱和密码不能为空"})
		return
	}

	deviceID := h.getOrSetDeviceID(w, r)
	user, session, err := h.authService.Login(req.Email, req.Password, ExtractIP(r), r.UserAgent(), deviceID)
	if err != nil {
		var tfErr *service.TwoFactorError
		if errors.As(err, &tfErr) {
			h.authService.LogAudit(tfErr.UserID, "login", ExtractIP(r), r.UserAgent(), map[string]interface{}{
				"requires_2fa": true,
				"device_id":    deviceID,
			})
			if tfErr.Type == "setup" {
				writeJSON(w, http.StatusOK, map[string]interface{}{
					"requires_2fa_setup": true,
					"user_id":            tfErr.UserID,
					"temp_token":         tfErr.TempToken,
				})
			} else {
				writeJSON(w, http.StatusOK, map[string]interface{}{
					"requires_2fa": true,
					"user_id":      tfErr.UserID,
					"temp_token":   tfErr.TempToken,
				})
			}
			return
		}
		switch {
		case errors.Is(err, service.ErrUserNotFound), errors.Is(err, service.ErrInvalidPassword):
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户名或密码错误"})
		case errors.Is(err, service.ErrUserDisabled):
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "账号已被停用/禁用"})
		case errors.Is(err, service.ErrAccountLocked):
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "账号已被临时锁定，请15分钟后再试"})
		case errors.Is(err, service.ErrAccountPendingDeletion):
			// Generate recovery temp token
			tempToken := uuid.New().String()
			h256 := sha256.Sum256([]byte(tempToken))
			tokenHash := hex.EncodeToString(h256[:])
			expiry := time.Now().Add(10 * time.Minute)
			
			h.db.Model(&user).Updates(map[string]interface{}{
				"two_factor_temp_token":            tokenHash,
				"two_factor_temp_token_expires_at": &expiry,
			})

			writeJSON(w, http.StatusConflict, map[string]interface{}{
				"error":      "account_pending_deletion",
				"message":    "您的账号处于注销冷静期中，是否找回并撤销注销？",
				"user_id":    user.ID,
				"username":   user.Username,
				"temp_token": tempToken,
			})
		default:
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "登录失败，请稍后重试"})
		}
		return
	}

	// Generate JWT access token
	accessToken, err := h.tokenService.GenerateAccessToken(user, session.TokenHash, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	// Set session cookie (session.TokenHash holds the raw token temporarily)
	setSessionCookie(w, r, session.TokenHash, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "login", ExtractIP(r), r.UserAgent(), map[string]interface{}{"device_id": deviceID})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":      "登录成功",
		"user":         user,
		"access_token": accessToken,
		"session_id":   session.ID,
	})
}

// LoginWithCode handles POST /api/auth/login/code.
func (h *AuthHandler) LoginWithCode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Target string `json:"target"`
		Code   string `json:"code"`
		Type   string `json:"type"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Target == "" || req.Code == "" || req.Type == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "目标、验证码和类型参数均不能为空"})
		return
	}

	deviceID := h.getOrSetDeviceID(w, r)
	user, session, err := h.authService.LoginWithCode(req.Target, req.Code, req.Type, ExtractIP(r), r.UserAgent(), deviceID)
	if err != nil {
		var tfErr *service.TwoFactorError
		if errors.As(err, &tfErr) {
			h.authService.LogAudit(tfErr.UserID, "login_code", ExtractIP(r), r.UserAgent(), map[string]interface{}{
				"type":         req.Type,
				"requires_2fa": true,
				"device_id":    deviceID,
			})
			if tfErr.Type == "setup" {
				writeJSON(w, http.StatusOK, map[string]interface{}{
					"requires_2fa_setup": true,
					"user_id":            tfErr.UserID,
					"temp_token":         tfErr.TempToken,
				})
			} else {
				writeJSON(w, http.StatusOK, map[string]interface{}{
					"requires_2fa": true,
					"user_id":      tfErr.UserID,
					"temp_token":   tfErr.TempToken,
				})
			}
			return
		}
		if errors.Is(err, service.ErrInvalidCode) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "验证码无效或已过期"})
			return
		}
		if errors.Is(err, service.ErrUserDisabled) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "账号已被停用/禁用"})
			return
		}
		if errors.Is(err, service.ErrAccountPendingDeletion) {
			// Generate recovery temp token
			tempToken := uuid.New().String()
			h256 := sha256.Sum256([]byte(tempToken))
			tokenHash := hex.EncodeToString(h256[:])
			expiry := time.Now().Add(10 * time.Minute)
			
			h.db.Model(&user).Updates(map[string]interface{}{
				"two_factor_temp_token":            tokenHash,
				"two_factor_temp_token_expires_at": &expiry,
			})

			writeJSON(w, http.StatusConflict, map[string]interface{}{
				"error":      "account_pending_deletion",
				"message":    "您的账号处于注销冷静期中，是否找回并撤销注销？",
				"user_id":    user.ID,
				"username":   user.Username,
				"temp_token": tempToken,
			})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "登录失败，请稍后重试"})
		return
	}

	accessToken, err := h.tokenService.GenerateAccessToken(user, session.TokenHash, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	setSessionCookie(w, r, session.TokenHash, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "login_code", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"type":      req.Type,
		"device_id": deviceID,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":      "登录成功",
		"user":         user,
		"access_token": accessToken,
		"session_id":   session.ID,
	})
}

// SendCode handles POST /api/auth/send-code.
func (h *AuthHandler) SendCode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Target string `json:"target"`
		Type   string `json:"type"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Target == "" || req.Type == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "目标和类型参数均不能为空"})
		return
	}

	var err error
	switch {
	case strings.HasPrefix(req.Type, "email"):
		err = h.emailService.SendVerificationCode(req.Target, req.Type)
	case strings.HasPrefix(req.Type, "sms") || strings.HasPrefix(req.Type, "phone"):
		err = h.smsService.SendVerificationCode(req.Target, req.Type)
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "无效的验证码类型"})
		return
	}

	if err != nil {
		if strings.Contains(err.Error(), "频繁") {
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": sanitizeError(err)})
		} else {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": sanitizeError(err)})
		}
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "验证码已发送"})
}

// Logout handles GET/POST /api/auth/logout.
func (h *AuthHandler) Logout(w http.ResponseWriter, r *http.Request) {
	session := middleware.SessionFromContext(r.Context())
	user := middleware.UserFromContext(r.Context())

	if session != nil {
		h.tokenService.TriggerBackchannelLogout([]string{session.ID})
		h.authService.Logout(session.ID)
	}

	// Clear session cookie
	cookieSecure := true
	cookieSameSite := http.SameSiteNoneMode
	if isLocalhost(r) {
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

	if user != nil {
		var clientName string
		if r.Method == http.MethodGet {
			clientID := r.URL.Query().Get("client_id")
			if clientID != "" {
				var app database.Application
				if err := h.db.Where("client_id = ?", clientID).First(&app).Error; err == nil {
					clientName = app.Name
				}
			}
			if clientName == "" {
				postLogoutRedirectURI := r.URL.Query().Get("post_logout_redirect_uri")
				if postLogoutRedirectURI != "" {
					targetOrigin := getOrigin(postLogoutRedirectURI)
					if targetOrigin != "" {
						var apps []database.Application
						if err := h.db.Find(&apps).Error; err == nil {
							for _, app := range apps {
								var uris []string
								if err := json.Unmarshal([]byte(app.RedirectURIs), &uris); err == nil {
									for _, u := range uris {
										if getOrigin(u) == targetOrigin {
											clientName = app.Name
											break
										}
									}
								}
								if clientName != "" {
									break
								}
							}
						}
					}
				}
			}
		}

		var metadata map[string]interface{}
		if clientName != "" {
			metadata = map[string]interface{}{
				"client_name": clientName,
			}
		} else {
			metadata = map[string]interface{}{
				"client_name": "SSO 用户中心",
			}
		}
		h.authService.LogAudit(user.ID, "logout", ExtractIP(r), r.UserAgent(), metadata)
	}

	// For GET requests, support OIDC RP-Initiated Logout redirects
	if r.Method == http.MethodGet {
		postLogoutRedirectURI := r.URL.Query().Get("post_logout_redirect_uri")
		clientID := r.URL.Query().Get("client_id")

		if postLogoutRedirectURI != "" && h.validatePostLogoutRedirectURI(postLogoutRedirectURI, clientID) {
			http.Redirect(w, r, postLogoutRedirectURI, http.StatusFound)
			return
		}

		// Fallback to central SSO frontend URL
		frontendURL := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
		http.Redirect(w, r, frontendURL, http.StatusFound)
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "登出成功"})
}

// getOrigin extracts the origin (scheme + host) of a URI
func getOrigin(uriStr string) string {
	u, err := url.Parse(uriStr)
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%s://%s", u.Scheme, u.Host)
}

// validatePostLogoutRedirectURI checks if a post logout redirect URI is safe to redirect to
func (h *AuthHandler) validatePostLogoutRedirectURI(uri string, clientID string) bool {
	if uri == "" {
		return false
	}

	// localhost auto-trust removed for security - use registered redirect URIs instead

	targetOrigin := getOrigin(uri)
	if targetOrigin == "" {
		return false
	}

	// 2. If client_id is provided, check that specific application
	if clientID != "" {
		var app database.Application
		if err := h.db.Where("client_id = ?", clientID).First(&app).Error; err == nil {
			var uris []string
			if err := json.Unmarshal([]byte(app.RedirectURIs), &uris); err == nil {
				for _, u := range uris {
					if getOrigin(u) == targetOrigin {
						return true
					}
				}
			}
		}
	}

	// 3. Check all applications' redirect URIs as fallback
	var apps []database.Application
	if err := h.db.Find(&apps).Error; err == nil {
		for _, app := range apps {
			var uris []string
			if err := json.Unmarshal([]byte(app.RedirectURIs), &uris); err == nil {
				for _, u := range uris {
					if getOrigin(u) == targetOrigin {
						return true
					}
				}
			}
		}
	}

	return false
}

// Me handles GET /api/auth/me.
func (h *AuthHandler) Me(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	// Prepend frontend URL to relative avatar URLs for API clients
	frontendURL := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
	if frontendURL == "" {
		frontendURL = "http://localhost:3000"
	}
	frontendURL = strings.TrimSuffix(frontendURL, "/")

	userCopy := *user
	if userCopy.AvatarURL != "" && strings.HasPrefix(userCopy.AvatarURL, "/") {
		userCopy.AvatarURL = frontendURL + userCopy.AvatarURL
	}

	writeJSON(w, http.StatusOK, &userCopy)
}

// CheckUsername handles GET /api/auth/check-username.
func (h *AuthHandler) CheckUsername(w http.ResponseWriter, r *http.Request) {
	username := r.URL.Query().Get("username")
	if username == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户名不能为空"})
		return
	}

	if err := service.ValidateUsername(username); err != nil {
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"available": false,
			"message":   err.Error(),
		})
		return
	}

	available, err := h.authService.CheckUsernameAvailable(username)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "检查用户名失败"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"available": available,
	})
}

// CheckEmail handles GET /api/auth/check-email（小程序注册页邮箱实时可用性校验）。
func (h *AuthHandler) CheckEmail(w http.ResponseWriter, r *http.Request) {
	email := strings.TrimSpace(r.URL.Query().Get("email"))
	if email == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "邮箱不能为空"})
		return
	}

	if err := service.ValidateEmail(email); err != nil {
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"available": false,
			"message":   err.Error(),
		})
		return
	}

	available, err := h.authService.CheckEmailAvailable(email)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "检查邮箱失败"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"available": available,
	})
}

// RecoverAccount handles POST /api/auth/recover-account.
func (h *AuthHandler) RecoverAccount(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID    string `json:"user_id"`
		Password  string `json:"password"`
		TempToken string `json:"temp_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.UserID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户 ID 不能为空"})
		return
	}

	if req.Password == "" && req.TempToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "密码或临时凭证不能为空"})
		return
	}

	var user *database.User
	var session *database.Session
	var err error

	deviceID := h.getOrSetDeviceID(w, r)
	if req.TempToken != "" {
		user, session, err = h.authService.RecoverAccountWithToken(req.UserID, req.TempToken, ExtractIP(r), r.UserAgent(), deviceID)
	} else {
		user, session, err = h.authService.RecoverAccount(req.UserID, req.Password, ExtractIP(r), r.UserAgent(), deviceID)
	}

	if err != nil {
		switch {
		case errors.Is(err, service.ErrUserNotFound), errors.Is(err, service.ErrInvalidPassword):
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户名或密码错误"})
		default:
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": sanitizeError(err)})
		}
		return
	}

	// Generate JWT access token
	accessToken, err := h.tokenService.GenerateAccessToken(user, session.TokenHash, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	// Set session cookie
	setSessionCookie(w, r, session.TokenHash, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "recover_account", ExtractIP(r), r.UserAgent(), nil)

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":      "账号恢复成功",
		"user":         user,
		"access_token": accessToken,
		"session_id":   session.ID,
	})
}

// ForgotPassword handles POST /api/auth/forgot-password.
func (h *AuthHandler) ForgotPassword(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Email string `json:"email"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Email == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "邮箱不能为空"})
		return
	}

	rawToken, err := h.authService.ForgotPassword(req.Email)
	if err != nil {
		// Don't reveal internal errors, always return success message
		writeJSON(w, http.StatusOK, map[string]string{"message": "如果该邮箱已注册，您将收到一封密码重置邮件"})
		return
	}

	if rawToken != "" {
		// Send the reset email in background
		go func() {
			frontendURL := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
			_ = h.emailService.SendPasswordResetEmail(req.Email, rawToken, frontendURL)
		}()
	}

	// Always return success to prevent email enumeration
	writeJSON(w, http.StatusOK, map[string]string{"message": "如果该邮箱已注册，您将收到一封密码重置邮件"})
}

// InitForgotPassword handles POST /api/auth/forgot-password/init.
func (h *AuthHandler) InitForgotPassword(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Identifier string `json:"identifier"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Identifier == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "账号标识符不能为空"})
		return
	}

	deviceID := h.getOrSetDeviceID(w, r)
	userID, tempToken, methods, phone, email, err := h.authService.InitPasswordReset(req.Identifier, deviceID)
	if err != nil {
		// 返回虚假的成功响应，防止用户枚举
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"message": "如果该用户存在，已发送验证信息",
		})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"user_id":      userID,
		"temp_token":   tempToken,
		"methods":      methods,
		"masked_phone": MaskPhone(phone),
		"masked_email": MaskEmail(email),
	})
}

// SendForgotPasswordCode handles POST /api/auth/forgot-password/send-code.
func (h *AuthHandler) SendForgotPasswordCode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID    string `json:"user_id"`
		TempToken string `json:"temp_token"`
		Method    string `json:"method"` // "phone" | "email"
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.UserID == "" || req.TempToken == "" || req.Method == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}

	deviceID := h.getOrSetDeviceID(w, r)
	user, err := h.authService.VerifyPasswordResetTempToken(req.UserID, req.TempToken, deviceID)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": sanitizeError(err)})
		return
	}

	if req.Method == "phone" {
		if user.Phone == "" || !user.PhoneVerified {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户未绑定或验证手机号"})
			return
		}
		if err := h.smsService.SendVerificationCode(user.Phone, "reset_sms"); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}
	} else if req.Method == "email" {
		if user.Email == "" || !user.EmailVerified {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户未绑定或验证邮箱"})
			return
		}
		if err := h.emailService.SendVerificationCode(user.Email, "reset_email"); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}
	} else {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不支持的验证方式"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "验证码发送成功"})
}

// VerifyForgotPasswordCode handles POST /api/auth/forgot-password/verify.
func (h *AuthHandler) VerifyForgotPasswordCode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID    string `json:"user_id"`
		TempToken string `json:"temp_token"`
		Method    string `json:"method"`
		Code      string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.UserID == "" || req.TempToken == "" || req.Method == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}

	deviceID := h.getOrSetDeviceID(w, r)
	resetToken, err := h.authService.VerifyPasswordResetCode(req.UserID, req.TempToken, req.Method, req.Code, deviceID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"reset_token": resetToken,
	})
}

// ResetPassword handles POST /api/auth/reset-password.
func (h *AuthHandler) ResetPassword(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token       string `json:"token"`
		NewPassword string `json:"new_password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Token == "" || req.NewPassword == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "令牌和新密码不能为空"})
		return
	}

	// Validate password strength
	if msg := ValidatePasswordStrength(req.NewPassword); msg != "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": msg})
		return
	}

	deviceID := h.getOrSetDeviceID(w, r)
	if err := h.authService.ResetPassword(req.Token, req.NewPassword, deviceID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "密码重置成功"})
}

// ResetPasswordWithCode 处理 POST /api/auth/reset-password/code，要求同时校验账号归属与管理员生成的一次性重置码后重设密码。
func (h *AuthHandler) ResetPasswordWithCode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Identifier  string `json:"identifier"`
		Code        string `json:"code"`
		NewPassword string `json:"new_password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if strings.TrimSpace(req.Identifier) == "" || strings.TrimSpace(req.Code) == "" || req.NewPassword == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "账号信息、重置码和新密码不能为空"})
		return
	}

	if msg := ValidatePasswordStrength(req.NewPassword); msg != "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": msg})
		return
	}

	userID, err := h.authService.ResetPasswordWithAdminCode(req.Identifier, req.Code, req.NewPassword)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	h.authService.LogAudit(userID, "reset_password_by_admin_code", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"method": "admin_reset_code",
	})

	writeJSON(w, http.StatusOK, map[string]string{"message": "密码重置成功，请使用新密码登录"})
}

// Verify2FA handles POST /api/auth/2fa/verify.
func (h *AuthHandler) Verify2FA(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID    string `json:"user_id"`
		Code      string `json:"code"`
		TempToken string `json:"temp_token"`
		Method    string `json:"method"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.UserID == "" || req.Code == "" || req.TempToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}

	method := req.Method
	if method == "" {
		method = "totp"
	}

	deviceID := h.getOrSetDeviceID(w, r)
	user, session, err := h.authService.VerifyTwoFactorCode(req.UserID, method, req.Code, req.TempToken, ExtractIP(r), r.UserAgent(), deviceID)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": sanitizeError(err)})
		return
	}

	// Generate JWT access token
	accessToken, err := h.tokenService.GenerateAccessToken(user, session.TokenHash, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	// Set session cookie
	setSessionCookie(w, r, session.TokenHash, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "login_2fa", ExtractIP(r), r.UserAgent(), map[string]interface{}{"device_id": deviceID})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":      "登录成功",
		"user":         user,
		"access_token": accessToken,
		"session_id":   session.ID,
	})
}

// Init2FASetup handles POST /api/user/2fa/setup-init.
func (h *AuthHandler) Init2FASetup(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID       string `json:"user_id"`
		TempToken    string `json:"temp_token"`
		Password     string `json:"password"`
		VerifyMethod string `json:"verify_method"`
		VerifyCode   string `json:"verify_code"`
		VerifyToken  string `json:"verify_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil && err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	var userID string
	var tempToken string
	deviceID := h.getOrSetDeviceID(w, r)

	currentUser := middleware.UserFromContext(r.Context())
	if currentUser != nil {
		userID = currentUser.ID
		// 已登录用户进行敏感操作必须先验证身份
		if err := h.authService.VerifySecurityAction(userID, req.Password, req.VerifyMethod, req.VerifyCode, req.VerifyToken, deviceID); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "安全验证失败: " + sanitizeError(err)})
			return
		}
	} else {
		userID = req.UserID
		tempToken = req.TempToken
	}

	if userID == "" {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或请求参数不足"})
		return
	}

	secret, keyURI, backupCodes, err := h.authService.InitTwoFactorSetup(userID, tempToken, deviceID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"secret":       secret,
		"key_uri":      keyURI,
		"backup_codes": backupCodes,
	})
}

// Confirm2FASetup handles POST /api/user/2fa/setup-confirm.
func (h *AuthHandler) Confirm2FASetup(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Code      string `json:"code"`
		UserID    string `json:"user_id"`
		TempToken string `json:"temp_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	var userID string
	var tempToken string

	currentUser := middleware.UserFromContext(r.Context())
	if currentUser != nil {
		userID = currentUser.ID
	} else {
		userID = req.UserID
		tempToken = req.TempToken
	}

	if userID == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}

	deviceID := h.getOrSetDeviceID(w, r)
	session, err := h.authService.ConfirmTwoFactorSetup(userID, req.Code, tempToken, ExtractIP(r), r.UserAgent(), deviceID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	// Log audit trail
	h.authService.LogAudit(userID, "enable_2fa", ExtractIP(r), r.UserAgent(), nil)

	// If temp token was used, we logged in the user and created a session
	if session != nil {
		// Fetch full user record to return
		user, err := h.authService.GetUserByID(userID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取用户信息失败"})
			return
		}

		// Generate JWT access token
		accessToken, err := h.tokenService.GenerateAccessToken(user, session.TokenHash, "")
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
			return
		}

		// Set session cookie
		setSessionCookie(w, r, session.TokenHash, h.authService.GetSessionExpiry())

		writeJSON(w, http.StatusOK, map[string]interface{}{
			"message":      "两步验证已启用并登录成功",
			"user":         user,
			"access_token": accessToken,
			"session_id":   session.ID,
		})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "两步验证启用成功"})
}

// ConfirmPhone2FASetup handles POST /api/auth/2fa/setup-confirm/phone.
func (h *AuthHandler) ConfirmPhone2FASetup(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Phone     string `json:"phone"`
		Code      string `json:"code"`
		UserID    string `json:"user_id"`
		TempToken string `json:"temp_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	var userID string
	var tempToken string

	currentUser := middleware.UserFromContext(r.Context())
	if currentUser != nil {
		userID = currentUser.ID
	} else {
		userID = req.UserID
		tempToken = req.TempToken
	}

	if userID == "" || req.Phone == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}

	var user database.User
	err := h.db.First(&user, "id = ?", userID).Error
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户不存在"})
		return
	}

	// 1. 验证 temp_token
	if currentUser == nil {
		if tempToken == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "缺少临时验证凭证"})
			return
		}
		deviceID := h.getOrSetDeviceID(w, r)
		rawTempToken, validToken := h.authService.VerifyTokenWithDeviceID(tempToken, deviceID)
		if !validToken {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "安全验证环境已变更，请重新登录"})
			return
		}
		h256 := sha256.Sum256([]byte(rawTempToken))
		tokenHash := hex.EncodeToString(h256[:])
		if user.TwoFactorTempToken == "" || user.TwoFactorTempToken != tokenHash {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "无效的会话令牌"})
			return
		}
		if user.TwoFactorTempTokenExpiresAt == nil || time.Now().After(*user.TwoFactorTempTokenExpiresAt) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "会话令牌已过期，请重新登录"})
			return
		}
	}

	// 2. 校验验证码
	if err := h.smsService.VerifyCode(req.Phone, req.Code, "sms_bind_2fa"); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	// 3. 更新用户状态：绑定手机号，并开启两步验证
	now := time.Now()
	updates := map[string]interface{}{
		"phone": req.Phone,
		"phone_verified": true,
		"phone_bound_at": &now,
		"two_factor_enabled": true,
		"two_factor_temp_token": "",
		"two_factor_temp_token_expires_at": nil,
	}
	if err := h.db.Model(&user).Updates(updates).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "绑定失败：" + sanitizeError(err)})
		return
	}

	// 重新从数据库拉取最新的 user 状态，刷新内存中的对象以用于 Token 签发与前端返回
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取最新用户信息失败"})
		return
	}

	// 记录审计日志
	h.authService.LogAudit(userID, "bind_phone", ExtractIP(r), r.UserAgent(), map[string]interface{}{"phone": req.Phone})
	h.authService.LogAudit(userID, "enable_2fa", ExtractIP(r), r.UserAgent(), nil)

	// 4. 如果是登录过程，生成 Session 并设置 Cookie
	if currentUser == nil {
		deviceID := h.getOrSetDeviceID(w, r)
		session, err := h.authService.CreateSession(userID, ExtractIP(r), r.UserAgent(), deviceID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建会话失败"})
			return
		}

		accessToken, err := h.tokenService.GenerateAccessToken(&user, session.TokenHash, "")
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
			return
		}

		setSessionCookie(w, r, session.TokenHash, h.authService.GetSessionExpiry())

		writeJSON(w, http.StatusOK, map[string]interface{}{
			"message": "手机绑定成功并登录成功",
			"user": user,
			"access_token": accessToken,
			"session_id": session.ID,
		})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "手机绑定及两步验证启用成功"})
}

// ConfirmEmail2FASetup handles POST /api/auth/2fa/setup-confirm/email.
func (h *AuthHandler) ConfirmEmail2FASetup(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Email     string `json:"email"`
		Code      string `json:"code"`
		UserID    string `json:"user_id"`
		TempToken string `json:"temp_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	var userID string
	var tempToken string

	currentUser := middleware.UserFromContext(r.Context())
	if currentUser != nil {
		userID = currentUser.ID
	} else {
		userID = req.UserID
		tempToken = req.TempToken
	}

	if userID == "" || req.Email == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}

	var user database.User
	err := h.db.First(&user, "id = ?", userID).Error
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户不存在"})
		return
	}

	// 1. 验证 temp_token
	if currentUser == nil {
		if tempToken == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "缺少临时验证凭证"})
			return
		}
		deviceID := h.getOrSetDeviceID(w, r)
		rawTempToken, validToken := h.authService.VerifyTokenWithDeviceID(tempToken, deviceID)
		if !validToken {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "安全验证环境已变更，请重新登录"})
			return
		}
		h256 := sha256.Sum256([]byte(rawTempToken))
		tokenHash := hex.EncodeToString(h256[:])
		if user.TwoFactorTempToken == "" || user.TwoFactorTempToken != tokenHash {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "无效的会话令牌"})
			return
		}
		if user.TwoFactorTempTokenExpiresAt == nil || time.Now().After(*user.TwoFactorTempTokenExpiresAt) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "会话令牌已过期，请重新登录"})
			return
		}
	}

	// 2. 校验验证码
	if err := h.emailService.VerifyCode(req.Email, req.Code, "email_bind_2fa"); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	// 3. 更新用户状态：绑定邮箱，并开启两步验证
	now := time.Now()
	updates := map[string]interface{}{
		"email": req.Email,
		"email_verified": true,
		"email_bound_at": &now,
		"two_factor_enabled": true,
		"two_factor_temp_token": "",
		"two_factor_temp_token_expires_at": nil,
	}
	if err := h.db.Model(&user).Updates(updates).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "绑定失败：" + sanitizeError(err)})
		return
	}

	// 重新从数据库拉取最新的 user 状态，刷新内存中的对象以用于 Token 签发与前端返回
	if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取最新用户信息失败"})
		return
	}

	// 记录审计日志
	h.authService.LogAudit(userID, "bind_email", ExtractIP(r), r.UserAgent(), map[string]interface{}{"email": req.Email})
	h.authService.LogAudit(userID, "enable_2fa", ExtractIP(r), r.UserAgent(), nil)

	// 4. 如果是登录过程，生成 Session 并设置 Cookie
	if currentUser == nil {
		deviceID := h.getOrSetDeviceID(w, r)
		session, err := h.authService.CreateSession(userID, ExtractIP(r), r.UserAgent(), deviceID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建会话失败"})
			return
		}

		accessToken, err := h.tokenService.GenerateAccessToken(&user, session.TokenHash, "")
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
			return
		}

		setSessionCookie(w, r, session.TokenHash, h.authService.GetSessionExpiry())

		writeJSON(w, http.StatusOK, map[string]interface{}{
			"message": "邮箱绑定成功并登录成功",
			"user": user,
			"access_token": accessToken,
			"session_id": session.ID,
		})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "邮箱绑定及两步验证启用成功"})
}

// Disable2FA handles POST /api/user/2fa/disable.
func (h *AuthHandler) Disable2FA(w http.ResponseWriter, r *http.Request) {
	currentUser := middleware.UserFromContext(r.Context())
	if currentUser == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}

	var req struct {
		Method      string `json:"method"`
		Code        string `json:"code"`
		Password    string `json:"password"`
		VerifyToken string `json:"verify_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.VerifyToken == "" && (req.Method == "" || req.Code == "") {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证方式和验证码不能为空"})
		return
	}

	deviceID := h.getOrSetDeviceID(w, r)
	// Verify password and 2FA credentials or verify_token
	if err := h.authService.VerifySecurityAction(currentUser.ID, req.Password, req.Method, req.Code, req.VerifyToken, deviceID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "安全验证失败: " + sanitizeError(err)})
		return
	}

	err := h.authService.DirectDisableTwoFactor(currentUser.ID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	h.authService.LogAudit(currentUser.ID, "disable_2fa", ExtractIP(r), r.UserAgent(), nil)

	writeJSON(w, http.StatusOK, map[string]string{"message": "两步验证禁用成功"})
}

// Get2FAMethods handles GET /api/auth/2fa/methods.
func (h *AuthHandler) Get2FAMethods(w http.ResponseWriter, r *http.Request) {
	var user database.User
	currentUser := middleware.UserFromContext(r.Context())

	if currentUser != nil {
		err := h.db.First(&user, "id = ?", currentUser.ID).Error
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户不存在"})
			return
		}
	} else {
		userID := r.URL.Query().Get("user_id")
		tempToken := r.URL.Query().Get("temp_token")

		if userID == "" || tempToken == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
			return
		}

		deviceID := h.getOrSetDeviceID(w, r)
		rawTempToken, validToken := h.authService.VerifyTokenWithDeviceID(tempToken, deviceID)
		if !validToken {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "安全验证环境已变更，请重新登录"})
			return
		}

		h256 := sha256.Sum256([]byte(rawTempToken))
		tokenHash := hex.EncodeToString(h256[:])

		log.Printf("[DEBUG] Get2FAMethods: userID=%s, tempToken=%s, deviceID=%s, rawTempToken=%s, validToken=%t, tokenHash=%s", userID, tempToken, deviceID, rawTempToken, validToken, tokenHash)

		err := h.db.First(&user, "id = ? AND two_factor_temp_token = ?", userID, tokenHash).Error
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "无效的会话令牌"})
			return
		}
		if user.TwoFactorTempTokenExpiresAt == nil || time.Now().After(*user.TwoFactorTempTokenExpiresAt) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "会话令牌已过期，请重新登录"})
			return
		}
	}

	var methods []string
	if user.TwoFactorSecret != "" {
		methods = append(methods, "totp")
	}
	if user.Phone != "" && user.PhoneVerified {
		methods = append(methods, "phone")
	}
	if user.Email != "" && user.EmailVerified {
		methods = append(methods, "email")
	}

	var pkCount int64
	h.db.Model(&database.UserPasskey{}).Where("user_id = ?", user.ID).Count(&pkCount)
	hasPasskey := pkCount > 0

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"methods":      methods,
		"masked_phone": MaskPhone(user.Phone),
		"masked_email": MaskEmail(user.Email),
		"has_passkey":  hasPasskey,
	})
}

// Send2FACode handles POST /api/auth/2fa/send-code.
func (h *AuthHandler) Send2FACode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID    string `json:"user_id"`
		TempToken string `json:"temp_token"`
		Method    string `json:"method"` // "phone" | "email"
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Method == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证方式不能为空"})
		return
	}

	var user database.User
	currentUser := middleware.UserFromContext(r.Context())

	if currentUser != nil {
		err := h.db.First(&user, "id = ?", currentUser.ID).Error
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户不存在"})
			return
		}
	} else {
		if req.UserID == "" || req.TempToken == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
			return
		}

		deviceID := h.getOrSetDeviceID(w, r)
		rawTempToken, validToken := h.authService.VerifyTokenWithDeviceID(req.TempToken, deviceID)
		if !validToken {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "安全验证环境已变更，请重新登录"})
			return
		}

		h256 := sha256.Sum256([]byte(rawTempToken))
		tokenHash := hex.EncodeToString(h256[:])
		err := h.db.First(&user, "id = ? AND two_factor_temp_token = ?", req.UserID, tokenHash).Error
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "无效的会话令牌"})
			return
		}
		if user.TwoFactorTempTokenExpiresAt == nil || time.Now().After(*user.TwoFactorTempTokenExpiresAt) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "会话令牌已过期，请重新登录"})
			return
		}
	}

	if req.Method == "phone" {
		if user.Phone == "" || !user.PhoneVerified {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户未绑定或验证手机号"})
			return
		}
		if err := h.smsService.SendVerificationCode(user.Phone, "2fa_sms"); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}
	} else if req.Method == "email" {
		if user.Email == "" || !user.EmailVerified {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户未绑定或验证邮箱"})
			return
		}
		if err := h.emailService.SendVerificationCode(user.Email, "2fa_email"); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}
	} else {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不支持的验证方式"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "验证码发送成功"})
}

// Enable2FA handles POST /api/user/2fa/enable.
func (h *AuthHandler) Enable2FA(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID    string `json:"user_id"`
		TempToken string `json:"temp_token"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	var userID string
	var tempToken string

	currentUser := middleware.UserFromContext(r.Context())
	if currentUser != nil {
		userID = currentUser.ID
	} else {
		userID = req.UserID
		tempToken = req.TempToken
	}

	if userID == "" {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或参数不足"})
		return
	}

	// Fetch user
	var user database.User
	if tempToken != "" {
		deviceID := h.getOrSetDeviceID(w, r)
		rawTempToken, validToken := h.authService.VerifyTokenWithDeviceID(tempToken, deviceID)
		if !validToken {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "安全验证环境已变更，请重新登录"})
			return
		}
		h256 := sha256.Sum256([]byte(rawTempToken))
		tokenHash := hex.EncodeToString(h256[:])
		if err := h.db.First(&user, "id = ? AND two_factor_temp_token = ?", userID, tokenHash).Error; err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "无效的会话令牌"})
			return
		}
	} else {
		if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户不存在"})
			return
		}
	}

	// Verify that user has at least one valid factor (TOTP, PhoneVerified, or EmailVerified)
	if user.TwoFactorSecret == "" && (!user.PhoneVerified || user.Phone == "") && (!user.EmailVerified || user.Email == "") {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "必须绑定验证器、手机号或邮箱，才能启用两步验证"})
		return
	}

	// Enable 2FA
	user.TwoFactorEnabled = true
	user.TwoFactorTempToken = ""
	user.TwoFactorTempTokenExpiresAt = nil
	if err := h.db.Save(&user).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "保存失败，请稍后重试"})
		return
	}

	h.authService.LogAudit(user.ID, "enable_2fa", ExtractIP(r), r.UserAgent(), nil)

	// If tempToken was used, create session and log in the user
	if tempToken != "" {
		deviceID := h.getOrSetDeviceID(w, r)
		session, err := h.authService.CreateSession(user.ID, ExtractIP(r), r.UserAgent(), deviceID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话创建失败"})
			return
		}
		accessToken, err := h.tokenService.GenerateAccessToken(&user, session.TokenHash, "")
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Token 生成失败"})
			return
		}
		setSessionCookie(w, r, session.TokenHash, h.authService.GetSessionExpiry())
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"message":      "两步验证已启用并登录成功",
			"user":         user,
			"access_token": accessToken,
			"session_id":   session.ID,
		})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "两步验证开启成功"})
}

