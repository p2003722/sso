package handler

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/service"

	"gorm.io/gorm"
)

const (
	// accountSlotsCookieName 保存同一浏览器内已登录门户会话令牌列表（HMAC-SHA256 签名，HttpOnly）。
	accountSlotsCookieName = "sso_accounts"
	// maxBrowserAccountSlots 限制单个浏览器最多同时保持的活跃账号槽位数。
	maxBrowserAccountSlots = 5
)

// AccountSlotDTO 是前端多账号切换弹窗与授权页下拉使用的安全账号摘要。
type AccountSlotDTO struct {
	UserID      string `json:"user_id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	Email       string `json:"email"`
	AvatarURL   string `json:"avatar_url"`
	Role        string `json:"role"`
	IsActive    bool   `json:"is_active"`
}

func accountSlotSignKey(cfg *config.Config) string {
	if cfg != nil && cfg.JWTKeyID != "" {
		return "account-slots:" + cfg.JWTKeyID
	}
	return "account-slots:default"
}

func signAccountSlotsPayload(cfg *config.Config, encoded string) string {
	mac := hmac.New(sha256.New, []byte(accountSlotSignKey(cfg)))
	mac.Write([]byte(encoded))
	return hex.EncodeToString(mac.Sum(nil))
}

func dedupeTokens(tokens []string) []string {
	seen := make(map[string]struct{}, len(tokens))
	out := make([]string, 0, len(tokens))
	for _, raw := range tokens {
		tok := strings.TrimSpace(raw)
		if tok == "" {
			continue
		}
		if _, ok := seen[tok]; ok {
			continue
		}
		seen[tok] = struct{}{}
		out = append(out, tok)
	}
	return out
}

func clearAccountSlotsCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     accountSlotsCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})
}

func clearPortalSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     "sso_session",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})
}

// readAccountSlotTokens 读取并验签 sso_accounts 中的会话令牌列表，
// 并自动合并当前 sso_session Cookie，确保升级前的存量登录态平滑纳入多账号列表。
func readAccountSlotTokens(r *http.Request, cfg *config.Config) []string {
	tokens := make([]string, 0, maxBrowserAccountSlots)
	if cookie, err := r.Cookie(accountSlotsCookieName); err == nil && cookie.Value != "" {
		parts := strings.SplitN(cookie.Value, ".", 2)
		if len(parts) == 2 {
			expected := signAccountSlotsPayload(cfg, parts[0])
			if hmac.Equal([]byte(parts[1]), []byte(expected)) {
				if raw, err := base64.RawURLEncoding.DecodeString(parts[0]); err == nil {
					var parsed []string
					if err := json.Unmarshal(raw, &parsed); err == nil {
						tokens = append(tokens, parsed...)
					}
				}
			}
		}
	}

	if activeCookie, err := r.Cookie("sso_session"); err == nil && strings.TrimSpace(activeCookie.Value) != "" {
		tokens = append([]string{strings.TrimSpace(activeCookie.Value)}, tokens...)
	}

	return dedupeTokens(tokens)
}

func writeAccountSlotTokens(w http.ResponseWriter, r *http.Request, cfg *config.Config, tokens []string, expiry time.Duration) {
	cleaned := dedupeTokens(tokens)
	if len(cleaned) > maxBrowserAccountSlots {
		cleaned = cleaned[:maxBrowserAccountSlots]
	}
	if len(cleaned) == 0 {
		clearAccountSlotsCookie(w, r)
		return
	}
	payloadBytes, err := json.Marshal(cleaned)
	if err != nil {
		return
	}
	encoded := base64.RawURLEncoding.EncodeToString(payloadBytes)
	sig := signAccountSlotsPayload(cfg, encoded)

	maxAge := int(expiry.Seconds())
	if maxAge <= 0 {
		maxAge = 7 * 24 * 60 * 60
	}
	http.SetCookie(w, &http.Cookie{
		Name:     accountSlotsCookieName,
		Value:    encoded + "." + sig,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   !isLocalhost(r),
	})
}

func removeTokenFromAccountSlots(w http.ResponseWriter, r *http.Request, cfg *config.Config, targetToken string, expiry time.Duration) {
	targetToken = strings.TrimSpace(targetToken)
	if targetToken == "" {
		return
	}
	existing := readAccountSlotTokens(r, cfg)
	kept := make([]string, 0, len(existing))
	for _, tok := range existing {
		if tok != targetToken {
			kept = append(kept, tok)
		}
	}
	writeAccountSlotTokens(w, r, cfg, kept, expiry)
}

// rememberPortalSessionInSlots 在门户会话登录或切换成功时，同时更新 sso_session 与 sso_accounts：
// - 自动剔除已失效、过期、独立应用型以及同一用户的旧门户令牌；
// - 新会话置于头部，最多保留 maxBrowserAccountSlots 个账号。
func rememberPortalSessionInSlots(
	w http.ResponseWriter,
	r *http.Request,
	db *gorm.DB,
	cfg *config.Config,
	newSession *database.Session,
	expiry time.Duration,
) {
	if newSession == nil || strings.TrimSpace(newSession.TokenHash) == "" {
		return
	}
	existing := readAccountSlotTokens(r, cfg)
	next := make([]string, 0, maxBrowserAccountSlots)
	next = append(next, newSession.TokenHash)

	now := time.Now()
	for _, tok := range existing {
		if tok == newSession.TokenHash {
			continue
		}
		if db != nil {
			var sess database.Session
			h := sha256.Sum256([]byte(tok))
			hashed := hex.EncodeToString(h[:])
			if err := db.Where("token_hash = ? AND expires_at > ?", hashed, now).First(&sess).Error; err != nil {
				continue
			}
			if sess.SessionType == service.SessionTypeApp {
				continue
			}
			if sess.UserID == newSession.UserID {
				continue
			}
		}
		next = append(next, tok)
		if len(next) >= maxBrowserAccountSlots {
			break
		}
	}

	setSessionCookie(w, r, newSession.TokenHash, expiry)
	writeAccountSlotTokens(w, r, cfg, next, expiry)
}

func (h *AuthHandler) extractVerifiedDeviceID(r *http.Request) string {
	cookie, err := r.Cookie("device_id")
	if err != nil || cookie == nil {
		return ""
	}
	if deviceID, valid := h.authService.VerifyDeviceID(cookie.Value); valid {
		return deviceID
	}
	return ""
}

func (h *AuthHandler) resolveFrontendURLForAvatar() string {
	frontendURL := database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL)
	if frontendURL == "" {
		frontendURL = "http://localhost:3000"
	}
	return strings.TrimSuffix(frontendURL, "/")
}

type validatedSlot struct {
	token   string
	user    *database.User
	session *database.Session
}

func (h *AuthHandler) collectValidSlots(r *http.Request, deviceID string) ([]validatedSlot, bool) {
	rawTokens := readAccountSlotTokens(r, h.cfg)
	seenUsers := make(map[string]struct{}, len(rawTokens))
	valid := make([]validatedSlot, 0, len(rawTokens))
	changed := false

	for _, tok := range rawTokens {
		user, sess, err := h.authService.PeekPortalSession(tok, deviceID)
		if err != nil {
			changed = true
			continue
		}
		if _, exists := seenUsers[user.ID]; exists {
			changed = true
			continue
		}
		seenUsers[user.ID] = struct{}{}
		valid = append(valid, validatedSlot{
			token:   tok,
			user:    user,
			session: sess,
		})
	}

	if len(valid) > maxBrowserAccountSlots {
		valid = valid[:maxBrowserAccountSlots]
		changed = true
	}
	return valid, changed
}

func (h *AuthHandler) buildAccountSlotDTOs(slots []validatedSlot, activeUserID string) []AccountSlotDTO {
	frontendURL := h.resolveFrontendURLForAvatar()
	activeList := make([]AccountSlotDTO, 0, 1)
	others := make([]AccountSlotDTO, 0, len(slots))

	for _, s := range slots {
		dto := AccountSlotDTO{
			UserID:      s.user.ID,
			Username:    s.user.Username,
			DisplayName: s.user.DisplayName,
			Email:       s.user.Email,
			AvatarURL:   FormatAvatarURL(s.user.AvatarURL, frontendURL),
			Role:        s.user.Role,
			IsActive:    activeUserID != "" && s.user.ID == activeUserID,
		}
		if dto.IsActive {
			activeList = append(activeList, dto)
		} else {
			others = append(others, dto)
		}
	}
	return append(activeList, others...)
}

func (h *AuthHandler) formatUserForResponse(user *database.User) database.User {
	userCopy := *user
	userCopy.AvatarURL = FormatAvatarURL(userCopy.AvatarURL, h.resolveFrontendURLForAvatar())
	return userCopy
}

func (h *AuthHandler) findActiveUserIDFromSlots(r *http.Request, slots []validatedSlot) string {
	activeCookie, err := r.Cookie("sso_session")
	if err != nil || strings.TrimSpace(activeCookie.Value) == "" {
		return ""
	}
	activeToken := strings.TrimSpace(activeCookie.Value)
	for _, s := range slots {
		if s.token == activeToken {
			return s.user.ID
		}
	}
	return ""
}

// countValidPortalAccounts 只读统计当前浏览器内有效且已去重的门户账号槽位数，
// 供 OAuth 授权入口决定是否先展示「选择账号」步骤（不影响独立应用会话）。
func countValidPortalAccounts(r *http.Request, cfg *config.Config, authSvc *service.AuthService) int {
	if authSvc == nil {
		return 0
	}
	var deviceID string
	if cookie, err := r.Cookie("device_id"); err == nil && cookie != nil {
		if raw, valid := authSvc.VerifyDeviceID(cookie.Value); valid {
			deviceID = raw
		}
	}
	tokens := readAccountSlotTokens(r, cfg)
	seen := make(map[string]struct{}, len(tokens))
	for _, tok := range tokens {
		u, _, err := authSvc.PeekPortalSession(tok, deviceID)
		if err != nil || u == nil {
			continue
		}
		seen[u.ID] = struct{}{}
	}
	return len(seen)
}

// ListAccounts handles GET /api/auth/accounts：返回当前浏览器内所有有效门户账号槽位及活跃账号标识。
func (h *AuthHandler) ListAccounts(w http.ResponseWriter, r *http.Request) {
	deviceID := h.extractVerifiedDeviceID(r)
	slots, changed := h.collectValidSlots(r, deviceID)
	if changed {
		tokens := make([]string, 0, len(slots))
		for _, s := range slots {
			tokens = append(tokens, s.token)
		}
		writeAccountSlotTokens(w, r, h.cfg, tokens, h.authService.GetSessionExpiry())
	}

	activeUserID := h.findActiveUserIDFromSlots(r, slots)
	accounts := h.buildAccountSlotDTOs(slots, activeUserID)

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"active_user_id": activeUserID,
		"max_accounts":   maxBrowserAccountSlots,
		"accounts":       accounts,
	})
}

// SwitchAccount handles POST /api/auth/accounts/switch：在已验证槽位间无感切换当前活跃账号。
func (h *AuthHandler) SwitchAccount(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID string `json:"user_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}
	req.UserID = strings.TrimSpace(req.UserID)
	if req.UserID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请指定要切换的目标账号"})
		return
	}

	deviceID := h.extractVerifiedDeviceID(r)
	slots, changed := h.collectValidSlots(r, deviceID)

	var target *validatedSlot
	for i := range slots {
		if slots[i].user.ID == req.UserID {
			target = &slots[i]
			break
		}
	}

	if target == nil {
		if changed {
			tokens := make([]string, 0, len(slots))
			for _, s := range slots {
				tokens = append(tokens, s.token)
			}
			writeAccountSlotTokens(w, r, h.cfg, tokens, h.authService.GetSessionExpiry())
		}
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "该账号会话已过期，请重新登录"})
		return
	}

	// 切换时刷新活跃时间并按需滑动续期，同时严格复用 ValidateSession 的设备指纹校验
	refreshedUser, refreshedSess, _, err := h.authService.ValidateSession(target.token, ExtractIP(r), deviceID)
	if err != nil {
		remaining := make([]string, 0, len(slots))
		for _, s := range slots {
			if s.token != target.token {
				remaining = append(remaining, s.token)
			}
		}
		writeAccountSlotTokens(w, r, h.cfg, remaining, h.authService.GetSessionExpiry())
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "该账号会话已失效，请重新登录"})
		return
	}

	// 将目标令牌置顶写回 sso_accounts，并覆盖 sso_session 为新活跃账号
	orderedSlots := make([]validatedSlot, 0, len(slots))
	orderedTokens := make([]string, 0, len(slots))
	orderedSlots = append(orderedSlots, validatedSlot{token: target.token, user: refreshedUser, session: refreshedSess})
	orderedTokens = append(orderedTokens, target.token)
	for _, s := range slots {
		if s.token == target.token {
			continue
		}
		orderedSlots = append(orderedSlots, s)
		orderedTokens = append(orderedTokens, s.token)
	}

	expiry := h.authService.GetSessionExpiry()
	setSessionCookie(w, r, target.token, expiry)
	writeAccountSlotTokens(w, r, h.cfg, orderedTokens, expiry)

	h.authService.LogAudit(refreshedUser.ID, "account_switched", ExtractIP(r), r.UserAgent(), map[string]interface{}{
		"target_user_id": refreshedUser.ID,
		"session_id":     refreshedSess.ID,
	})

	userCopy := h.formatUserForResponse(refreshedUser)
	var pkCount int64
	h.db.Model(&database.UserPasskey{}).Where("user_id = ?", refreshedUser.ID).Count(&pkCount)

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":        "已切换活跃账号",
		"active_user_id": refreshedUser.ID,
		"user": struct {
			database.User
			HasPasskey bool `json:"has_passkey"`
		}{
			User:       userCopy,
			HasPasskey: pkCount > 0,
		},
		"accounts": h.buildAccountSlotDTOs(orderedSlots, refreshedUser.ID),
	})
}

