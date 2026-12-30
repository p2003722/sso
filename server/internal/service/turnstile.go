package service

import (
	"context"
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
	"sso-server/internal/netutil"

	"gorm.io/gorm"
)

// Cloudflare Turnstile 系统设置键、模式与外观常量。
const (
	SettingTurnstileMode       = "turnstile_mode"
	SettingTurnstileSiteKey    = "turnstile_site_key"
	SettingTurnstileSecretKey  = "turnstile_secret_key"
	SettingTurnstileAppearance = "turnstile_appearance"
	SettingTurnstileHostnames  = "turnstile_hostnames"

	TurnstileModeOff    = "off"
	TurnstileModeSmart  = "smart"
	TurnstileModeAlways = "always"

	TurnstileAppearanceInteractionOnly = "interaction-only"
	TurnstileAppearanceAlways          = "always"

	DefaultTurnstileVerifyURL  = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
	smartLoginFailureThreshold = 2
	maxTurnstileTokenLen       = 2048
)

// cloudflareDummySecrets 为 Cloudflare 官方公开的本地测试 Secret（siteverify 固定返回 example.com 且无 action）。
var cloudflareDummySecrets = map[string]bool{
	"1x0000000000000000000000000000000AA": true,
	"2x0000000000000000000000000000000AA": true,
	"3x0000000000000000000000000000000AA": true,
}

// PublicTurnstileConfig 返回给前端公开查询端点 /api/auth/captcha-config 的非敏感配置。
type PublicTurnstileConfig struct {
	Enabled    bool   `json:"enabled"`
	Mode       string `json:"mode"`
	SiteKey    string `json:"site_key"`
	Appearance string `json:"appearance"`
}

// resolvedTurnstileConfig 为合并数据库与环境变量后的完整运行时配置。
type resolvedTurnstileConfig struct {
	Enabled    bool
	Mode       string
	SiteKey    string
	SecretKey  string
	Appearance string
	Hostnames  string
}

// NormalizeTurnstileMode 归一化验证策略模式，非法值返回空字符串。
func NormalizeTurnstileMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", TurnstileModeOff:
		return TurnstileModeOff
	case TurnstileModeSmart:
		return TurnstileModeSmart
	case TurnstileModeAlways:
		return TurnstileModeAlways
	default:
		return ""
	}
}

// NormalizeTurnstileAppearance 归一化组件外观模式，非法值返回空字符串。
func NormalizeTurnstileAppearance(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", TurnstileAppearanceInteractionOnly:
		return TurnstileAppearanceInteractionOnly
	case TurnstileAppearanceAlways:
		return TurnstileAppearanceAlways
	default:
		return ""
	}
}

// TurnstileService 负责 Cloudflare Turnstile 动态配置读取、智能风控触发与服务端 siteverify 校验。
type TurnstileService struct {
	db                 *gorm.DB
	defaultCfg         config.TurnstileConfig
	defaultFrontendURL string
	isDev              bool
	encKey             []byte
	httpClient         *http.Client
	verifyURL          string // 仅测试时覆盖为 httptest 服务地址
}

// NewTurnstileService 创建 TurnstileService，默认复用具备 Fake-IP 回退能力的 HTTP 客户端。
func NewTurnstileService(db *gorm.DB, defaultCfg config.TurnstileConfig, defaultFrontendURL string, isDev bool) *TurnstileService {
	return &TurnstileService{
		db:                 db,
		defaultCfg:         defaultCfg,
		defaultFrontendURL: strings.TrimSpace(defaultFrontendURL),
		isDev:              isDev,
		httpClient:         netutil.NewResilientHTTPClient(8 * time.Second),
	}
}

// SetEncryptionKey 注入敏感配置解密密钥，用于解密 ENC: 前缀存储的 turnstile_secret_key。
func (s *TurnstileService) SetEncryptionKey(key []byte) {
	s.encKey = key
}

func (s *TurnstileService) getSettingValue(key string) (string, bool) {
	if s.db == nil {
		return "", false
	}
	var setting database.SystemSetting
	if err := s.db.First(&setting, "key = ?", key).Error; err != nil {
		return "", false
	}
	return setting.Value, true
}

