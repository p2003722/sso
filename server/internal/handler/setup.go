package handler

import (
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func isAllowedSetupOrigin(origin string, r *http.Request, configuredFrontendURL string, isDev bool) bool {
	norm := strings.TrimRight(strings.ToLower(strings.TrimSpace(origin)), "/")
	if norm == "" || norm == "null" {
		return false
	}
	if fu := strings.TrimRight(strings.ToLower(strings.TrimSpace(configuredFrontendURL)), "/"); fu != "" && norm == fu {
		return true
	}
	reqHost := strings.ToLower(strings.TrimSpace(r.Host))
	if reqHost != "" && (norm == "http://"+reqHost || norm == "https://"+reqHost) {
		return true
	}
	// 兼容 Next.js proxy.ts 与可信反向代理转发的 X-Forwarded-Host / X-Forwarded-Proto
	if xfh := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); xfh != "" && (isDev || middleware.IsTrustedProxy(r) || isPrivateOrLoopbackIP(r.RemoteAddr)) {
		fwdHost := strings.ToLower(strings.TrimSpace(strings.Split(xfh, ",")[0]))
		if fwdHost != "" && (norm == "http://"+fwdHost || norm == "https://"+fwdHost) {
			return true
		}
	}
	if isDev {
		if u, err := url.Parse(norm); err == nil {
			h := strings.ToLower(u.Hostname())
			if h == "localhost" || h == "127.0.0.1" {
				return true
			}
		}
	}
	return false
}

// ConfigureSetupWizard 启用首次启动可视化初始化向导并注入引导令牌与落盘文件路径。
func (h *AdminHandler) ConfigureSetupWizard(setupToken, tokenFile string) {
	h.setupMu.Lock()
	defer h.setupMu.Unlock()
	h.setupToken = strings.TrimSpace(setupToken)
	h.setupTokenFile = strings.TrimSpace(tokenFile)
	h.setupCompleted = false
}

// NeedsSetup 判断当前实例是否尚未完成初始化（库内无任何用户即需进入 /setup 向导）。
func (h *AdminHandler) NeedsSetup() bool {
	if h == nil || h.db == nil {
		return false
	}
	h.setupMu.Lock()
	if h.setupCompleted {
		h.setupMu.Unlock()
		return false
	}
	h.setupMu.Unlock()

	var count int64
	if err := h.db.Model(&database.User{}).Count(&count).Error; err != nil {
		return false
	}
	if count > 0 {
		h.setupMu.Lock()
		h.setupCompleted = true
		h.setupMu.Unlock()
		return false
	}
	return true
}

// GetSetupStatus handles GET /api/setup/status。
// 为防止反代或 Next.js rewrites 转发到 127.0.0.1 被误判为本机直连而绕过令牌，
// 只要系统尚未初始化，require_token 恒为 true。
func (h *AdminHandler) GetSetupStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	needsSetup := h.NeedsSetup()
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"needs_setup":   needsSetup,
		"require_token": needsSetup,
	})
}

