package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
)

const relayConfirmCookieName = "relay_confirm_token"

func setRelayConfirmCookie(w http.ResponseWriter, r *http.Request, rawConfirmToken string) {
	cookieSecure := !isLocalhost(r)
	http.SetCookie(w, &http.Cookie{
		Name:     relayConfirmCookieName,
		Value:    rawConfirmToken,
		Path:     "/",
		MaxAge:   int(service.LoginRelayTTL.Seconds()),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   cookieSecure,
	})
}

func clearRelayConfirmCookie(w http.ResponseWriter, r *http.Request) {
	cookieSecure := !isLocalhost(r)
	http.SetCookie(w, &http.Cookie{
		Name:     relayConfirmCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   cookieSecure,
	})
}

func readRelayConfirmCookie(r *http.Request) string {
	cookie, err := r.Cookie(relayConfirmCookieName)
	if err != nil || cookie == nil {
		return ""
	}
	return cookie.Value
}

func effectiveRelayStatus(relay *database.LoginRelay) string {
	if relay == nil {
		return "expired"
	}
	if time.Now().After(relay.ExpiresAt) && relay.Status != "consumed" && relay.Status != "denied" {
		return "expired"
	}
	return relay.Status
}

func relayCooldownRemainingMs(relay *database.LoginRelay) int64 {
	if relay == nil || relay.Status != "awaiting_confirm" || relay.ConfirmReadyAt == nil {
		return 0
	}
	rem := time.Until(*relay.ConfirmReadyAt)
	if rem <= 0 {
		return 0
	}
	return rem.Milliseconds()
}

func (h *AuthHandler) buildRelayDetailResponse(r *http.Request, relay *database.LoginRelay, rawConfirmToken string, currentUser *database.User) map[string]interface{} {
	status := effectiveRelayStatus(relay)
	var actingUserID string
	if currentUser != nil {
		actingUserID = currentUser.ID
	}

	canConfirm := false
	if status == "awaiting_confirm" {
		canConfirm = h.authService.CanConfirmLoginRelay(relay, rawConfirmToken, actingUserID)
	}

	resp := map[string]interface{}{
		"id":                    relay.ID,
		"provider":              relay.Provider,
		"auth_provider":         relay.AuthProvider,
		"status":                status,
		"requester_ip":          MaskIP(relay.RequesterIP),
		"requester_ua":          relay.RequesterUA,
		"requester_location":    relay.RequesterLocation,
		"cooldown_seconds":      int(service.LoginRelayCooldown.Seconds()),
		"cooldown_remaining_ms": relayCooldownRemainingMs(relay),
		"can_confirm":           canConfirm,
		"expires_at":            relay.ExpiresAt.Format(time.RFC3339),
	}

	if relay.ConfirmReadyAt != nil {
		resp["confirm_ready_at"] = relay.ConfirmReadyAt.Format(time.RFC3339)
	}

	// 当即将确认或待确认时，仅在授权端持有凭证或已登录为目标用户时展示待授权用户卡片
	if relay.UserID != "" && (canConfirm || (actingUserID != "" && actingUserID == relay.UserID)) {
		if targetUser, err := h.authService.GetUserByID(relay.UserID); err == nil && targetUser != nil {
			resp["target_user"] = map[string]interface{}{
				"id":           targetUser.ID,
				"username":     targetUser.Username,
				"display_name": targetUser.DisplayName,
				"avatar_url":   targetUser.AvatarURL,
			}
		}
	}

	// 若目标浏览器本身已有 SSO 登录态，返回当前登录用户摘要便于一键复用进入 3 秒冷静期
	if currentUser != nil {
		resp["current_user"] = map[string]interface{}{
			"id":           currentUser.ID,
			"username":     currentUser.Username,
			"display_name": currentUser.DisplayName,
			"avatar_url":   currentUser.AvatarURL,
		}
	}

	// 提供当前启用的第三方渠道清单供授权端选择
	var configs []database.SocialConfig
	var activeProviders []string
	if err := h.db.Where("is_active = ?", true).Find(&configs).Error; err == nil {
		for _, c := range configs {
			activeProviders = append(activeProviders, c.Provider)
		}
	}
	resp["active_providers"] = activeProviders
	return resp
}