func (s *TurnstileService) resolveConfig() resolvedTurnstileConfig {
	mode := s.defaultCfg.Mode
	siteKey := strings.TrimSpace(s.defaultCfg.SiteKey)
	secretKey := strings.TrimSpace(s.defaultCfg.SecretKey)
	appearance := s.defaultCfg.Appearance
	hostnames := strings.TrimSpace(s.defaultCfg.Hostnames)

	if v, ok := s.getSettingValue(SettingTurnstileMode); ok && strings.TrimSpace(v) != "" {
		mode = strings.TrimSpace(v)
	}
	if v, ok := s.getSettingValue(SettingTurnstileSiteKey); ok {
		siteKey = strings.TrimSpace(v)
	}
	if v, ok := s.getSettingValue(SettingTurnstileSecretKey); ok {
		secretKey = strings.TrimSpace(DecryptSecretWithKey(s.encKey, strings.TrimSpace(v)))
	}
	if v, ok := s.getSettingValue(SettingTurnstileAppearance); ok && strings.TrimSpace(v) != "" {
		appearance = strings.TrimSpace(v)
	}
	if v, ok := s.getSettingValue(SettingTurnstileHostnames); ok {
		hostnames = strings.TrimSpace(v)
	}

	normMode := NormalizeTurnstileMode(mode)
	if normMode == "" {
		normMode = TurnstileModeOff
	}
	normAppearance := NormalizeTurnstileAppearance(appearance)
	if normAppearance == "" {
		normAppearance = TurnstileAppearanceInteractionOnly
	}

	enabled := normMode != TurnstileModeOff && siteKey != "" && secretKey != ""
	return resolvedTurnstileConfig{
		Enabled:    enabled,
		Mode:       normMode,
		SiteKey:    siteKey,
		SecretKey:  secretKey,
		Appearance: normAppearance,
		Hostnames:  hostnames,
	}
}

func extractHostnameToken(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if strings.Contains(trimmed, "://") {
		if u, err := url.Parse(trimmed); err == nil && u.Hostname() != "" {
			return strings.ToLower(strings.TrimSpace(u.Hostname()))
		}
	}
	if idx := strings.IndexByte(trimmed, '/'); idx >= 0 {
		trimmed = trimmed[:idx]
	}
	if idx := strings.IndexByte(trimmed, ':'); idx >= 0 && !strings.Contains(trimmed, "[") {
		trimmed = trimmed[:idx]
	}
	return strings.ToLower(strings.TrimSpace(trimmed))
}

// resolveAllowedHostnames 解析允许通过 siteverify 校验的前端域名集合。
// 生产环境绝不自动补充 localhost / 127.0.0.1。
func (s *TurnstileService) resolveAllowedHostnames(cfg resolvedTurnstileConfig) map[string]bool {
	allowed := make(map[string]bool)
	if cfg.Hostnames != "" {
		for _, part := range strings.Split(cfg.Hostnames, ",") {
			if h := extractHostnameToken(part); h != "" {
				allowed[h] = true
			}
		}
	}
	if len(allowed) == 0 {
		frontendURL := s.defaultFrontendURL
		if v, ok := s.getSettingValue("frontend_url"); ok && strings.TrimSpace(v) != "" {
			frontendURL = strings.TrimSpace(v)
		}
		if h := extractHostnameToken(frontendURL); h != "" {
			allowed[h] = true
		}
	}
	if s.isDev {
		allowed["localhost"] = true
		allowed["127.0.0.1"] = true
	}
	return allowed
}

// GetPublicConfig 返回前端用于渲染验证组件的非敏感配置（绝不包含 SecretKey）。
func (s *TurnstileService) GetPublicConfig() PublicTurnstileConfig {
	cfg := s.resolveConfig()
	if !cfg.Enabled {
		return PublicTurnstileConfig{
			Enabled:    false,
			Mode:       cfg.Mode,
			SiteKey:    "",
			Appearance: cfg.Appearance,
		}
	}
	return PublicTurnstileConfig{
		Enabled:    true,
		Mode:       cfg.Mode,
		SiteKey:    cfg.SiteKey,
		Appearance: cfg.Appearance,
	}
}

// IsRequiredForLogin 判断当前密码登录请求是否需要强制完成 Turnstile 人机验证。
func (s *TurnstileService) IsRequiredForLogin(identifier, clientIP string) bool {
	cfg := s.resolveConfig()
	if !cfg.Enabled {
		return false
	}
	if cfg.Mode == TurnstileModeAlways {
		return true
	}
	if cfg.Mode != TurnstileModeSmart || s.db == nil {
		return false
	}

	ident := strings.TrimSpace(identifier)
	if ident != "" {
		var user database.User
		err := s.db.Select("id", "failed_login_attempts").
			Where("LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?) OR phone = ?", ident, ident, ident).
			First(&user).Error
		if err == nil && user.FailedLoginAttempts >= smartLoginFailureThreshold {
			return true
		}
	}

	ip := strings.TrimSpace(clientIP)
	if ip != "" {
		var failCount int64
		since := time.Now().Add(-15 * time.Minute)
		s.db.Model(&database.AuditLog{}).
			Where("ip_address = ? AND action = ? AND created_at > ?", ip, "login_failed", since).
			Count(&failCount)
		if failCount >= smartLoginFailureThreshold {
			return true
		}
	}
	return false
}

