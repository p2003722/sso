package handler

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/provider"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

var errPasskeyCredentialNotFound = errors.New("passkey credential not found")

type PasskeyHandler struct {
	passkeyService *service.PasskeyService
	authService    *service.AuthService
	db             *gorm.DB
	cfg            *config.Config
	fallbackMACKey []byte
	nonceMu        sync.Mutex
	consumedNonces map[string]int64
}

func NewPasskeyHandler(
	passkeyService *service.PasskeyService,
	authService *service.AuthService,
	db *gorm.DB,
	cfg *config.Config,
) *PasskeyHandler {
	fallbackKey := make([]byte, 32)
	_, _ = rand.Read(fallbackKey)
	return &PasskeyHandler{
		passkeyService: passkeyService,
		authService:    authService,
		db:             db,
		cfg:            cfg,
		fallbackMACKey: fallbackKey,
		consumedNonces: make(map[string]int64),
	}
}

type signedWebAuthnCookie struct {
	Purpose string               `json:"purpose"`
	UserID  string               `json:"user_id,omitempty"`
	Exp     int64                `json:"exp"`
	Nonce   string               `json:"nonce"`
	Data    *webauthn.SessionData `json:"data"`
}

func (h *PasskeyHandler) passkeyCookieMACKey() []byte {
	if h.cfg != nil && len(h.cfg.EncryptionKey) > 0 {
		mac := sha256.New()
		mac.Write([]byte("sso-passkey-cookie-v1:"))
		mac.Write(h.cfg.EncryptionKey)
		return mac.Sum(nil)
	}
	return h.fallbackMACKey
}

func (h *PasskeyHandler) computeCookieMAC(payloadB64 string) []byte {
	mac := hmac.New(sha256.New, h.passkeyCookieMACKey())
	mac.Write([]byte(payloadB64))
	return mac.Sum(nil)
}

func (h *PasskeyHandler) consumeCookieNonce(nonce string, exp int64) bool {
	if nonce == "" {
		return false
	}
	now := time.Now().Unix()
	h.nonceMu.Lock()
	defer h.nonceMu.Unlock()
	if h.consumedNonces == nil {
		h.consumedNonces = make(map[string]int64)
	}
	for k, e := range h.consumedNonces {
		if e < now {
			delete(h.consumedNonces, k)
		}
	}
	if _, exists := h.consumedNonces[nonce]; exists {
		return false
	}
	h.consumedNonces[nonce] = exp
	return true
}

func (h *PasskeyHandler) getOrSetDeviceID(w http.ResponseWriter, r *http.Request) string {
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

func (h *PasskeyHandler) setSessionDataCookie(w http.ResponseWriter, r *http.Request, name, purpose, userID string, sessionData *webauthn.SessionData) error {
	nonceBytes := make([]byte, 16)
	if _, err := rand.Read(nonceBytes); err != nil {
		return err
	}
	env := signedWebAuthnCookie{
		Purpose: purpose,
		UserID:  userID,
		Exp:     time.Now().Add(5 * time.Minute).Unix(),
		Nonce:   base64.RawURLEncoding.EncodeToString(nonceBytes),
		Data:    sessionData,
	}
	raw, err := json.Marshal(env)
	if err != nil {
		return err
	}
	payloadB64 := base64.RawURLEncoding.EncodeToString(raw)
	sigB64 := base64.RawURLEncoding.EncodeToString(h.computeCookieMAC(payloadB64))
	http.SetCookie(w, &http.Cookie{
		Name:     name,
		Value:    payloadB64 + "." + sigB64,
		Path:     "/",
		MaxAge:   300, // 5 minutes
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})
	return nil
}

func (h *PasskeyHandler) getSessionDataCookie(r *http.Request, name, expectedPurpose, expectedUserID string) (*webauthn.SessionData, error) {
	cookie, err := r.Cookie(name)
	if err != nil {
		return nil, err
	}
	parts := strings.Split(cookie.Value, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return nil, errors.New("invalid passkey cookie format")
	}
	gotSig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, errors.New("invalid passkey cookie signature encoding")
	}
	expectedSig := h.computeCookieMAC(parts[0])
	if !hmac.Equal(gotSig, expectedSig) {
		return nil, errors.New("passkey cookie signature mismatch")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, errors.New("invalid passkey cookie payload")
	}
	var env signedWebAuthnCookie
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, err
	}
	if env.Data == nil || env.Purpose != expectedPurpose {
		return nil, errors.New("passkey cookie purpose mismatch")
	}
	if time.Now().Unix() > env.Exp {
		return nil, errors.New("passkey cookie expired")
	}
	if expectedUserID != "" && env.UserID != expectedUserID {
		return nil, errors.New("passkey cookie user mismatch")
	}
	if !h.consumeCookieNonce(env.Nonce, env.Exp) {
		return nil, errors.New("passkey cookie already consumed")
	}
	return env.Data, nil
}

