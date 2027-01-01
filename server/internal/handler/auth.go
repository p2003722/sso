package handler

import (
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
	authService      *service.AuthService
	tokenService     *service.TokenService
	emailService     *service.EmailService
	smsService       *service.SMSService
	turnstileService *service.TurnstileService
	db               *gorm.DB
	cfg              *config.Config
}

// SetTurnstileService 注入 Cloudflare Turnstile 人机验证服务。
func (h *AuthHandler) SetTurnstileService(ts *service.TurnstileService) {
	h.turnstileService = ts
}

// GetCaptchaConfig 处理 GET /api/auth/captcha-config，返回前端所需的非敏感人机验证配置。
func (h *AuthHandler) GetCaptchaConfig(w http.ResponseWriter, r *http.Request) {
	if h.turnstileService == nil {
		writeJSON(w, http.StatusOK, service.PublicTurnstileConfig{
			Enabled:    false,
			Mode:       service.TurnstileModeOff,
			Appearance: service.TurnstileAppearanceInteractionOnly,
		})
		return
	}
	writeJSON(w, http.StatusOK, h.turnstileService.GetPublicConfig())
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
		Email          string `json:"email"`
		Password       string `json:"password"`
		Username       string `json:"username"`
		DisplayName    string `json:"display_name"`
		AvatarData     string `json:"avatar_data"`
		Redirect       string `json:"redirect"`
		TurnstileToken string `json:"turnstile_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if h.turnstileService != nil {
		if err := h.turnstileService.Verify(r.Context(), req.TurnstileToken, "register", ExtractIP(r)); err != nil {
			writeJSON(w, http.StatusForbidden, map[string]string{
				"error": err.Error(),
				"code":  "CAPTCHA_REQUIRED",
			})
			return
		}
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

	// Send registration verification email if email is provided and SMTP is configured
	emailVerificationSent := req.Email != "" && h.emailService.IsConfigured()
	if emailVerificationSent {
		go func() {
			if err := h.emailService.SendVerificationCode(req.Email, "email_register_verify"); err != nil {
				log.Printf("[EMAIL] 注册验证邮件异步发送失败: %v", err)
			}
		}()
	}

	// Automatically log the user in（使用用户名登录，兼容未填写选填邮箱的注册）
	deviceID := h.getOrSetDeviceID(w, r)
	app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, req.Redirect)
	sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
	loggedInUser, session, err := h.authService.Login(req.Username, req.Password, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
	if err != nil {
		// Log the error but return StatusCreated since user was registered
		resp := map[string]interface{}{
			"message": "注册成功",
			"user":    user,
		}
		if req.Email != "" {
			resp["email_verification_sent"] = emailVerificationSent
		}
		writeJSON(w, http.StatusCreated, resp)
		return
	}

	// Generate JWT access token
	accessToken, err := h.tokenService.GenerateAccessToken(loggedInUser, session.ID, "")
	if err != nil {
		writeJSON(w, http.StatusCreated, map[string]interface{}{
			"message": "注册成功",
			"user":    user,
		})
		return
	}

	// 按会话类型分流写入 Cookie（独立应用授权流绝不覆写 sso_session）
	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	h.authService.LogAudit(loggedInUser.ID, "login", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"auto_login":   true,
		"session_type": session.SessionType,
	})

	resp := map[string]interface{}{
		"message":       "注册成功",
		"user":          loggedInUser,
		"access_token":  accessToken,
		"session_id":    session.ID,
		"app_auth_flow": isAppFlow,
	}
	if req.Email != "" {
		resp["email_verification_sent"] = emailVerificationSent
	}
	writeJSON(w, http.StatusCreated, resp)
}

func (h *AuthHandler) enforceAuthTiming(r *http.Request, startedAt time.Time) {
	if h.authService == nil {
		return
	}
	h.authService.EnforceAuthTiming(r.Context(), startedAt)
}

func maskIdentifierHint(raw string) string {
	val := strings.TrimSpace(raw)
	if val == "" {
		return ""
	}
	if strings.Contains(val, "@") {
		return MaskEmail(val)
	}
	allDigits := true
	for i := 0; i < len(val); i++ {
		c := val[i]
		if c < '0' || c > '9' {
			if !(i == 0 && c == '+') {
				allDigits = false
				break
			}
		}
	}
	if allDigits && len(val) >= 7 {
		return MaskPhone(val)
	}
	runes := []rune(val)
	if len(runes) <= 1 {
		return "*"
	}
	return string(runes[0]) + "***"
}

// Login handles POST /api/auth/login.
func (h *AuthHandler) Login(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Email          string `json:"email"`
		Password       string `json:"password"`
		Redirect       string `json:"redirect"`
		TurnstileToken string `json:"turnstile_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Email == "" || req.Password == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户名/邮箱和密码不能为空"})
		return
	}

	startedAt := time.Now()
	defer h.enforceAuthTiming(r, startedAt)

	clientIP := ExtractIP(r)
	if h.turnstileService != nil && h.turnstileService.IsRequiredForLogin(req.Email, clientIP) {
		if err := h.turnstileService.Verify(r.Context(), req.TurnstileToken, "login", clientIP); err != nil {
			writeJSON(w, http.StatusForbidden, map[string]interface{}{
				"error":            err.Error(),
				"code":             "CAPTCHA_REQUIRED",
				"captcha_required": true,
			})
			return
		}
	}

	deviceID := h.getOrSetDeviceID(w, r)
	app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, req.Redirect)
	sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
	user, session, err := h.authService.Login(req.Email, req.Password, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
	if err != nil {
		var tfErr *service.TwoFactorError
		if errors.As(err, &tfErr) {
			meta := map[string]interface{}{
				"requires_2fa": true,
				"device_id":    deviceID,
			}
			if tfErr.Reason != "" {
				meta["step_up_reason"] = tfErr.Reason
			}
			h.authService.LogAudit(tfErr.UserID, "login", ExtractIP(r), r.UserAgent(), meta)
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
		auditUserID := ""
		if user != nil {
			auditUserID = user.ID
		}
		switch {
		case errors.Is(err, service.ErrIPTemporarilyBlocked):
			h.authService.LogAudit("", "login_failed", ExtractIP(r), r.UserAgent(), map[string]interface{}{
				"reason":          "ip_temporarily_blocked",
				"device_id":       deviceID,
				"identifier_hint": maskIdentifierHint(req.Email),
			})
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": service.ErrIPTemporarilyBlocked.Error()})
		case errors.Is(err, service.ErrUserNotFound), errors.Is(err, service.ErrInvalidPassword):
			h.authService.LogAudit(auditUserID, "login_failed", clientIP, r.UserAgent(), map[string]interface{}{
				"reason":          "invalid_credentials",
				"device_id":       deviceID,
				"identifier_hint": maskIdentifierHint(req.Email),
			})
			nextCaptchaReq := h.turnstileService != nil && h.turnstileService.IsRequiredForLogin(req.Email, clientIP)
			writeJSON(w, http.StatusUnauthorized, map[string]interface{}{
				"error":            "用户名或密码错误",
				"captcha_required": nextCaptchaReq,
			})
		case errors.Is(err, service.ErrUserDisabled):
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "账号已被停用/禁用"})
		case errors.Is(err, service.ErrAccountLocked):
			h.authService.LogAudit(auditUserID, "login_failed", ExtractIP(r), r.UserAgent(), map[string]interface{}{
				"reason":          "account_locked",
				"device_id":       deviceID,
				"identifier_hint": maskIdentifierHint(req.Email),
			})
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "账号已被临时锁定，请15分钟后再试"})
		case errors.Is(err, service.ErrAccountPendingDeletion):
			// Generate recovery temp token bound to device & recover purpose
			tempToken, tErr := h.authService.GenerateRecoveryTempToken(user, deviceID)
			if tErr != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "生成恢复凭证失败，请稍后重试"})
				return
			}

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
	accessToken, err := h.tokenService.GenerateAccessToken(user, session.ID, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	// 按会话类型分流写入 Cookie（独立应用授权流绝不覆写 sso_session）
	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "login", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"device_id":    deviceID,
		"session_type": session.SessionType,
		"client_id":    session.ClientID,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":       "登录成功",
		"user":          user,
		"access_token":  accessToken,
		"session_id":    session.ID,
		"app_auth_flow": isAppFlow,
	})
}