type turnstileVerifyResponse struct {
	Success    bool     `json:"success"`
	Action     string   `json:"action"`
	Hostname   string   `json:"hostname"`
	ErrorCodes []string `json:"error-codes"`
}

// Verify 调用 Cloudflare siteverify 接口核验前端提交的一次性 Turnstile Token。
// 正式密钥下严格校验 success、action 与 hostname 白名单（Fail-closed）；
// 官方 Dummy 测试密钥豁免 action 与 hostname（其固定返回 example.com 且 action 为空）。
func (s *TurnstileService) Verify(ctx context.Context, token, expectedAction, remoteIP string) error {
	cfg := s.resolveConfig()
	if !cfg.Enabled {
		return nil
	}

	trimmedToken := strings.TrimSpace(token)
	if trimmedToken == "" {
		return errors.New("请先完成人机安全验证")
	}
	if len(trimmedToken) > maxTurnstileTokenLen {
		return errors.New("人机验证凭证格式无效")
	}

	isDummySecret := cloudflareDummySecrets[cfg.SecretKey]
	allowedHostnames := s.resolveAllowedHostnames(cfg)
	if !isDummySecret && len(allowedHostnames) == 0 {
		log.Printf("[Turnstile] 未配置允许的前端域名白名单（frontend_url 或 turnstile_hostnames），已按 Fail-closed 拒绝请求")
		return errors.New("人机安全验证配置不完整，请联系管理员")
	}

	verifyURL := strings.TrimSpace(s.verifyURL)
	if verifyURL == "" {
		verifyURL = DefaultTurnstileVerifyURL
	}

	form := url.Values{}
	form.Set("secret", cfg.SecretKey)
	form.Set("response", trimmedToken)
	if ip := strings.TrimSpace(remoteIP); ip != "" {
		form.Set("remoteip", ip)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, verifyURL, strings.NewReader(form.Encode()))
	if err != nil {
		log.Printf("[Turnstile] 构造校验请求失败: %v", err)
		return errors.New("人机安全验证服务暂不可用，请稍后重试")
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	client := s.httpClient
	if client == nil {
		client = netutil.NewResilientHTTPClient(8 * time.Second)
	}

	resp, err := client.Do(req)
	if err != nil {
		log.Printf("[Turnstile] 请求 siteverify 失败: %v", err)
		return errors.New("人机安全验证服务暂不可用，请稍后重试")
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 32*1024))
	if err != nil {
		log.Printf("[Turnstile] 读取 siteverify 响应失败: %v", err)
		return errors.New("人机安全验证未通过或已过期，请刷新重试")
	}
	if resp.StatusCode != http.StatusOK {
		log.Printf("[Turnstile] siteverify 返回非 200 状态码: HTTP=%d", resp.StatusCode)
		return errors.New("人机安全验证未通过或已过期，请刷新重试")
	}

	var result turnstileVerifyResponse
	if err := json.Unmarshal(body, &result); err != nil {
		log.Printf("[Turnstile] 解析 siteverify JSON 失败: %v", err)
		return errors.New("人机安全验证未通过或已过期，请刷新重试")
	}

	if !result.Success {
		log.Printf("[Turnstile] siteverify 校验未通过（action=%s, error_codes=%v）", expectedAction, result.ErrorCodes)
		return errors.New("人机安全验证未通过或已过期，请刷新重试")
	}

	if !isDummySecret {
		if expectedAction != "" && result.Action != expectedAction {
			log.Printf("[Turnstile] action 不匹配（期望 %q，实际 %q）", expectedAction, result.Action)
			return errors.New("人机安全验证未通过或已过期，请刷新重试")
		}
		respHost := strings.ToLower(strings.TrimSpace(result.Hostname))
		if !allowedHostnames[respHost] {
			log.Printf("[Turnstile] hostname 不在白名单内（实际 %q）", respHost)
			return errors.New("人机安全验证未通过或已过期，请刷新重试")
		}
	}

	return nil
}

// String 返回配置的可读摘要（仅用于调试，不含 SecretKey）。
func (c resolvedTurnstileConfig) String() string {
	return fmt.Sprintf("enabled=%v mode=%s appearance=%s", c.Enabled, c.Mode, c.Appearance)
}