func (h *PasskeyHandler) clearCookie(w http.ResponseWriter, r *http.Request, name string) {
	http.SetCookie(w, &http.Cookie{
		Name:     name,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})
}

func (h *PasskeyHandler) RegisterInit(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	var req struct {
		Password        string `json:"password"`
		Method          string `json:"method"`
		Code            string `json:"code"`
		VerifyToken     string `json:"verify_token"`
		PostLoginEnroll bool   `json:"post_login_enroll"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil && err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求参数错误"})
		return
	}

	credentials, err := h.passkeyService.GetUserCredentials(r.Context(), user.ID)
	if err != nil {
		log.Printf("[PASSKEY] failed to get user credentials: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取凭证失败"})
		return
	}

	// 刚登录 5 分钟内且尚无任何通行密钥时，允许通过引导页直接创建首把通行密钥
	session := middleware.SessionFromContext(r.Context())
	allowPostLoginEnroll := req.PostLoginEnroll &&
		session != nil &&
		session.UserID == user.ID &&
		time.Since(session.CreatedAt) <= 5*time.Minute &&
		len(credentials) == 0

	if !allowPostLoginEnroll {
		// 1、生成通行密钥需要验证密码+2fa
		deviceID := h.getOrSetDeviceID(w, r)
		if err := h.authService.VerifySecurityAction(user.ID, req.Password, req.Method, req.Code, req.VerifyToken, deviceID); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
			return
		}
	}

	wAuthn, err := h.passkeyService.GetWebAuthn(r.Context(), r)
	if err != nil {
		log.Printf("[PASSKEY] failed to initialize webauthn: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "初始化 WebAuthn 失败"})
		return
	}

	userWrapper := &service.WebAuthnUserWrapper{
		User:        user,
		Credentials: credentials,
	}

	options, sessionData, err := wAuthn.BeginRegistration(userWrapper, webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{
		RequireResidentKey: protocol.ResidentKeyRequired(),
		ResidentKey:        protocol.ResidentKeyRequirementRequired,
		UserVerification:   protocol.VerificationRequired,
	}))
	if err != nil {
		log.Printf("[PASSKEY] failed to begin registration: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "开始注册凭证失败"})
		return
	}

	if err := h.setSessionDataCookie(w, r, "passkey_reg_session", "register", user.ID, sessionData); err != nil {
		log.Printf("[PASSKEY] failed to set cookie: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "存储会话失败"})
		return
	}

	writeJSON(w, http.StatusOK, options)
}

func (h *PasskeyHandler) RegisterConfirm(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	displayName := r.URL.Query().Get("displayName")
	if displayName == "" {
		displayName = "我的通行密钥"
	}

	sessionData, err := h.getSessionDataCookie(r, "passkey_reg_session", "register", user.ID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "注册会话已过期或无效，请重试"})
		return
	}
	h.clearCookie(w, r, "passkey_reg_session")

	wAuthn, err := h.passkeyService.GetWebAuthn(r.Context(), r)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "初始化 WebAuthn 失败"})
		return
	}

	credentials, err := h.passkeyService.GetUserCredentials(r.Context(), user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取凭证失败"})
		return
	}

	userWrapper := &service.WebAuthnUserWrapper{
		User:        user,
		Credentials: credentials,
	}

	credential, err := wAuthn.FinishRegistration(userWrapper, *sessionData, r)
	if err != nil {
		log.Printf("[PASSKEY] failed to finish registration: %v", err)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证凭证失败，请重试"})
		return
	}

	if err := h.passkeyService.AddPasskey(r.Context(), user.ID, displayName, credential); err != nil {
		log.Printf("[PASSKEY] failed to save passkey: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "保存凭证失败"})
		return
	}

	meta := map[string]interface{}{"display_name": displayName}
	if source := strings.TrimSpace(r.URL.Query().Get("source")); source == "post_login_prompt" {
		meta["source"] = source
	}
	h.authService.LogAudit(user.ID, "bind_passkey", ExtractIP(r), r.UserAgent(), meta)
	writeJSON(w, http.StatusOK, map[string]string{"message": "通行密钥绑定成功"})
}

func (h *PasskeyHandler) LoginInit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Identifier string `json:"identifier"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&req)
	}
	identifier := strings.TrimSpace(req.Identifier)

	wAuthn, err := h.passkeyService.GetWebAuthn(r.Context(), r)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "初始化 WebAuthn 失败"})
		return
	}

	// 若已锁定目标账号且该用户存在通行密钥，限定 allowCredentials 避免浏览器误选他人凭证
	var options *protocol.CredentialAssertion
	var sessionData *webauthn.SessionData
	if identifier != "" {
		var targetUser database.User
		err := h.db.WithContext(r.Context()).
			Where("LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?) OR phone = ?", identifier, identifier, identifier).
			First(&targetUser).Error
		if err == nil {
			credentials, credErr := h.passkeyService.GetUserCredentials(r.Context(), targetUser.ID)
			if credErr == nil && len(credentials) > 0 {
				userWrapper := &service.WebAuthnUserWrapper{
					User:        &targetUser,
					Credentials: credentials,
				}
				options, sessionData, err = wAuthn.BeginLogin(userWrapper, webauthn.WithUserVerification(protocol.VerificationRequired))
				if err != nil {
					log.Printf("[PASSKEY] failed to begin targeted login: %v", err)
					writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "开始免密登录失败"})
					return
				}
			}
		}
	}

	if options == nil {
		// 未指定账号或目标账号无可见通行密钥时，回落至可发现凭证登录
		options, sessionData, err = wAuthn.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationRequired))
		if err != nil {
			log.Printf("[PASSKEY] failed to begin discoverable login: %v", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "开始免密登录失败"})
			return
		}
	}

	if err := h.setSessionDataCookie(w, r, "passkey_auth_session", "login", "", sessionData); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "存储会话失败"})
		return
	}

	writeJSON(w, http.StatusOK, options)
}