// validateLoginCodeTarget 校验登录场景（sms_login / email_login）的完整目标手机号或邮箱：
// 1. 若已传入 identifier（两步登录已锁定账号），先按 identifier 查出当前账号再比对完整目标，
//    避免先查全局 target 而向未登录访客泄露任意邮箱/手机号是否已被其他账号绑定；
// 2. 若未传入 identifier，保持原有按 target 查询用户的向后兼容校验。
func (h *AuthHandler) validateLoginCodeTarget(target, codeType, identifier string) (int, string) {
	target = strings.TrimSpace(target)
	identifier = strings.TrimSpace(identifier)

	if codeType != "sms_login" && codeType != "email_login" {
		return 0, ""
	}

	if identifier != "" {
		var identifiedUser database.User
		err := h.db.Where("LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?) OR phone = ?", identifier, identifier, identifier).First(&identifiedUser).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return http.StatusBadRequest, "找不到您的账号"
		}
		if err != nil {
			return http.StatusInternalServerError, "查询账号失败"
		}
		if !identifiedUser.IsActive {
			return http.StatusForbidden, "该账号已被停用，请联系管理员"
		}
		if codeType == "email_login" {
			boundEmail := strings.TrimSpace(identifiedUser.Email)
			if boundEmail == "" {
				return http.StatusBadRequest, "当前账号未绑定邮箱"
			}
			if !strings.EqualFold(target, boundEmail) {
				return http.StatusBadRequest, "该邮箱与当前账号绑定的邮箱不一致"
			}
			return 0, ""
		}
		boundPhone := strings.TrimSpace(identifiedUser.Phone)
		if boundPhone == "" {
			return http.StatusBadRequest, "当前账号未绑定手机号"
		}
		if target != boundPhone {
			return http.StatusBadRequest, "该手机号与当前账号绑定的手机号不一致"
		}
		return 0, ""
	}

	var targetUser database.User
	var label string
	var err error

	switch codeType {
	case "sms_login":
		label = "手机号"
		err = h.db.Where("phone = ?", target).First(&targetUser).Error
	case "email_login":
		label = "邮箱"
		err = h.db.Where("LOWER(email) = LOWER(?)", target).First(&targetUser).Error
	}

	if errors.Is(err, gorm.ErrRecordNotFound) {
		return http.StatusBadRequest, "该" + label + "未绑定任何账号"
	}
	if err != nil {
		return http.StatusInternalServerError, "查询账号失败"
	}
	if !targetUser.IsActive {
		return http.StatusForbidden, "该账号已被停用，请联系管理员"
	}

	return 0, ""
}

// LoginWithCode handles POST /api/auth/login/code.
func (h *AuthHandler) LoginWithCode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Target     string `json:"target"`
		Code       string `json:"code"`
		Type       string `json:"type"`
		Redirect   string `json:"redirect"`
		Identifier string `json:"identifier"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	req.Target = strings.TrimSpace(req.Target)
	req.Code = strings.TrimSpace(req.Code)
	req.Type = strings.TrimSpace(req.Type)
	req.Identifier = strings.TrimSpace(req.Identifier)

	if req.Target == "" || req.Code == "" || req.Type == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "目标、验证码和类型参数均不能为空"})
		return
	}

	startedAt := time.Now()
	defer h.enforceAuthTiming(r, startedAt)

	if status, errMsg := h.validateLoginCodeTarget(req.Target, req.Type, req.Identifier); status != 0 {
		writeJSON(w, status, map[string]string{"error": errMsg})
		return
	}

	deviceID := h.getOrSetDeviceID(w, r)
	app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, req.Redirect)
	sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
	user, session, err := h.authService.LoginWithCode(req.Target, req.Code, req.Type, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
	if err != nil {
		var tfErr *service.TwoFactorError
		if errors.As(err, &tfErr) {
			meta := map[string]interface{}{
				"type":         req.Type,
				"requires_2fa": true,
				"device_id":    deviceID,
			}
			if tfErr.Reason != "" {
				meta["step_up_reason"] = tfErr.Reason
			}
			h.authService.LogAudit(tfErr.UserID, "login_code", ExtractIP(r), r.UserAgent(), meta)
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
		if errors.Is(err, service.ErrIPTemporarilyBlocked) {
			h.authService.LogAudit("", "login_failed", ExtractIP(r), r.UserAgent(), map[string]interface{}{
				"reason":          "ip_temporarily_blocked",
				"method":          req.Type,
				"device_id":       deviceID,
				"identifier_hint": maskIdentifierHint(req.Target),
			})
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": service.ErrIPTemporarilyBlocked.Error()})
			return
		}
		if errors.Is(err, service.ErrInvalidCode) {
			h.authService.LogAudit("", "login_failed", ExtractIP(r), r.UserAgent(), map[string]interface{}{
				"reason":          "invalid_code",
				"method":          req.Type,
				"device_id":       deviceID,
				"identifier_hint": maskIdentifierHint(req.Target),
			})
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "验证码无效或已过期"})
			return
		}
		if errors.Is(err, service.ErrUserDisabled) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "账号已被停用/禁用"})
			return
		}
		if errors.Is(err, service.ErrAccountPendingDeletion) {
			// Generate recovery temp token bound to device & recover purpose
			tempToken, tErr := h.authService.GenerateRecoveryTempToken(user, deviceID)
			if tErr != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "生成恢复凭证失败，请稍后重试"})
				return
			}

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

	accessToken, err := h.tokenService.GenerateAccessToken(user, session.ID, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "login_code", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"type":         req.Type,
		"device_id":    deviceID,
		"session_type": session.SessionType,
		"client_id":    session.ClientID,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":       "登录成功",
		"user":          user,
		"access_token":  accessToken,
		"session_id":    session.ID,
		"app_auth_flow": isAppFlow,
	})
}

func writeSendCodeError(w http.ResponseWriter, err error) {
	msg := sanitizeError(err)
	switch {
	case errors.Is(err, service.ErrSMSNotConfigured), errors.Is(err, service.ErrEmailNotConfigured):
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": msg})
	case strings.Contains(err.Error(), "频繁"):
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": msg})
	case errors.Is(err, service.ErrInvalidEmailTarget),
		strings.Contains(err.Error(), "格式"),
		strings.Contains(err.Error(), "无效"),
		strings.Contains(err.Error(), "未绑定"),
		strings.Contains(err.Error(), "未满"):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": msg})
	default:
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": msg})
	}
}

// SendCode handles POST /api/auth/send-code.
func (h *AuthHandler) SendCode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Target         string `json:"target"`
		Type           string `json:"type"`
		Identifier     string `json:"identifier"`
		TurnstileToken string `json:"turnstile_token"`
		UserID         string `json:"user_id"`
		TempToken      string `json:"temp_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	req.Target = strings.TrimSpace(req.Target)
	req.Type = strings.TrimSpace(req.Type)
	req.Identifier = strings.TrimSpace(req.Identifier)
	req.UserID = strings.TrimSpace(req.UserID)
	req.TempToken = strings.TrimSpace(req.TempToken)

	if req.Target == "" || req.Type == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "目标和类型参数均不能为空"})
		return
	}

	// 允许强制 2FA 初始化流程凭合法未过期的 setup 专用 user_id + temp_token 发送绑定验证码
	isBind2FAWithTempToken := (req.Type == "sms_bind_2fa" || req.Type == "email_bind_2fa") && req.TempToken != ""
	if isBind2FAWithTempToken {
		deviceID := h.getOrSetDeviceID(w, r)
		verifiedUser, status, errMsg := h.verifyTempTokenFor2FAWithPurposes(req.UserID, req.TempToken, deviceID, service.TempTokenPurposeSetup)
		if status != 0 {
			writeJSON(w, status, map[string]string{"error": errMsg})
			return
		}
		if (verifiedUser.PhoneVerified && verifiedUser.Phone != "") || (verifiedUser.EmailVerified && verifiedUser.Email != "") || verifiedUser.TwoFactorSecret != "" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "当前账号已绑定验证方式，请使用原验证方式完成两步验证"})
			return
		}
	} else if middleware.UserFromContext(r.Context()) == nil {
		// 未登录态仅允许发送登录验证码并强制校验 Turnstile，封堵借绑定/注销类型盗刷陌生手机号的漏洞
		if req.Type != "sms_login" && req.Type != "email_login" {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "请先登录后再执行此操作"})
			return
		}
		if h.turnstileService != nil {
			if err := h.turnstileService.Verify(r.Context(), req.TurnstileToken, "send_code", ExtractIP(r)); err != nil {
				writeJSON(w, http.StatusForbidden, map[string]string{
					"error": err.Error(),
					"code":  "CAPTCHA_REQUIRED",
				})
				return
			}
		}
	}

	if status, errMsg := h.validateLoginCodeTarget(req.Target, req.Type, req.Identifier); status != 0 {
		writeJSON(w, status, map[string]string{"error": errMsg})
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
		writeSendCodeError(w, err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "验证码已发送"})
}