// InitSetup handles POST /api/setup/init，创建内置超级管理员 admin 并保存基础品牌与站点 URL。
func (h *AdminHandler) InitSetup(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	isDev := h.cfg != nil && h.cfg.AppEnv == "development"
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")), "cross-site") {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"code":  "CSRF_BLOCKED",
			"error": "跨站来源校验未通过，已拒绝初始化请求",
		})
		return
	}
	if ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type"))); ct != "" && !strings.HasPrefix(ct, "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{
			"code":  "UNSUPPORTED_MEDIA_TYPE",
			"error": "仅支持 application/json 请求体",
		})
		return
	}

	// 快速短路：未持写锁先拦截已完成状态，防止未初始化期间慢请求阻塞全站 SSR NeedsSetup()
	if !h.NeedsSetup() {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"code":  "SETUP_COMPLETED",
			"error": "系统已完成初始化，请直接登录",
		})
		return
	}

	var req struct {
		SetupToken  string `json:"setup_token"`
		Email       string `json:"email"`
		DisplayName string `json:"display_name"`
		Password    string `json:"password"`
		BrandName   string `json:"brand_name"`
		SiteTitle   string `json:"site_title"`
		FrontendURL string `json:"frontend_url"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求参数格式无效"})
		return
	}

	reqFrontendURL := strings.TrimRight(strings.TrimSpace(req.FrontendURL), "/")
	if reqFrontendURL != "" {
		u, err := url.Parse(reqFrontendURL)
		if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "站点公网 URL 必须是合法的 http:// 或 https:// 地址"})
			return
		}
	}

	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		frontendURL := ""
		if h.cfg != nil {
			frontendURL = h.cfg.FrontendURL
		}
		if !isAllowedSetupOrigin(origin, r, frontendURL, isDev) {
			writeJSON(w, http.StatusForbidden, map[string]string{
				"code":  "CSRF_BLOCKED",
				"error": "跨站来源校验未通过，已拒绝初始化请求",
			})
			return
		}
	}

	h.setupMu.Lock()
	expectedToken := h.setupToken
	completed := h.setupCompleted
	h.setupMu.Unlock()

	if completed {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"code":  "SETUP_COMPLETED",
			"error": "系统已完成初始化，请直接登录",
		})
		return
	}

	provided := strings.TrimSpace(req.SetupToken)
	if expectedToken == "" || subtle.ConstantTimeCompare([]byte(provided), []byte(expectedToken)) != 1 {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"code":  "INVALID_SETUP_TOKEN",
			"error": "初始化引导令牌无效，请查看服务端启动日志或 data/setup_token.txt",
		})
		return
	}

	email := strings.ToLower(strings.TrimSpace(req.Email))
	if email == "" || !strings.Contains(email, "@") || strings.ContainsAny(email, " \r\n\t") {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请输入有效的管理员邮箱地址"})
		return
	}

	displayName := strings.TrimSpace(req.DisplayName)
	if displayName == "" {
		displayName = "Administrator"
	}

	if msg := ValidatePasswordStrength(req.Password); msg != "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": msg})
		return
	}

	settingsToSave := make(map[string]string)
	if strings.TrimSpace(req.BrandName) != "" {
		val, err := service.ValidateBrandingText(service.SettingBrandName, req.BrandName)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		settingsToSave[service.SettingBrandName] = val
	}
	if strings.TrimSpace(req.SiteTitle) != "" {
		val, err := service.ValidateBrandingText(service.SettingSiteTitle, req.SiteTitle)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		settingsToSave[service.SettingSiteTitle] = val
	}
	if reqFrontendURL != "" {
		settingsToSave["frontend_url"] = reqFrontendURL
	}

	passwordHash, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "密码加密失败"})
		return
	}

	now := time.Now()
	admin := database.User{
		ID:            uuid.New().String(),
		Email:         email,
		Username:      "admin", // 保持与 isSuperAdminUser 判定契约一致
		PasswordHash:  string(passwordHash),
		DisplayName:   displayName,
		Role:          "admin",
		IsActive:      true,
		EmailVerified: true,
		EmailBoundAt:  &now,
		CreatedAt:     now,
		UpdatedAt:     now,
	}

	// 仅在真正开启数据库写事务创建超管时持有写锁
	h.setupMu.Lock()
	defer h.setupMu.Unlock()

	if h.setupCompleted {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"code":  "SETUP_COMPLETED",
			"error": "系统已完成初始化，请直接登录",
		})
		return
	}

	var existingCount int64
	if err := h.db.Model(&database.User{}).Count(&existingCount).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "检查系统初始化状态失败"})
		return
	}
	if existingCount > 0 {
		h.setupCompleted = true
		writeJSON(w, http.StatusForbidden, map[string]string{
			"code":  "SETUP_COMPLETED",
			"error": "系统已完成初始化，请直接登录",
		})
		return
	}

	txErr := h.db.Transaction(func(tx *gorm.DB) error {
		var cnt int64
		if err := tx.Model(&database.User{}).Count(&cnt).Error; err != nil {
			return err
		}
		if cnt > 0 {
			return gorm.ErrDuplicatedKey
		}
		if err := tx.Create(&admin).Error; err != nil {
			return err
		}
		for k, v := range settingsToSave {
			if err := tx.Save(&database.SystemSetting{Key: k, Value: v, UpdatedAt: now}).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if txErr != nil {
		if txErr == gorm.ErrDuplicatedKey {
			h.setupCompleted = true
			writeJSON(w, http.StatusForbidden, map[string]string{
				"code":  "SETUP_COMPLETED",
				"error": "系统已完成初始化，请直接登录",
			})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "写入初始化管理员与设置失败"})
		return
	}

	h.setupCompleted = true
	h.setupToken = ""
	if h.setupTokenFile != "" {
		_ = os.Remove(h.setupTokenFile)
		h.setupTokenFile = ""
	}
	// 事务提交后再次强制失效运行时缓存，消除事务内并发回填旧值竞态
	database.InvalidateRuntimeCaches(h.db)
	if h.brandingCache != nil {
		h.brandingCache.Invalidate()
	}

	if h.userService != nil {
		h.userService.LogAudit(admin.ID, "admin_update_settings", ExtractIP(r), r.UserAgent(), map[string]interface{}{
			"source":  "setup_wizard",
			"keys":    len(settingsToSave),
			"message": "首次启动可视化初始化向导完成",
		})
	}

	if h.authService != nil {
		deviceID := uuid.New().String()
		signedDeviceID := h.authService.SignDeviceID(deviceID)
		if sess, err := h.authService.CreateSession(admin.ID, ExtractIP(r), r.UserAgent(), deviceID); err == nil {
			cookieSecure := !isDev && !isLocalhost(r)
			maxAge := int(h.authService.GetSessionExpiry().Seconds())
			http.SetCookie(w, &http.Cookie{
				Name:     "sso_session",
				Value:    sess.RawToken,
				Path:     "/",
				MaxAge:   maxAge,
				HttpOnly: true,
				SameSite: http.SameSiteLaxMode,
				Secure:   cookieSecure,
			})
			http.SetCookie(w, &http.Cookie{
				Name:     "device_id",
				Value:    signedDeviceID,
				Path:     "/",
				MaxAge:   365 * 24 * 3600,
				HttpOnly: true,
				SameSite: http.SameSiteLaxMode,
				Secure:   cookieSecure,
			})
		}
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"message": "系统初始化完成",
		"user":    admin,
	})
}