func (h *PasskeyHandler) LoginConfirm(w http.ResponseWriter, r *http.Request) {
	sessionData, err := h.getSessionDataCookie(r, "passkey_auth_session", "login", "")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "登录会话已过期或无效，请重试"})
		return
	}
	h.clearCookie(w, r, "passkey_auth_session")

	wAuthn, err := h.passkeyService.GetWebAuthn(r.Context(), r)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "初始化 WebAuthn 失败"})
		return
	}

	var authenticatedUser *database.User
	var credential *webauthn.Credential

	if len(sessionData.UserID) > 0 {
		// 定向登录会话（LoginInit 传入了 identifier 且调用 BeginLogin）必须走 FinishLogin
		var targetUser database.User
		targetUserID := string(sessionData.UserID)
		if err := h.db.WithContext(r.Context()).First(&targetUser, "id = ?", targetUserID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				writeJSON(w, http.StatusNotFound, map[string]string{
					"error": "未找到对应的通行密钥凭证，该凭证可能已被移除",
					"code":  "credential_not_found",
				})
				return
			}
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "查询登录用户失败"})
			return
		}
		credentials, err := h.passkeyService.GetUserCredentials(r.Context(), targetUser.ID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取凭证失败"})
			return
		}
		userWrapper := &service.WebAuthnUserWrapper{
			User:        &targetUser,
			Credentials: credentials,
		}
		credential, err = wAuthn.FinishLogin(userWrapper, *sessionData, r)
		if err != nil {
			log.Printf("[PASSKEY] failed to finish targeted login: %v", err)
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证凭证签名失败，请重新尝试"})
			return
		}
		authenticatedUser = &targetUser
	} else {
		userHandler := func(rawID, userHandle []byte) (webauthn.User, error) {
			var userID string
			if len(userHandle) > 0 {
				userID = string(userHandle)
			} else {
				idStr := strings.TrimRight(base64.URLEncoding.EncodeToString(rawID), "=")
				var pk database.UserPasskey
				if err := h.db.WithContext(r.Context()).First(&pk, "id = ?", idStr).Error; err != nil {
					if errors.Is(err, gorm.ErrRecordNotFound) {
						return nil, fmt.Errorf("%w: %v", errPasskeyCredentialNotFound, err)
					}
					return nil, fmt.Errorf("未找到对应的通行密钥凭证：%w", err)
				}
				userID = pk.UserID
			}

			var user database.User
			if err := h.db.WithContext(r.Context()).First(&user, "id = ?", userID).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return nil, fmt.Errorf("%w: %v", errPasskeyCredentialNotFound, err)
				}
				return nil, err
			}

			credentials, err := h.passkeyService.GetUserCredentials(r.Context(), user.ID)
			if err != nil {
				return nil, err
			}

			authenticatedUser = &user

			return &service.WebAuthnUserWrapper{
				User:        &user,
				Credentials: credentials,
			}, nil
		}

		credential, err = wAuthn.FinishDiscoverableLogin(userHandler, *sessionData, r)
		if err != nil {
			log.Printf("[PASSKEY] failed to finish discoverable login: %v", err)
			if errors.Is(err, errPasskeyCredentialNotFound) {
				writeJSON(w, http.StatusNotFound, map[string]string{
					"error": "未找到对应的通行密钥凭证，该凭证可能已被移除",
					"code":  "credential_not_found",
				})
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证凭证签名失败，请重新尝试"})
			return
		}
	}

	if authenticatedUser == nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "未找到对应的登录用户"})
		return
	}

	user := *authenticatedUser

	if credential.Authenticator.CloneWarning {
		h.authService.LogAudit(user.ID, "passkey_clone_warning", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"credential_id": base64.URLEncoding.EncodeToString(credential.ID),
		})
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "检测到异常通行密钥计数器（疑似克隆凭证），已拒绝登录"})
		return
	}
	if err := h.passkeyService.UpdatePasskeyCredential(r.Context(), user.ID, credential); err != nil {
		log.Printf("[PASSKEY] failed to update credential sign count: %v", err)
	}

	if !user.IsActive {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "账号已被禁用"})
		return
	}

	if user.DeletionScheduledAt != nil {
		if time.Now().After(*user.DeletionScheduledAt) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
			return
		}
		
		// Generate recovery temp token bound to device & recover purpose
		deviceID := h.getOrSetDeviceID(w, r)
		tempToken, tErr := h.authService.GenerateRecoveryTempToken(&user, deviceID)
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

	deviceID := h.getOrSetDeviceID(w, r)
	app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, "")
	sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
	session, err := h.authService.CreateSessionWithOptions(user.ID, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建会话失败"})
		return
	}

	// 按会话类型分流写入 Cookie（独立应用授权流绝不覆写门户 sso_session）
	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "login_passkey", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"credential_id": base64.URLEncoding.EncodeToString(credential.ID),
		"device_id":     deviceID,
		"session_type":  session.SessionType,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":       "登录成功",
		"user":          user,
		"app_auth_flow": isAppFlow,
	})
}