// Logout handles GET/POST /api/auth/logout（兼容 OIDC RP-Initiated Logout 与应用级独立会话精准登出）。
func (h *AuthHandler) Logout(w http.ResponseWriter, r *http.Request) {
	session := middleware.SessionFromContext(r.Context())
	user := middleware.UserFromContext(r.Context())

	// 跨站防护：对于非 Bearer 调用且无有效 id_token_hint 的请求，防止 <img src="/api/auth/logout"> 或跨站表单静默踢掉全局会话
	hasBearer := strings.HasPrefix(strings.ToLower(strings.TrimSpace(r.Header.Get("Authorization"))), "bearer ")
	hasIDTokenHintParam := strings.TrimSpace(r.URL.Query().Get("id_token_hint")) != ""
	secFetchSite := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")))
	secFetchMode := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Mode")))
	if !hasBearer && !hasIDTokenHintParam {
		if r.Method == http.MethodPost {
			if secFetchSite == "cross-site" {
				writeJSON(w, http.StatusForbidden, map[string]string{"code": "CSRF_BLOCKED", "error": "检测到跨站登出请求，已拒绝"})
				return
			}
			if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
				fe := strings.TrimRight(strings.ToLower(database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)), "/")
				norm := strings.TrimRight(strings.ToLower(origin), "/")
				reqHost := strings.ToLower(strings.TrimSpace(r.Host))
				if norm != fe && norm != "https://"+reqHost && norm != "http://"+reqHost {
					writeJSON(w, http.StatusForbidden, map[string]string{"code": "CSRF_BLOCKED", "error": "跨站来源校验未通过，已拒绝"})
					return
				}
			}
		} else if r.Method == http.MethodGet && (secFetchSite == "cross-site" || (secFetchMode != "" && secFetchMode != "navigate")) {
			fe := strings.TrimRight(database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL), "/")
			if fe == "" {
				fe = "/"
			}
			http.Redirect(w, r, fe+"/home", http.StatusFound)
			return
		}
	}

	// 统一从 query、form 或 JSON 中读取可选登出参数（空 body POST 保持兼容）
	idTokenHint := strings.TrimSpace(r.URL.Query().Get("id_token_hint"))
	clientID := strings.TrimSpace(r.URL.Query().Get("client_id"))
	sessionScope := strings.TrimSpace(r.URL.Query().Get("session_scope"))
	if sessionScope == "" {
		sessionScope = strings.TrimSpace(r.URL.Query().Get("client_type"))
	}
	targetSID := strings.TrimSpace(r.URL.Query().Get("sid"))
	postLogoutRedirectURI := strings.TrimSpace(r.URL.Query().Get("post_logout_redirect_uri"))
	state := strings.TrimSpace(r.URL.Query().Get("state"))

	if r.Method == http.MethodPost {
		ct := strings.ToLower(r.Header.Get("Content-Type"))
		if strings.Contains(ct, "application/json") && r.Body != nil {
			var body struct {
				IDTokenHint           string `json:"id_token_hint"`
				ClientID              string `json:"client_id"`
				SessionScope          string `json:"session_scope"`
				ClientType            string `json:"client_type"`
				SID                   string `json:"sid"`
				PostLogoutRedirectURI string `json:"post_logout_redirect_uri"`
				State                 string `json:"state"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err == nil {
				if idTokenHint == "" {
					idTokenHint = strings.TrimSpace(body.IDTokenHint)
				}
				if clientID == "" {
					clientID = strings.TrimSpace(body.ClientID)
				}
				if sessionScope == "" {
					sessionScope = strings.TrimSpace(body.SessionScope)
				}
				if sessionScope == "" {
					sessionScope = strings.TrimSpace(body.ClientType)
				}
				if targetSID == "" {
					targetSID = strings.TrimSpace(body.SID)
				}
				if postLogoutRedirectURI == "" {
					postLogoutRedirectURI = strings.TrimSpace(body.PostLogoutRedirectURI)
				}
				if state == "" {
					state = strings.TrimSpace(body.State)
				}
			}
		} else if strings.Contains(ct, "application/x-www-form-urlencoded") || strings.Contains(ct, "multipart/form-data") {
			if err := r.ParseForm(); err == nil {
				if idTokenHint == "" {
					idTokenHint = strings.TrimSpace(r.FormValue("id_token_hint"))
				}
				if clientID == "" {
					clientID = strings.TrimSpace(r.FormValue("client_id"))
				}
				if sessionScope == "" {
					sessionScope = strings.TrimSpace(r.FormValue("session_scope"))
				}
				if sessionScope == "" {
					sessionScope = strings.TrimSpace(r.FormValue("client_type"))
				}
				if targetSID == "" {
					targetSID = strings.TrimSpace(r.FormValue("sid"))
				}
				if postLogoutRedirectURI == "" {
					postLogoutRedirectURI = strings.TrimSpace(r.FormValue("post_logout_redirect_uri"))
				}
				if state == "" {
					state = strings.TrimSpace(r.FormValue("state"))
				}
			}
		}
	}

	auditUserID := ""
	if user != nil {
		auditUserID = user.ID
	}
	auditSessionType := service.SessionTypePortal
	auditClientID := clientID
	revokedSessionIDs := []string{}
	clearPortalCookie := false
	handledTargetedAppLogout := false

	// 路径 1：携带 id_token_hint 时，精确按 sid 定位会话（仅销毁对应会话，app 模式绝不伤及门户）
	if idTokenHint != "" && h.tokenService != nil {
		if hintSub, hintSID, hintAud, err := h.tokenService.ParseIDTokenHint(idTokenHint); err == nil && hintSID != "" {
			var targetSess database.Session
			if err := h.db.First(&targetSess, "id = ?", hintSID).Error; err == nil && targetSess.UserID == hintSub {
				if targetSess.SessionType == service.SessionTypeApp {
					if (hintAud == "" || targetSess.ClientID == hintAud) && (clientID == "" || targetSess.ClientID == clientID) {
						h.tokenService.TriggerBackchannelLogout([]string{targetSess.ID})
						_ = h.authService.Logout(targetSess.ID)
						clearAppAuthSessionCookie(w, r)
						clearOAuthAppFlowCookie(w, r)
						auditUserID = targetSess.UserID
						auditSessionType = service.SessionTypeApp
						auditClientID = targetSess.ClientID
						revokedSessionIDs = append(revokedSessionIDs, targetSess.ID)
					}
					handledTargetedAppLogout = true
				} else {
					// id_token_hint 指向门户会话：仅注销该门户会话
					h.tokenService.TriggerBackchannelLogout([]string{targetSess.ID})
					_ = h.authService.Logout(targetSess.ID)
					clearPortalCookie = true
					auditUserID = targetSess.UserID
					auditClientID = hintAud
					if auditClientID == "" {
						auditClientID = clientID
					}
					revokedSessionIDs = append(revokedSessionIDs, targetSess.ID)
					handledTargetedAppLogout = true
				}
			} else if strings.EqualFold(sessionScope, service.SessionTypeApp) {
				// id_token_hint 对应的独立会话已不存在且请求明确是 app 退出：绝不误删浏览器门户会话
				handledTargetedAppLogout = true
			}
		} else if strings.EqualFold(sessionScope, service.SessionTypeApp) {
			handledTargetedAppLogout = true
		}
	}

	// 路径 2：未命中路径 1，但显式携带 client_id + session_scope=app：仅注销该应用独立会话，绝不清除 sso_session
	if !handledTargetedAppLogout && clientID != "" && strings.EqualFold(sessionScope, service.SessionTypeApp) {
		handledTargetedAppLogout = true
		auditSessionType = service.SessionTypeApp
		auditClientID = clientID
		if session != nil && session.SessionType == service.SessionTypeApp && session.ClientID == clientID {
			revokedSessionIDs = append(revokedSessionIDs, session.ID)
			auditUserID = session.UserID
		} else {
			actorUser := user
			if actorUser == nil {
				if appCookie, err := r.Cookie(appAuthSessionCookieName); err == nil && appCookie.Value != "" {
					if u, s, err := h.authService.ValidateAppSessionToken(appCookie.Value, clientID); err == nil {
						actorUser = u
						if targetSID == "" {
							revokedSessionIDs = append(revokedSessionIDs, s.ID)
						}
					}
				}
			}
			if actorUser != nil {
				auditUserID = actorUser.ID
				if targetSID != "" {
					var targetSess database.Session
					if err := h.db.Where("id = ? AND user_id = ? AND session_type = ? AND client_id = ?",
						targetSID, actorUser.ID, service.SessionTypeApp, clientID).First(&targetSess).Error; err == nil {
						revokedSessionIDs = append(revokedSessionIDs, targetSess.ID)
					}
				} else if len(revokedSessionIDs) == 0 {
					var appSessions []database.Session
					if err := h.db.Where("user_id = ? AND session_type = ? AND client_id = ? AND expires_at > ?",
						actorUser.ID, service.SessionTypeApp, clientID, time.Now()).Find(&appSessions).Error; err == nil {
						for _, s := range appSessions {
							revokedSessionIDs = append(revokedSessionIDs, s.ID)
						}
					}
				}
			}
		}
		if len(revokedSessionIDs) > 0 {
			if h.tokenService != nil {
				h.tokenService.TriggerBackchannelLogout(revokedSessionIDs)
			}
			for _, sid := range revokedSessionIDs {
				_ = h.authService.Logout(sid)
			}
		}
		clearAppAuthSessionCookie(w, r)
		clearOAuthAppFlowCookie(w, r)
	}

	// 路径 3：常规登出 / 兼容老客户端
	if !handledTargetedAppLogout {
		if session != nil && session.SessionType == service.SessionTypeApp {
			// App Bearer Token 直接调登出：仅精准销毁当前 app 会话，不碰门户 Cookie
			if h.tokenService != nil {
				h.tokenService.TriggerBackchannelLogout([]string{session.ID})
			}
			_ = h.authService.Logout(session.ID)
			clearAppAuthSessionCookie(w, r)
			clearOAuthAppFlowCookie(w, r)
			auditUserID = session.UserID
			auditSessionType = service.SessionTypeApp
			auditClientID = session.ClientID
			revokedSessionIDs = append(revokedSessionIDs, session.ID)
		} else {
			if session != nil {
				if h.tokenService != nil {
					h.tokenService.TriggerBackchannelLogout([]string{session.ID})
				}
				_ = h.authService.Logout(session.ID)
				revokedSessionIDs = append(revokedSessionIDs, session.ID)
			}
			clearPortalCookie = true
		}
	}

	// 仅在门户登出场景下清除浏览器全局门户 sso_session Cookie，并从多账号槽位移除该令牌
	if clearPortalCookie {
		rawPortalToken := ""
		if portalCookie, err := r.Cookie("sso_session"); err == nil && strings.TrimSpace(portalCookie.Value) != "" {
			rawPortalToken = strings.TrimSpace(portalCookie.Value)
		}
		if rawPortalToken != "" {
			removeTokenFromAccountSlots(w, r, h.cfg, rawPortalToken, h.authService.GetSessionExpiry())
		}
		cookieSecure := !isLocalhost(r)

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

	if auditUserID != "" {
		var clientName string
		if auditClientID != "" {
			var app database.Application
			if err := h.db.Where("client_id = ?", auditClientID).First(&app).Error; err == nil {
				clientName = app.Name
			}
		}
		if clientName == "" && postLogoutRedirectURI != "" {
			targetOrigin := getOrigin(postLogoutRedirectURI)
			if targetOrigin != "" {
				var apps []database.Application
				if err := h.db.Find(&apps).Error; err == nil {
					for _, app := range apps {
						var uris []string
						if err := json.Unmarshal([]byte(app.RedirectURIs), &uris); err == nil {
							for _, u := range uris {
								if service.MatchRedirectOriginPattern(u, postLogoutRedirectURI) {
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
		if clientName == "" {
			clientName = "SSO 用户中心"
		}
		metadata := map[string]interface{}{
			"client_name":  clientName,
			"session_type": auditSessionType,
		}
		if auditClientID != "" {
			metadata["client_id"] = auditClientID
		}
		if len(revokedSessionIDs) == 1 {
			metadata["session_id"] = revokedSessionIDs[0]
		}
		h.authService.LogAudit(auditUserID, "logout", ExtractIP(r), r.UserAgent(), metadata)
	}

	// GET 请求支持 OIDC RP-Initiated Logout 重定向（保留可选 state）
	if r.Method == http.MethodGet {
		if postLogoutRedirectURI != "" && h.validatePostLogoutRedirectURI(postLogoutRedirectURI, auditClientID) {
			target := postLogoutRedirectURI
			if state != "" {
				if u, err := url.Parse(target); err == nil {
					q := u.Query()
					q.Set("state", state)
					u.RawQuery = q.Encode()
					target = u.String()
				}
			}
			http.Redirect(w, r, target, http.StatusFound)
			return
		}

		frontendURL := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
		http.Redirect(w, r, frontendURL, http.StatusFound)
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":      "登出成功",
		"session_type": auditSessionType,
		"revoked":      len(revokedSessionIDs),
	})
}

// getOrigin extracts the origin (scheme + host) of an HTTP(S) URI.
func getOrigin(uriStr string) string {
	u, err := url.Parse(uriStr)
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if (scheme != "http" && scheme != "https") || u.Host == "" {
		return ""
	}
	return fmt.Sprintf("%s://%s", scheme, strings.ToLower(u.Host))
}

// validatePostLogoutRedirectURI 校验登出回跳地址（仅允许 HTTP(S) Origin 匹配、精确匹配及已登记自定义 App Scheme）。
// 指定 clientID 时仅校验该应用与前端门户本身，不回落扫描全表，并排除动态注册客户端。
func (h *AuthHandler) validatePostLogoutRedirectURI(uri string, clientID string) bool {
	if uri == "" {
		return false
	}

	parsedTarget, err := url.Parse(uri)
	if err != nil || parsedTarget.Scheme == "" {
		return false
	}
	targetOrigin := getOrigin(uri)
	isCustom := isCustomAppScheme(uri)
	if !isCustom && targetOrigin == "" {
		return false
	}

	// 允许跳回前端门户自身 Origin
	if !isCustom && targetOrigin != "" {
		frontendURL := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
		if frontendOrigin := getOrigin(frontendURL); frontendOrigin != "" && targetOrigin == frontendOrigin {
			return true
		}
	}

	matchesRegistered := func(urisJSON string) bool {
		var uris []string
		if err := json.Unmarshal([]byte(urisJSON), &uris); err != nil {
			return false
		}
		for _, u := range uris {
			if u == uri {
				return true
			}
			if isCustom {
				if parsedReg, err := url.Parse(u); err == nil &&
					strings.EqualFold(parsedReg.Scheme, parsedTarget.Scheme) &&
					strings.EqualFold(parsedReg.Host, parsedTarget.Host) {
					return true
				}
			} else if targetOrigin != "" && service.MatchRedirectOriginPattern(u, uri) {
				return true
			}
		}
		return false
	}

	if clientID != "" {
		var app database.Application
		if err := h.db.Where("client_id = ?", clientID).First(&app).Error; err == nil {
			return matchesRegistered(app.RedirectURIs)
		}
		return false
	}

	var apps []database.Application
	if err := h.db.Where("is_dynamic = ?", false).Find(&apps).Error; err == nil {
		for _, app := range apps {
			if matchesRegistered(app.RedirectURIs) {
				return true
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

	var pkCount int64
	h.db.Model(&database.UserPasskey{}).Where("user_id = ?", user.ID).Count(&pkCount)

	writeJSON(w, http.StatusOK, struct {
		database.User
		HasPasskey bool `json:"has_passkey"`
	}{
		User:       userCopy,
		HasPasskey: pkCount > 0,
	})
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

// Identify handles POST /api/auth/identify（Google 式两步登录第一屏：探测账号存在性与可用验证方式）。
// 为防止通过用户名反查他人完整邮箱/手机，仅返回脱敏联系方式及与输入相匹配的规范标识。
func (h *AuthHandler) Identify(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Identifier string `json:"identifier"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	identifier := strings.TrimSpace(req.Identifier)
	if identifier == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请输入用户名、邮箱或手机号"})
		return
	}

	startedAt := time.Now()
	defer h.enforceAuthTiming(r, startedAt)

	if h.authService != nil && h.authService.IsIPBlocked(ExtractIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": service.ErrIPTemporarilyBlocked.Error()})
		return
	}

	var user database.User
	err := h.db.Where("LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?) OR phone = ?", identifier, identifier, identifier).First(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"exists": false,
		})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "查询账号失败"})
		return
	}

	if !user.IsActive {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "该账号已被停用，请联系管理员"})
		return
	}

	if user.LockedUntil != nil && time.Now().Before(*user.LockedUntil) {
		writeJSON(w, http.StatusLocked, map[string]string{"error": "登录失败次数过多，账号已暂时锁定，请稍后再试"})
		return
	}

	var passkeyCount int64
	if err := h.db.Model(&database.UserPasskey{}).Where("user_id = ?", user.ID).Count(&passkeyCount).Error; err != nil {
		passkeyCount = 0
	}

	displayLabel := user.Username
	if user.Email != "" && strings.EqualFold(identifier, user.Email) {
		displayLabel = user.Email
	} else if user.Phone != "" && identifier == user.Phone {
		displayLabel = user.Phone
	} else if displayLabel == "" {
		displayLabel = identifier
	}

	captchaReq := h.turnstileService != nil && h.turnstileService.IsRequiredForLogin(identifier, ExtractIP(r))

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"exists":           true,
		"identifier":       identifier,
		"display_label":    displayLabel,
		"display_name":     user.DisplayName,
		"avatar_url":       user.AvatarURL,
		"has_passkey":      passkeyCount > 0,
		"has_password":     user.PasswordHash != "",
		"has_email":        user.Email != "",
		"has_phone":        user.Phone != "",
		"masked_email":     MaskEmail(user.Email),
		"masked_phone":     MaskPhone(user.Phone),
		"email_mask":       BuildEmailMaskParts(user.Email),
		"phone_mask":       BuildPhoneMaskParts(user.Phone),
		"captcha_required": captchaReq,
	})
}