// CreateLoginRelay 处理 POST /api/auth/relay/create，由未登录端生成跨端授权链接。
func (h *AuthHandler) CreateLoginRelay(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Provider string `json:"provider"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&req)
	}

	relay, pollToken, err := h.authService.CreateLoginRelay(req.Provider, ExtractIP(r), r.UserAgent())
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"relay_id":   relay.ID,
		"poll_token": pollToken,
		"relay_path": "/auth/relay?id=" + relay.ID,
		"provider":   relay.Provider,
		"expires_at": relay.ExpiresAt.Format(time.RFC3339),
	})
}

// PollLoginRelay 处理 POST /api/auth/relay/poll，由发起端持 poll_token 轮询授权进度。
func (h *AuthHandler) PollLoginRelay(w http.ResponseWriter, r *http.Request) {
	var req struct {
		PollToken string `json:"poll_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.PollToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 poll_token 参数"})
		return
	}

	relay, err := h.authService.GetLoginRelayByPollToken(req.PollToken)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": sanitizeError(err)})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"status":                effectiveRelayStatus(relay),
		"auth_provider":         relay.AuthProvider,
		"cooldown_remaining_ms": relayCooldownRemainingMs(relay),
		"expires_at":            relay.ExpiresAt.Format(time.RFC3339),
	})
}