// LogoutAccount handles POST /api/auth/accounts/logout-one：退出指定账号（若退出当前活跃账号且有剩余槽位，自动切至下一账号）。
func (h *AuthHandler) LogoutAccount(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UserID string `json:"user_id"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&req)
	}
	req.UserID = strings.TrimSpace(req.UserID)

	deviceID := h.extractVerifiedDeviceID(r)
	slots, _ := h.collectValidSlots(r, deviceID)
	activeUserID := h.findActiveUserIDFromSlots(r, slots)

	targetUserID := req.UserID
	if targetUserID == "" {
		targetUserID = activeUserID
	}

	remainingSlots := make([]validatedSlot, 0, len(slots))
	remainingTokens := make([]string, 0, len(slots))
	revokedCount := 0
	var revokedUserID string

	for _, s := range slots {
		if targetUserID != "" && s.user.ID == targetUserID {
			if h.tokenService != nil {
				h.tokenService.TriggerBackchannelLogout([]string{s.session.ID})
			}
			_ = h.authService.Logout(s.session.ID)
			revokedCount++
			revokedUserID = s.user.ID
			continue
		}
		remainingSlots = append(remainingSlots, s)
		remainingTokens = append(remainingTokens, s.token)
	}

	// 同时清理 sso_accounts 中同用户的其他过期/重复残留令牌（如未命中 valid 的当前 sso_session）
	if targetUserID == "" || revokedCount == 0 {
		if activeCookie, err := r.Cookie("sso_session"); err == nil && strings.TrimSpace(activeCookie.Value) != "" {
			if user, sess, err := h.authService.PeekPortalSession(activeCookie.Value, deviceID); err == nil && (targetUserID == "" || user.ID == targetUserID) {
				if h.tokenService != nil {
					h.tokenService.TriggerBackchannelLogout([]string{sess.ID})
				}
				_ = h.authService.Logout(sess.ID)
				revokedCount++
				revokedUserID = user.ID
			}
		}
	}

	if revokedUserID != "" {
		h.authService.LogAudit(revokedUserID, "logout", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"client_name":  "SSO 用户中心",
			"session_type": service.SessionTypePortal,
		})
	}

	expiry := h.authService.GetSessionExpiry()
	switchedToUserID := ""
	nextActiveUserID := activeUserID

	if targetUserID != "" && targetUserID == activeUserID || targetUserID == "" {
		if len(remainingSlots) > 0 {
			nextSlot := remainingSlots[0]
			setSessionCookie(w, r, nextSlot.token, expiry)
			writeAccountSlotTokens(w, r, h.cfg, remainingTokens, expiry)
			switchedToUserID = nextSlot.user.ID
			nextActiveUserID = nextSlot.user.ID
		} else {
			clearPortalSessionCookie(w, r)
			clearAccountSlotsCookie(w, r)
			nextActiveUserID = ""
		}
	} else {
		writeAccountSlotTokens(w, r, h.cfg, remainingTokens, expiry)
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message":             "已退出指定账号",
		"revoked":             revokedCount,
		"switched_to_user_id": switchedToUserID,
		"active_user_id":      nextActiveUserID,
		"accounts":            h.buildAccountSlotDTOs(remainingSlots, nextActiveUserID),
	})
}

// LogoutAllAccounts handles POST /api/auth/accounts/logout-all：退出当前浏览器内的所有已登录账号并清除全部槽位 Cookie。
func (h *AuthHandler) LogoutAllAccounts(w http.ResponseWriter, r *http.Request) {
	rawTokens := readAccountSlotTokens(r, h.cfg)
	revokedCount := 0
	seenSessions := make(map[string]struct{}, len(rawTokens))

	for _, tok := range rawTokens {
		hSum := sha256.Sum256([]byte(tok))
		tokenHash := hex.EncodeToString(hSum[:])
		var sess database.Session
		if err := h.db.Where("token_hash = ?", tokenHash).First(&sess).Error; err != nil {
			continue
		}
		if sess.SessionType == service.SessionTypeApp {
			continue
		}
		if _, dup := seenSessions[sess.ID]; dup {
			continue
		}
		seenSessions[sess.ID] = struct{}{}
		if h.tokenService != nil {
			h.tokenService.TriggerBackchannelLogout([]string{sess.ID})
		}
		_ = h.authService.Logout(sess.ID)
		h.authService.LogAudit(sess.UserID, "logout", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"client_name":  "SSO 用户中心",
			"session_type": service.SessionTypePortal,
			"logout_all":   true,
		})
		revokedCount++
	}

	clearPortalSessionCookie(w, r)
	clearAccountSlotsCookie(w, r)

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message": "已退出所有账号",
		"revoked": revokedCount,
	})
}