// RecoverAccount handles POST /api/auth/recover-account.
func (h *AuthHandler) RecoverAccount(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID    string `json:"user_id"`
		Password  string `json:"password"`
		TempToken string `json:"temp_token"`
		Redirect  string `json:"redirect"`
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

	startedAt := time.Now()
	defer h.enforceAuthTiming(r, startedAt)

	var user *database.User
	var session *database.Session
	var err error

	deviceID := h.getOrSetDeviceID(w, r)
	app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, req.Redirect)
	sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
	if req.TempToken != "" {
		user, session, err = h.authService.RecoverAccountWithToken(req.UserID, req.TempToken, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
	} else {
		user, session, err = h.authService.RecoverAccount(req.UserID, req.Password, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
	}

	if err != nil {
		var tfErr *service.TwoFactorError
		if errors.As(err, &tfErr) {
			h.authService.LogAudit(user.ID, "recover_account", ExtractIP(r), r.UserAgent(), map[string]interface{}{"requires_2fa": true, "type": tfErr.Type})
			if tfErr.Type == "setup" {
				writeJSON(w, http.StatusOK, map[string]interface{}{
					"message":            "账号已恢复，请先完成两步验证设置",
					"requires_2fa_setup": true,
					"user_id":            tfErr.UserID,
					"temp_token":         tfErr.TempToken,
					"reason":             tfErr.Reason,
				})
				return
			}
			writeJSON(w, http.StatusOK, map[string]interface{}{
				"message":      "账号已恢复，请完成两步验证",
				"requires_2fa": true,
				"user_id":      tfErr.UserID,
				"temp_token":   tfErr.TempToken,
				"reason":       tfErr.Reason,
			})
			return
		}
		switch {
		case errors.Is(err, service.ErrIPTemporarilyBlocked):
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": service.ErrIPTemporarilyBlocked.Error()})
		case errors.Is(err, service.ErrUserNotFound), errors.Is(err, service.ErrInvalidPassword):
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户名或密码错误"})
		default:
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		}
		return
	}

	// Generate JWT access token
	accessToken, err := h.tokenService.GenerateAccessToken(user, session.ID, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	// Set session cookie（独立应用流不覆写门户 sso_session）
	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "recover_account", ExtractIP(r), r.UserAgent(), nil)

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":       "账号恢复成功",
		"user":          user,
		"access_token":  accessToken,
		"session_id":    session.ID,
		"app_auth_flow": isAppFlow,
	})
}