// ConsumeLoginRelay 处理 POST /api/auth/relay/consume，发起端领取已确认的登录会话（保留 2FA 策略）。
func (h *AuthHandler) ConsumeLoginRelay(w http.ResponseWriter, r *http.Request) {
	var req struct {
		PollToken string `json:"poll_token"`
		Redirect  string `json:"redirect"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.PollToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 poll_token 参数"})
		return
	}

	deviceID := h.getOrSetDeviceID(w, r)
	app, platform, isAppFlow := resolveAppFlowForLogin(h.db, h.cfg, r, req.Redirect)
	sessOpts := buildSessionCreateOptions(app, platform, isAppFlow)
	user, session, relay, err := h.authService.ConsumeLoginRelay(req.PollToken, ExtractIP(r), r.UserAgent(), deviceID, sessOpts)
	if err != nil {
		var tfErr *service.TwoFactorError
		if errors.As(err, &tfErr) {
			h.authService.LogAudit(tfErr.UserID, "relay_login", ExtractIP(r), r.UserAgent(), map[string]interface{}{
				"relay_id":      relay.ID,
				"auth_provider": relay.AuthProvider,
				"requires_2fa":  true,
				"device_id":     deviceID,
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
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	accessToken, err := h.tokenService.GenerateAccessToken(user, session.TokenHash, "")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "生成访问凭证失败"})
		return
	}

	setFlowSessionCookie(w, r, h.db, h.cfg, session, h.authService.GetSessionExpiry())

	h.authService.LogAudit(user.ID, "relay_login", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"relay_id":      relay.ID,
		"auth_provider": relay.AuthProvider,
		"device_id":     deviceID,
		"session_type":  session.SessionType,
	})

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":       "登录成功",
		"user":          user,
		"access_token":  accessToken,
		"session_id":    session.ID,
		"app_auth_flow": isAppFlow,
	})
}

// GetLoginRelay 处理 GET /api/auth/relay/{id}，返回授权端页面所需的请求来源信息、冷静期倒计时与当前登录态。
func (h *AuthHandler) GetLoginRelay(w http.ResponseWriter, r *http.Request) {
	relayID := chi.URLParam(r, "id")
	relay, err := h.authService.GetLoginRelayByID(relayID)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": sanitizeError(err)})
		return
	}

	currentUser := middleware.UserFromContext(r.Context())
	rawConfirmToken := readRelayConfirmCookie(r)
	writeJSON(w, http.StatusOK, h.buildRelayDetailResponse(r, relay, rawConfirmToken, currentUser))
}

// PrepareLoginRelay 处理 POST /api/auth/relay/{id}/prepare，
// 允许已在目标浏览器登录 SSO 的用户直接以当前账号进入 3 秒冷静期二次确认阶段。
func (h *AuthHandler) PrepareLoginRelay(w http.ResponseWriter, r *http.Request) {
	relayID := chi.URLParam(r, "id")
	currentUser := middleware.UserFromContext(r.Context())
	if currentUser == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "请先登录账号"})
		return
	}

	relay, rawConfirmToken, err := h.authService.AttachRelayIdentity(relayID, currentUser.ID, "session")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	setRelayConfirmCookie(w, r, rawConfirmToken)
	writeJSON(w, http.StatusOK, h.buildRelayDetailResponse(r, relay, rawConfirmToken, currentUser))
}

// ApproveLoginRelay 处理 POST /api/auth/relay/{id}/approve，
// 强校验身份凭证与服务端 3 秒冷静期；冷静期内拒绝放行并返回 425 与剩余毫秒数。
func (h *AuthHandler) ApproveLoginRelay(w http.ResponseWriter, r *http.Request) {
	relayID := chi.URLParam(r, "id")
	currentUser := middleware.UserFromContext(r.Context())
	var actingUserID string
	if currentUser != nil {
		actingUserID = currentUser.ID
	}
	rawConfirmToken := readRelayConfirmCookie(r)

	relay, err := h.authService.ApproveLoginRelay(relayID, rawConfirmToken, actingUserID)
	if err != nil {
		var cooldownErr *service.RelayCooldownError
		if errors.As(err, &cooldownErr) {
			writeJSON(w, http.StatusTooEarly, map[string]interface{}{
				"error":        cooldownErr.Error(),
				"remaining_ms": cooldownErr.Remaining.Milliseconds(),
			})
			return
		}
		if errors.Is(err, service.ErrRelayConfirmUnauthorized) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": sanitizeError(err)})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	clearRelayConfirmCookie(w, r)

	h.authService.LogAudit(relay.UserID, "relay_login_approve", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"relay_id":      relay.ID,
		"auth_provider": relay.AuthProvider,
		"requester_ip":  MaskIP(relay.RequesterIP),
		"requester_ua":  relay.RequesterUA,
	})

	writeJSON(w, http.StatusOK, map[string]string{"message": "已确认授权登录"})
}

// DenyLoginRelay 处理 POST /api/auth/relay/{id}/deny，拒绝该次跨端登录并立即作废链接。
func (h *AuthHandler) DenyLoginRelay(w http.ResponseWriter, r *http.Request) {
	relayID := chi.URLParam(r, "id")
	currentUser := middleware.UserFromContext(r.Context())
	var actingUserID string
	if currentUser != nil {
		actingUserID = currentUser.ID
	}
	rawConfirmToken := readRelayConfirmCookie(r)

	relay, err := h.authService.DenyLoginRelay(relayID, rawConfirmToken, actingUserID)
	if err != nil {
		if errors.Is(err, service.ErrRelayConfirmUnauthorized) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": sanitizeError(err)})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sanitizeError(err)})
		return
	}

	clearRelayConfirmCookie(w, r)

	if relay.UserID != "" {
		h.authService.LogAudit(relay.UserID, "relay_login_deny", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"relay_id":      relay.ID,
			"auth_provider": relay.AuthProvider,
			"requester_ip":  MaskIP(relay.RequesterIP),
			"requester_ua":  relay.RequesterUA,
		})
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "已拒绝此次登录请求"})
}