func (h *PasskeyHandler) ListPasskeys(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}

	passkeys, err := h.passkeyService.GetPasskeys(r.Context(), user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取凭证列表失败"})
		return
	}

	writeJSON(w, http.StatusOK, passkeys)
}

func (h *PasskeyHandler) DeletePasskey(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}

	id := chi.URLParam(r, "id")
	if id == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "凭证 ID 不能为空"})
		return
	}

	// Read request body to optionally parse password, 2fa, or verify_token
	var req struct {
		Password    string `json:"password"`
		Method      string `json:"method"`
		Code        string `json:"code"`
		VerifyToken string `json:"verify_token"`
	}
	bodyBytes, err := io.ReadAll(r.Body)
	if err == nil && len(bodyBytes) > 0 {
		_ = json.Unmarshal(bodyBytes, &req)
	}

	// 验证密码+2fa 或 verify_token
	deviceID := h.getOrSetDeviceID(w, r)
	if err := h.authService.VerifySecurityAction(user.ID, req.Password, req.Method, req.Code, req.VerifyToken, deviceID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	if err := h.passkeyService.DeletePasskey(r.Context(), user.ID, id); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "删除凭证失败，请稍后重试"})
		return
	}

	h.authService.LogAudit(user.ID, "unbind_passkey", ExtractIP(r), r.UserAgent(), map[string]interface{}{"credential_id": id})
	writeJSON(w, http.StatusOK, map[string]string{"message": "通行密钥删除成功"})
}