// ForgotPassword handles POST /api/auth/forgot-password.
func (h *AuthHandler) ForgotPassword(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Email          string `json:"email"`
		TurnstileToken string `json:"turnstile_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.Email == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "邮箱不能为空"})
		return
	}

	if h.turnstileService != nil {
		if err := h.turnstileService.Verify(r.Context(), req.TurnstileToken, "send_code", ExtractIP(r)); err != nil {
			writeJSON(w, http.StatusForbidden, map[string]string{
				"error": err.Error(),
				"code":  "CAPTCHA_REQUIRED",
			})
			return
		}
	}

	startedAt := time.Now()
	defer h.enforceAuthTiming(r, startedAt)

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

	startedAt := time.Now()
	defer h.enforceAuthTiming(r, startedAt)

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
		"phone_mask":   BuildPhoneMaskParts(phone),
		"email_mask":   BuildEmailMaskParts(email),
	})
}

// SendForgotPasswordCode handles POST /api/auth/forgot-password/send-code.
func (h *AuthHandler) SendForgotPasswordCode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID         string `json:"user_id"`
		TempToken      string `json:"temp_token"`
		Method         string `json:"method"` // "phone" | "email"
		Target         string `json:"target"`
		TurnstileToken string `json:"turnstile_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.UserID == "" || req.TempToken == "" || req.Method == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}

	target := strings.TrimSpace(req.Target)
	if target == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请先补全已绑定的联系方式"})
		return
	}

	if h.turnstileService != nil {
		if err := h.turnstileService.Verify(r.Context(), req.TurnstileToken, "send_code", ExtractIP(r)); err != nil {
			writeJSON(w, http.StatusForbidden, map[string]string{
				"error": err.Error(),
				"code":  "CAPTCHA_REQUIRED",
			})
			return
		}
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
		if target != strings.TrimSpace(user.Phone) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "该手机号与当前账号绑定的手机号不一致"})
			return
		}
		if err := h.smsService.SendVerificationCode(user.Phone, "reset_sms"); err != nil {
			writeSendCodeError(w, err)
			return
		}
	} else if req.Method == "email" {
		if user.Email == "" || !user.EmailVerified {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户未绑定或验证邮箱"})
			return
		}
		if !strings.EqualFold(target, strings.TrimSpace(user.Email)) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "该邮箱与当前账号绑定的邮箱不一致"})
			return
		}
		if err := h.emailService.SendVerificationCode(user.Email, "reset_email"); err != nil {
			writeSendCodeError(w, err)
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

	startedAt := time.Now()
	defer h.enforceAuthTiming(r, startedAt)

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

	startedAt := time.Now()
	defer h.enforceAuthTiming(r, startedAt)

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

	startedAt := time.Now()
	defer h.enforceAuthTiming(r, startedAt)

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
		Redirect  string `json:"redirect"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.UserID == "" || req.Code == "" || req.TempToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}

	startedAt := time.Now()
	defer h.enforceAuthTiming(r, startedAt)

	method := req.Method
	if method == "" {
		method = "totp"
	}

	deviceID := h.getOrSetDeviceID(w, r)
	app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, req.Redirect)
	sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
	user, session, err := h.authService.VerifyTwoFactorCode(req.UserID, method, req.Code, req.TempToken, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
	if err != nil {
		reason := sanitizeError(err)
		status := http.StatusUnauthorized
		if errors.Is(err, service.ErrIPTemporarilyBlocked) {
			status = http.StatusTooManyRequests
			reason = "ip_temporarily_blocked"
		}
		h.authService.LogAudit(req.UserID, "login_2fa_failed", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"method":    method,
			"device_id": deviceID,
			"reason":    reason,
		})
		writeJSON(w, status, map[string]string{"error": sanitizeError(err)})
		return
	}

	// Generate JWT access token
	accessToken, err := h.tokenService.GenerateAccessToken(user, session.ID, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	// Set session cookie（独立应用流不覆写门户 sso_session）
	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "login_2fa", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"device_id":    deviceID,
		"session_type": session.SessionType,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":       "登录成功",
		"user":          user,
		"access_token":  accessToken,
		"session_id":    session.ID,
		"app_auth_flow": isAppFlow,
	})
}

// verifyTempTokenFor2FAWithPurposes 统一校验两步验证临时凭证、设备指纹与允许的用途集合。
func (h *AuthHandler) verifyTempTokenFor2FAWithPurposes(userID, tempToken, deviceID string, allowedPurposes ...string) (*database.User, int, string) {
	user, err := h.authService.VerifyTwoFactorTempToken(userID, tempToken, deviceID, allowedPurposes...)
	if err != nil {
		if strings.TrimSpace(userID) == "" || strings.TrimSpace(tempToken) == "" {
			return nil, http.StatusBadRequest, "参数不足"
		}
		return nil, http.StatusUnauthorized, sanitizeError(err)
	}
	return user, 0, ""
}

// verifyTempTokenFor2FA 默认仅接受 verify 用途的临时凭证，防止跨流程混用绕过 2FA。
func (h *AuthHandler) verifyTempTokenFor2FA(userID, tempToken, deviceID string) (*database.User, int, string) {
	return h.verifyTempTokenFor2FAWithPurposes(userID, tempToken, deviceID, service.TempTokenPurposeVerify)
}

// Init2FASetup handles POST /api/auth/2fa/setup-init.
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

	req.UserID = strings.TrimSpace(req.UserID)
	req.TempToken = strings.TrimSpace(req.TempToken)

	var userID string
	var tempToken string
	deviceID := h.getOrSetDeviceID(w, r)

	// 强制要求：要么携带有效的 setup 专用 temp_token，要么已登录并通过二次安全核验；严禁未认证凭 user_id 初始化
	if req.TempToken != "" {
		verifiedUser, status, errMsg := h.verifyTempTokenFor2FAWithPurposes(req.UserID, req.TempToken, deviceID, service.TempTokenPurposeSetup)
		if status != 0 {
			writeJSON(w, status, map[string]string{"error": errMsg})
			return
		}
		userID = verifiedUser.ID
		tempToken = req.TempToken
	} else if currentUser := middleware.UserFromContext(r.Context()); currentUser != nil {
		if meta := middleware.AuthMetaFromContext(r.Context()); meta.IsThirdPartyToken || meta.IsAgentToken {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "第三方应用令牌无权执行此操作"})
			return
		}
		userID = currentUser.ID
		// 已登录用户进行敏感操作必须先验证身份
		if err := h.authService.VerifySecurityAction(userID, req.Password, req.VerifyMethod, req.VerifyCode, req.VerifyToken, deviceID); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "安全验证失败: " + sanitizeError(err)})
			return
		}
	} else {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或缺少有效的两步验证初始化凭证"})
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
		Redirect  string `json:"redirect"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	req.UserID = strings.TrimSpace(req.UserID)
	req.TempToken = strings.TrimSpace(req.TempToken)

	var userID string
	var tempToken string
	deviceID := h.getOrSetDeviceID(w, r)

	// 强制要求：要么携带有效的 setup 专用 temp_token，要么处于已登录的第一方会话中
	if req.TempToken != "" {
		verifiedUser, status, errMsg := h.verifyTempTokenFor2FAWithPurposes(req.UserID, req.TempToken, deviceID, service.TempTokenPurposeSetup)
		if status != 0 {
			writeJSON(w, status, map[string]string{"error": errMsg})
			return
		}
		userID = verifiedUser.ID
		tempToken = req.TempToken
	} else if currentUser := middleware.UserFromContext(r.Context()); currentUser != nil {
		if meta := middleware.AuthMetaFromContext(r.Context()); meta.IsThirdPartyToken || meta.IsAgentToken {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "第三方应用令牌无权执行此操作"})
			return
		}
		userID = currentUser.ID
	} else {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或缺少有效的两步验证初始化凭证"})
		return
	}

	if userID == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}
	app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, req.Redirect)
	sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
	session, err := h.authService.ConfirmTwoFactorSetup(userID, req.Code, tempToken, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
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
		accessToken, err := h.tokenService.GenerateAccessToken(user, session.ID, "")
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
			return
		}

		// Set session cookie（独立应用流不覆写门户 sso_session）
		setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

		writeJSON(w, http.StatusOK, map[string]interface{}{
			"message":       "两步验证已启用并登录成功",
			"user":          user,
			"access_token":  accessToken,
			"session_id":    session.ID,
			"app_auth_flow": isAppFlow,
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
		Redirect  string `json:"redirect"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	req.Phone = strings.TrimSpace(req.Phone)
	req.Code = strings.TrimSpace(req.Code)
	req.UserID = strings.TrimSpace(req.UserID)
	req.TempToken = strings.TrimSpace(req.TempToken)

	useTempToken := req.TempToken != ""
	var userID string
	var user database.User

	if useTempToken {
		deviceID := h.getOrSetDeviceID(w, r)
		verifiedUser, status, errMsg := h.verifyTempTokenFor2FAWithPurposes(req.UserID, req.TempToken, deviceID, service.TempTokenPurposeSetup)
		if status != 0 {
			writeJSON(w, status, map[string]string{"error": errMsg})
			return
		}
		if verifiedUser.TwoFactorSecret != "" || (verifiedUser.PhoneVerified && verifiedUser.Phone != "") || (verifiedUser.EmailVerified && verifiedUser.Email != "") {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "当前账号已绑定验证方式，请使用原验证方式完成两步验证"})
			return
		}
		user = *verifiedUser
		userID = user.ID
	} else {
		currentUser := middleware.UserFromContext(r.Context())
		if currentUser == nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "缺少临时验证凭证"})
			return
		}
		if meta := middleware.AuthMetaFromContext(r.Context()); meta.IsThirdPartyToken || meta.IsAgentToken {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "第三方应用令牌无权执行此操作"})
			return
		}
		userID = currentUser.ID
		if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户不存在"})
			return
		}
		if user.Phone != "" && user.PhoneVerified {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "当前已绑定手机号，请通过安全中心改绑流程操作"})
			return
		}
	}

	if userID == "" || req.Phone == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}
	if !isValidPhoneNumberFormat(req.Phone) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "手机号格式无效"})
		return
	}
	// 判重：禁止绑定已被其他账号占用的手机号
	var existingPhoneCount int64
	if err := h.db.Model(&database.User{}).Where("phone = ? AND id != ?", req.Phone, userID).Count(&existingPhoneCount).Error; err == nil && existingPhoneCount > 0 {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "该手机号已被其他账号绑定"})
		return
	}

	// 2. 校验验证码
	if err := h.smsService.VerifyCode(req.Phone, req.Code, "sms_bind_2fa"); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	// 3. 更新用户状态：绑定手机号，并开启两步验证
	now := time.Now()
	updates := map[string]interface{}{
		"phone":                            req.Phone,
		"phone_verified":                   true,
		"phone_bound_at":                   &now,
		"two_factor_enabled":               true,
		"two_factor_temp_token":            "",
		"two_factor_temp_token_expires_at": nil,
	}
	if useTempToken && user.DeletionScheduledAt != nil {
		if time.Now().After(*user.DeletionScheduledAt) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
			return
		}
		updates["deletion_scheduled_at"] = nil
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

	// 4. 如果是登录或追加多账号过程，生成 Session 并按流态写入 Cookie
	if useTempToken {
		deviceID := h.getOrSetDeviceID(w, r)
		app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, req.Redirect)
		sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
		session, err := h.authService.CreateSessionWithOptions(userID, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建会话失败"})
			return
		}

		accessToken, err := h.tokenService.GenerateAccessToken(&user, session.ID, "")
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
			return
		}

		setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

		writeJSON(w, http.StatusOK, map[string]interface{}{
			"message":       "手机绑定成功并登录成功",
			"user":          user,
			"access_token":  accessToken,
			"session_id":    session.ID,
			"app_auth_flow": isAppFlow,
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
		Redirect  string `json:"redirect"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	req.Code = strings.TrimSpace(req.Code)
	req.UserID = strings.TrimSpace(req.UserID)
	req.TempToken = strings.TrimSpace(req.TempToken)

	useTempToken := req.TempToken != ""
	var userID string
	var user database.User

	if useTempToken {
		deviceID := h.getOrSetDeviceID(w, r)
		verifiedUser, status, errMsg := h.verifyTempTokenFor2FAWithPurposes(req.UserID, req.TempToken, deviceID, service.TempTokenPurposeSetup)
		if status != 0 {
			writeJSON(w, status, map[string]string{"error": errMsg})
			return
		}
		if verifiedUser.TwoFactorSecret != "" || (verifiedUser.PhoneVerified && verifiedUser.Phone != "") || (verifiedUser.EmailVerified && verifiedUser.Email != "") {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "当前账号已绑定验证方式，请使用原验证方式完成两步验证"})
			return
		}
		user = *verifiedUser
		userID = user.ID
	} else {
		currentUser := middleware.UserFromContext(r.Context())
		if currentUser == nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "缺少临时验证凭证"})
			return
		}
		if meta := middleware.AuthMetaFromContext(r.Context()); meta.IsThirdPartyToken || meta.IsAgentToken {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "第三方应用令牌无权执行此操作"})
			return
		}
		userID = currentUser.ID
		if err := h.db.First(&user, "id = ?", userID).Error; err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户不存在"})
			return
		}
		if user.Email != "" && user.EmailVerified {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "当前已绑定邮箱，请通过安全中心改绑流程操作"})
			return
		}
	}

	if userID == "" || req.Email == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}
	if !isValidEmailFormat(req.Email) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "邮箱格式无效"})
		return
	}
	// 判重：禁止绑定已被其他账号占用的邮箱
	var existingEmailCount int64
	if err := h.db.Model(&database.User{}).Where("LOWER(email) = LOWER(?) AND id != ?", req.Email, userID).Count(&existingEmailCount).Error; err == nil && existingEmailCount > 0 {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "该邮箱已被其他账号绑定"})
		return
	}

	// 2. 校验验证码
	if err := h.emailService.VerifyCode(req.Email, req.Code, "email_bind_2fa"); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	// 3. 更新用户状态：绑定邮箱，并开启两步验证
	now := time.Now()
	updates := map[string]interface{}{
		"email":                            req.Email,
		"email_verified":                   true,
		"email_bound_at":                   &now,
		"two_factor_enabled":               true,
		"two_factor_temp_token":            "",
		"two_factor_temp_token_expires_at": nil,
	}
	if useTempToken && user.DeletionScheduledAt != nil {
		if time.Now().After(*user.DeletionScheduledAt) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
			return
		}
		updates["deletion_scheduled_at"] = nil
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

	// 4. 如果是登录或追加多账号过程，生成 Session 并按流态写入 Cookie
	if useTempToken {
		deviceID := h.getOrSetDeviceID(w, r)
		app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, req.Redirect)
		sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
		session, err := h.authService.CreateSessionWithOptions(userID, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建会话失败"})
			return
		}

		accessToken, err := h.tokenService.GenerateAccessToken(&user, session.ID, "")
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
			return
		}

		setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

		writeJSON(w, http.StatusOK, map[string]interface{}{
			"message":       "邮箱绑定成功并登录成功",
			"user":          user,
			"access_token":  accessToken,
			"session_id":    session.ID,
			"app_auth_flow": isAppFlow,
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
	queryUserID := strings.TrimSpace(r.URL.Query().Get("user_id"))
	queryTempToken := strings.TrimSpace(r.URL.Query().Get("temp_token"))
	currentUser := middleware.UserFromContext(r.Context())

	if queryTempToken != "" {
		deviceID := h.getOrSetDeviceID(w, r)
		verifiedUser, status, errMsg := h.verifyTempTokenFor2FAWithPurposes(queryUserID, queryTempToken, deviceID, service.TempTokenPurposeVerify, service.TempTokenPurposeSetup)
		if status != 0 {
			writeJSON(w, status, map[string]string{"error": errMsg})
			return
		}
		user = *verifiedUser
	} else if currentUser != nil {
		err := h.db.First(&user, "id = ?", currentUser.ID).Error
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户不存在"})
			return
		}
	} else {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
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

	hasBackupCodes := false
	if user.TwoFactorBackupCodes != "" {
		var backupCodes []string
		if err := json.Unmarshal([]byte(user.TwoFactorBackupCodes), &backupCodes); err == nil && len(backupCodes) > 0 {
			hasBackupCodes = true
		}
	}

	// 严禁在未完成两步验证的 2FA 界面将完整邮箱直接暴露为 account_label
	accountLabel := strings.TrimSpace(user.Username)
	if accountLabel == "" {
		if user.Email != "" {
			accountLabel = MaskEmail(user.Email)
		} else if user.Phone != "" {
			accountLabel = MaskPhone(user.Phone)
		}
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"methods":          methods,
		"masked_phone":     MaskPhone(user.Phone),
		"masked_email":     MaskEmail(user.Email),
		"phone_mask":       BuildPhoneMaskParts(user.Phone),
		"email_mask":       BuildEmailMaskParts(user.Email),
		"has_passkey":      hasPasskey,
		"has_backup_codes": hasBackupCodes,
		"account_label":    accountLabel,
		"display_name":     user.DisplayName,
		"avatar_url":       user.AvatarURL,
	})
}

// Send2FACode handles POST /api/auth/2fa/send-code.
func (h *AuthHandler) Send2FACode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID    string `json:"user_id"`
		TempToken string `json:"temp_token"`
		Method    string `json:"method"` // "phone" | "email"
		Target    string `json:"target"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	req.UserID = strings.TrimSpace(req.UserID)
	req.TempToken = strings.TrimSpace(req.TempToken)

	if req.Method == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证方式不能为空"})
		return
	}

	useTempToken := req.TempToken != ""
	var user database.User
	currentUser := middleware.UserFromContext(r.Context())

	if useTempToken {
		deviceID := h.getOrSetDeviceID(w, r)
		verifiedUser, status, errMsg := h.verifyTempTokenFor2FA(req.UserID, req.TempToken, deviceID)
		if status != 0 {
			writeJSON(w, status, map[string]string{"error": errMsg})
			return
		}
		user = *verifiedUser
	} else if currentUser != nil {
		err := h.db.First(&user, "id = ?", currentUser.ID).Error
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户不存在"})
			return
		}
	} else {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}

	target := strings.TrimSpace(req.Target)
	if useTempToken && target == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请先补全已绑定的联系方式"})
		return
	}

	if req.Method == "phone" {
		if user.Phone == "" || !user.PhoneVerified {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户未绑定或验证手机号"})
			return
		}
		if target != "" && target != strings.TrimSpace(user.Phone) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "该手机号与当前账号绑定的手机号不一致"})
			return
		}
		if err := h.smsService.SendVerificationCode(user.Phone, "2fa_sms"); err != nil {
			writeSendCodeError(w, err)
			return
		}
	} else if req.Method == "email" {
		if user.Email == "" || !user.EmailVerified {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户未绑定或验证邮箱"})
			return
		}
		if target != "" && !strings.EqualFold(target, strings.TrimSpace(user.Email)) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "该邮箱与当前账号绑定的邮箱不一致"})
			return
		}
		if err := h.emailService.SendVerificationCode(user.Email, "2fa_email"); err != nil {
			writeSendCodeError(w, err)
			return
		}
	} else {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不支持的验证方式"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "验证码发送成功"})
}

// Enable2FA handles POST /api/auth/2fa/enable.
// 安全红线：严禁凭登录中间态 temp_token 免验开启 2FA 并直接签发会话；仅允许已登录的第一方会话调用。
func (h *AuthHandler) Enable2FA(w http.ResponseWriter, r *http.Request) {
	currentUser := middleware.UserFromContext(r.Context())
	if currentUser == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "请先登录后再开启两步验证"})
		return
	}
	if meta := middleware.AuthMetaFromContext(r.Context()); meta.IsThirdPartyToken || meta.IsAgentToken {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "第三方应用令牌无权执行此操作"})
		return
	}

	var user database.User
	if err := h.db.First(&user, "id = ?", currentUser.ID).Error; err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户不存在"})
		return
	}

	// Verify that user has at least one valid factor (TOTP, PhoneVerified, or EmailVerified)
	if user.TwoFactorSecret == "" && (!user.PhoneVerified || user.Phone == "") && (!user.EmailVerified || user.Email == "") {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "必须绑定验证器、手机号或邮箱，才能启用两步验证"})
		return
	}

	if err := h.db.Model(&user).Updates(map[string]interface{}{
		"two_factor_enabled":               true,
		"two_factor_temp_token":            "",
		"two_factor_temp_token_expires_at": nil,
	}).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "保存失败，请稍后重试"})
		return
	}

	h.authService.LogAudit(user.ID, "enable_2fa", ExtractIP(r), r.UserAgent(), nil)
	writeJSON(w, http.StatusOK, map[string]string{"message": "两步验证开启成功"})
}