// VerifyInit initializes WebAuthn assertion/login verification for an already logged-in user
func (h *PasskeyHandler) VerifyInit(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	wAuthn, err := h.passkeyService.GetWebAuthn(r.Context(), r)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "初始化 WebAuthn 失败"})
		return
	}

	credentials, err := h.passkeyService.GetUserCredentials(r.Context(), user.ID)
	if err != nil {
		log.Printf("[PASSKEY] failed to get user credentials: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取凭证失败"})
		return
	}

	if len(credentials) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户未绑定通行密钥，无法使用其进行验证"})
		return
	}

	userWrapper := &service.WebAuthnUserWrapper{
		User:        user,
		Credentials: credentials,
	}

	options, sessionData, err := wAuthn.BeginLogin(userWrapper, webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		log.Printf("[PASSKEY] failed to begin login for verification: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "开始通行密钥验证失败"})
		return
	}

	if err := h.setSessionDataCookie(w, r, "passkey_verify_session", "verify", user.ID, sessionData); err != nil {
		log.Printf("[PASSKEY] failed to set cookie: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "存储会话失败"})
		return
	}

	writeJSON(w, http.StatusOK, options)
}

// VerifyConfirm finalizes the WebAuthn assertion/login verification and returns a single-use verify_token
func (h *PasskeyHandler) VerifyConfirm(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	sessionData, err := h.getSessionDataCookie(r, "passkey_verify_session", "verify", user.ID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证会话已过期或无效，请重试"})
		return
	}
	h.clearCookie(w, r, "passkey_verify_session")

	wAuthn, err := h.passkeyService.GetWebAuthn(r.Context(), r)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "初始化 WebAuthn 失败"})
		return
	}

	credentials, err := h.passkeyService.GetUserCredentials(r.Context(), user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取凭证失败"})
		return
	}

	userWrapper := &service.WebAuthnUserWrapper{
		User:        user,
		Credentials: credentials,
	}

	credential, err := wAuthn.FinishLogin(userWrapper, *sessionData, r)
	if err != nil {
		log.Printf("[PASSKEY] failed to finish security verify: %v", err)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证凭证签名失败，请重新尝试"})
		return
	}
	if credential.Authenticator.CloneWarning {
		h.authService.LogAudit(user.ID, "passkey_clone_warning", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"credential_id": base64.URLEncoding.EncodeToString(credential.ID),
		})
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "检测到异常通行密钥计数器（疑似克隆凭证），已拒绝验证"})
		return
	}
	if err := h.passkeyService.UpdatePasskeyCredential(r.Context(), user.ID, credential); err != nil {
		log.Printf("[PASSKEY] failed to update credential sign count: %v", err)
	}

	deviceID := h.getOrSetDeviceID(w, r)
	verifyToken, err := h.authService.GenerateSecurityVerifyToken(user.ID, deviceID)
	if err != nil {
		log.Printf("[PASSKEY] failed to generate security verify token: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "生成安全校验凭证失败"})
		return
	}

	h.authService.LogAudit(user.ID, "security_verify_passkey", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"credential_id": base64.URLEncoding.EncodeToString(credential.ID),
		"device_id":     deviceID,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":      "通行密钥验证成功",
		"verify_token": verifyToken,
	})
}

// Login2FAInit initializes a WebAuthn login assertion specifically for 2FA verification.
func (h *PasskeyHandler) Login2FAInit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID    string `json:"user_id"`
		TempToken string `json:"temp_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}

	if req.UserID == "" || req.TempToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}

	// 1. Fetch user from DB
	// 1 & 2. Fetch user and validate temp token (strictly verify purpose)
	deviceID := h.getOrSetDeviceID(w, r)
	verifiedUser, verr := h.authService.VerifyTwoFactorTempToken(req.UserID, req.TempToken, deviceID, service.TempTokenPurposeVerify)
	if verr != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": sanitizeError(verr)})
		return
	}
	user := *verifiedUser

	// 3. Initialize WebAuthn assertion (restricting to this user's credentials)
	wAuthn, err := h.passkeyService.GetWebAuthn(r.Context(), r)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "初始化 WebAuthn 失败"})
		return
	}

	credentials, err := h.passkeyService.GetUserCredentials(r.Context(), user.ID)
	if err != nil {
		log.Printf("[PASSKEY] failed to get user credentials: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取凭证失败"})
		return
	}

	if len(credentials) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "用户未绑定通行密钥，无法使用其进行两步验证"})
		return
	}

	userWrapper := &service.WebAuthnUserWrapper{
		User:        &user,
		Credentials: credentials,
	}

	options, sessionData, err := wAuthn.BeginLogin(userWrapper, webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		log.Printf("[PASSKEY] failed to begin login for 2FA: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "开始通行密钥两步验证失败"})
		return
	}

	if err := h.setSessionDataCookie(w, r, "passkey_2fa_session", "2fa", user.ID, sessionData); err != nil {
		log.Printf("[PASSKEY] failed to set cookie: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "存储会话失败"})
		return
	}

	writeJSON(w, http.StatusOK, options)
}

// Login2FAConfirm finalizes the WebAuthn login assertion specifically for 2FA verification.
func (h *PasskeyHandler) Login2FAConfirm(w http.ResponseWriter, r *http.Request) {
	userID := r.URL.Query().Get("user_id")
	tempToken := r.URL.Query().Get("temp_token")

	if userID == "" || tempToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "参数不足"})
		return
	}

	sessionData, err := h.getSessionDataCookie(r, "passkey_2fa_session", "2fa", userID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证会话已过期或无效，请重试"})
		return
	}
	h.clearCookie(w, r, "passkey_2fa_session")

	// 1 & 2. Fetch user and validate temp token (strictly verify purpose)
	deviceID := h.getOrSetDeviceID(w, r)
	verifiedUser, verr := h.authService.VerifyTwoFactorTempToken(userID, tempToken, deviceID, service.TempTokenPurposeVerify)
	if verr != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": sanitizeError(verr)})
		return
	}
	user := *verifiedUser

	// 3. Finish WebAuthn login assertion
	wAuthn, err := h.passkeyService.GetWebAuthn(r.Context(), r)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "初始化 WebAuthn 失败"})
		return
	}

	credentials, err := h.passkeyService.GetUserCredentials(r.Context(), user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取凭证失败"})
		return
	}

	userWrapper := &service.WebAuthnUserWrapper{
		User:        &user,
		Credentials: credentials,
	}

	credential, err := wAuthn.FinishLogin(userWrapper, *sessionData, r)
	if err != nil {
		log.Printf("[PASSKEY] failed to finish 2FA verify: %v", err)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证凭证签名失败，请重新尝试"})
		return
	}
	if credential.Authenticator.CloneWarning {
		h.authService.LogAudit(user.ID, "passkey_clone_warning", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"credential_id": base64.URLEncoding.EncodeToString(credential.ID),
		})
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "检测到异常通行密钥计数器（疑似克隆凭证），已拒绝验证"})
		return
	}
	if err := h.passkeyService.UpdatePasskeyCredential(r.Context(), user.ID, credential); err != nil {
		log.Printf("[PASSKEY] failed to update credential sign count: %v", err)
	}

	// 4. Verification successful, clear 2FA temp token (and restore account if within deletion grace period)
	passkeyClear := map[string]interface{}{
		"two_factor_temp_token":            "",
		"two_factor_temp_token_expires_at": nil,
	}
	if user.DeletionScheduledAt != nil {
		if time.Now().After(*user.DeletionScheduledAt) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
			return
		}
		passkeyClear["deletion_scheduled_at"] = nil
		user.DeletionScheduledAt = nil
	}
	h.db.Model(&user).Updates(passkeyClear)

	// 5. Create session
	app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, "")
	sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
	session, err := h.authService.CreateSessionWithOptions(user.ID, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建会话失败"})
		return
	}

	// Set session cookie（独立应用流不覆写门户 sso_session）
	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "login_2fa_passkey", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"credential_id": base64.URLEncoding.EncodeToString(credential.ID),
		"device_id":     deviceID,
		"session_type":  session.SessionType,
	})

	// Generate JWT access token
	tokenService := service.NewTokenService(h.db, h.cfg)
	accessToken, err := tokenService.GenerateAccessToken(&user, session.ID, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":       "登录成功",
		"user":          user,
		"access_token":  accessToken,
		"session_id":    session.ID,
		"app_auth_flow": isAppFlow,
	})
}

// BindSocialConfirm handles POST /api/social/bind-exist/passkey/confirm.
func (h *PasskeyHandler) BindSocialConfirm(w http.ResponseWriter, r *http.Request) {
	tempToken := r.URL.Query().Get("temp_token")
	if tempToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 temp_token 临时凭证"})
		return
	}

	tempLogin, err := h.authService.GetTempSocialLogin(tempToken)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	sessionData, err := h.getSessionDataCookie(r, "passkey_auth_session", "login", "")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "登录会话已过期或无效，请重试"})
		return
	}
	h.clearCookie(w, r, "passkey_auth_session")

	wAuthn, err := h.passkeyService.GetWebAuthn(r.Context(), r)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "初始化 WebAuthn 失败"})
		return
	}

	var authenticatedUser *database.User
	var credential *webauthn.Credential

	if len(sessionData.UserID) > 0 {
		// 定向登录会话（LoginInit 传入了 identifier 且调用 BeginLogin）必须走 FinishLogin
		var targetUser database.User
		targetUserID := string(sessionData.UserID)
		if err := h.db.WithContext(r.Context()).First(&targetUser, "id = ?", targetUserID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				writeJSON(w, http.StatusNotFound, map[string]string{
					"error": "未找到对应的通行密钥凭证，该凭证可能已被移除",
					"code":  "credential_not_found",
				})
				return
			}
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "查询登录用户失败"})
			return
		}
		credentials, err := h.passkeyService.GetUserCredentials(r.Context(), targetUser.ID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取凭证失败"})
			return
		}
		userWrapper := &service.WebAuthnUserWrapper{
			User:        &targetUser,
			Credentials: credentials,
		}
		credential, err = wAuthn.FinishLogin(userWrapper, *sessionData, r)
		if err != nil {
			log.Printf("[PASSKEY] failed to finish targeted login: %v", err)
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证凭证签名失败，请重新尝试"})
			return
		}
		authenticatedUser = &targetUser
	} else {
		userHandler := func(rawID, userHandle []byte) (webauthn.User, error) {
			var userID string
			if len(userHandle) > 0 {
				userID = string(userHandle)
			} else {
				idStr := strings.TrimRight(base64.URLEncoding.EncodeToString(rawID), "=")
				var pk database.UserPasskey
				if err := h.db.WithContext(r.Context()).First(&pk, "id = ?", idStr).Error; err != nil {
					if errors.Is(err, gorm.ErrRecordNotFound) {
						return nil, fmt.Errorf("%w: %v", errPasskeyCredentialNotFound, err)
					}
					return nil, fmt.Errorf("未找到对应的通行密钥凭证：%w", err)
				}
				userID = pk.UserID
			}

			var user database.User
			if err := h.db.WithContext(r.Context()).First(&user, "id = ?", userID).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return nil, fmt.Errorf("%w: %v", errPasskeyCredentialNotFound, err)
				}
				return nil, err
			}

			credentials, err := h.passkeyService.GetUserCredentials(r.Context(), user.ID)
			if err != nil {
				return nil, err
			}

			authenticatedUser = &user

			return &service.WebAuthnUserWrapper{
				User:        &user,
				Credentials: credentials,
			}, nil
		}

		credential, err = wAuthn.FinishDiscoverableLogin(userHandler, *sessionData, r)
		if err != nil {
			log.Printf("[PASSKEY] failed to finish discoverable login: %v", err)
			if errors.Is(err, errPasskeyCredentialNotFound) {
				writeJSON(w, http.StatusNotFound, map[string]string{
					"error": "未找到对应的通行密钥凭证，该凭证可能已被移除",
					"code":  "credential_not_found",
				})
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "验证凭证签名失败，请重新尝试"})
			return
		}
	}

	if authenticatedUser == nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "未找到对应的登录用户"})
		return
	}

	user := *authenticatedUser

	if credential.Authenticator.CloneWarning {
		h.authService.LogAudit(user.ID, "passkey_clone_warning", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"credential_id": base64.URLEncoding.EncodeToString(credential.ID),
		})
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "检测到异常通行密钥计数器（疑似克隆凭证），已拒绝登录"})
		return
	}
	if err := h.passkeyService.UpdatePasskeyCredential(r.Context(), user.ID, credential); err != nil {
		log.Printf("[PASSKEY] failed to update credential sign count: %v", err)
	}

	if !user.IsActive {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "账号已被禁用"})
		return
	}

	// Link the social identity
	var providerData map[string]interface{}
	_ = json.Unmarshal([]byte(tempLogin.ProviderData), &providerData)
	userInfo := &provider.UserInfo{
		ProviderUserID: tempLogin.ProviderUserID,
		Email:          tempLogin.ProviderEmail,
		Name:           tempLogin.ProviderName,
		AvatarURL:      tempLogin.ProviderAvatar,
		RawData:        providerData,
	}

	deviceID := h.getOrSetDeviceID(w, r)
	app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, "")
	sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
	_, session, err := h.authService.LinkSocialIdentity(user.ID, tempLogin.Provider, userInfo, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "关联账号失败，请稍后重试"})
		return
	}

	_ = h.authService.DeleteTempSocialLogin(tempToken)

	// Set session cookie（独立应用流不覆写门户 sso_session）
	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "social_bind_passkey", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"credential_id": base64.URLEncoding.EncodeToString(credential.ID),
		"provider":      tempLogin.Provider,
		"session_type":  session.SessionType,
	})

	// Generate JWT access token
	tokenService := service.NewTokenService(h.db, h.cfg)
	accessToken, err := tokenService.GenerateAccessToken(&user, session.ID, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "会话凭证生成失败"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":       "绑定并登录成功",
		"user":          user,
		"access_token":  accessToken,
		"session_id":    session.ID,
		"app_auth_flow": isAppFlow,
	})
}
