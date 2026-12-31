package service

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"strings"
	"time"

	"sso-server/internal/database"

	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

const (
	SettingPKCEMethodPolicy = "pkce_method_policy"
	PKCEPolicyS256Only      = "s256_only"
	PKCEPolicyAllowPlain    = "allow_plain"
)

// IsPKCEPlainAllowed 读取系统设置 pkce_method_policy，判断是否兼容 PKCE plain 方法。
// 默认值为 s256_only（仅允许 S256）。
func (s *OAuthService) IsPKCEPlainAllowed() bool {
	return database.GetSetting(s.db, SettingPKCEMethodPolicy, PKCEPolicyS256Only) == PKCEPolicyAllowPlain
}

// OAuthService handles OAuth 2.0 server operations (authorization codes, tokens, apps).
type OAuthService struct {
	db *gorm.DB
}

// NewOAuthService creates a new OAuthService.
func NewOAuthService(db *gorm.DB) *OAuthService {
	return &OAuthService{db: db}
}

func (s *OAuthService) CreateApplication(name string, redirectURIs, scopes []string, isConfidential bool, backchannelLogoutURI string, logoURL string, homepageURL string, forceHTTPS bool, isLaxRedirect bool, appType string, allowAutoRegister bool) (*database.Application, string, error) {
	clientID := uuid.New().String()
	clientSecret := generateSecureToken(48)

	secretHash, err := bcrypt.GenerateFromPassword([]byte(clientSecret), bcrypt.DefaultCost)
	if err != nil {
		return nil, "", fmt.Errorf("hash client secret: %w", err)
	}

	urisJSON, _ := json.Marshal(redirectURIs)
	scopesJSON, _ := json.Marshal(scopes)

	if appType == "" {
		appType = "universal"
	}

	app := &database.Application{
		ID:                   uuid.New().String(),
		Name:                 name,
		ClientID:             clientID,
		ClientSecretHash:     string(secretHash),
		RedirectURIs:         string(urisJSON),
		AllowedScopes:        string(scopesJSON),
		IsConfidential:       isConfidential,
		BackchannelLogoutURI: backchannelLogoutURI,
		LogoURL:              logoURL,
		HomepageURL:          homepageURL,
		ForceHTTPS:           forceHTTPS,
		IsLaxRedirect:        isLaxRedirect,
		AppType:              appType,
		AllowAutoRegister:    allowAutoRegister,
	}

	if err := s.db.Create(app).Error; err != nil {
		return nil, "", fmt.Errorf("create application: %w", err)
	}

	// GORM 会跳过「带 default 标签且为零值」的字段，交由数据库填充默认值。
	// 这会让 is_confidential=false（公开客户端，如小程序 / SPA）被列默认值 TRUE 覆盖，
	// 因此显式回写全部布尔开关，确保创建结果与入参严格一致。
	if err := s.db.Model(app).Updates(map[string]interface{}{
		"is_confidential":     isConfidential,
		"force_https":         forceHTTPS,
		"is_lax_redirect":     isLaxRedirect,
		"allow_auto_register": allowAutoRegister,
	}).Error; err != nil {
		return nil, "", fmt.Errorf("persist application flags: %w", err)
	}
	app.IsConfidential = isConfidential
	app.ForceHTTPS = forceHTTPS
	app.IsLaxRedirect = isLaxRedirect
	app.AllowAutoRegister = allowAutoRegister

	return app, clientSecret, nil
}

// GetApplication retrieves an application by ID.
func (s *OAuthService) GetApplication(appID string) (*database.Application, error) {
	var app database.Application
	err := s.db.First(&app, "id = ?", appID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, errors.New("application not found")
	}
	if err != nil {
		return nil, fmt.Errorf("find application: %w", err)
	}
	return &app, nil
}

// DynamicClientMetadata 是 RFC 7591 动态客户端注册请求体（仅取本项目支持的子集）。
type DynamicClientMetadata struct {
	RedirectURIs            []string `json:"redirect_uris"`
	ClientName              string   `json:"client_name"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"` // none / client_secret_post / client_secret_basic
	GrantTypes              []string `json:"grant_types"`
	ResponseTypes           []string `json:"response_types"`
	Scope                   string   `json:"scope"`
	LogoURI                 string   `json:"logo_uri"`
	ClientURI               string   `json:"client_uri"`
	PolicyURI               string   `json:"policy_uri"`
	TosURI                  string   `json:"tos_uri"`
	SoftwareID              string   `json:"software_id"`
	SoftwareVersion         string   `json:"software_version"`
}

// RegisterClientDynamic 实现 RFC 7591 动态客户端注册。
// 供 MCP 客户端、自助接入的 Agent 等在无管理员介入的情况下注册 OAuth 客户端。
//
// 安全约束：
//   - token_endpoint_auth_method=none → 注册为公开客户端（必须走 PKCE，不下发 secret）；
//     否则注册为机密客户端并下发一次性明文 secret（库内仅存 bcrypt 哈希）。
//   - redirect_uris 至少一条且必须为合法 http(s) 绝对地址，防止开放重定向。
//   - 动态注册的客户端一律 appType=universal、不开自动建号、不强制 HTTPS（由部署方后续在后台收紧）。
//
// 返回：创建的应用、明文 secret（公开客户端为空串）、错误。
func (s *OAuthService) RegisterClientDynamic(meta DynamicClientMetadata) (*database.Application, string, error) {
	// 校验 redirect_uris
	if len(meta.RedirectURIs) == 0 {
		return nil, "", errors.New("redirect_uris 不能为空")
	}
	for _, uri := range meta.RedirectURIs {
		u, err := url.Parse(uri)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return nil, "", fmt.Errorf("非法的 redirect_uri: %s", uri)
		}
	}

	clientName := strings.TrimSpace(meta.ClientName)
	if clientName == "" {
		clientName = "动态注册客户端"
	}

	// scope 缺省授予标准 OIDC 三件套
	scopes := strings.Fields(meta.Scope)
	if len(scopes) == 0 {
		scopes = []string{"openid", "profile", "email"}
	}

	// token_endpoint_auth_method=none → 公开客户端；其余（含缺省）→ 机密客户端
	isConfidential := meta.TokenEndpointAuthMethod != "none"

	app, secret, err := s.CreateApplication(
		clientName,
		meta.RedirectURIs,
		scopes,
		isConfidential,
		"",             // backchannelLogoutURI
		meta.LogoURI,   // logoURL
		meta.ClientURI, // homepageURL
		false,          // forceHTTPS
		false,          // isLaxRedirect
		"universal",    // appType
		false,          // allowAutoRegister
	)
	if err != nil {
		return nil, "", err
	}
	// 标记为 RFC 7591 动态注册客户端，避免其回调域自动进入全局中继或登出白名单
	app.IsDynamic = true
	_ = s.db.Model(app).Update("is_dynamic", true).Error
	// 公开客户端（auth_method=none）不下发 secret：RFC 7591 语义下这类客户端
	// 走 PKCE 而非凭证，返回明文 secret 会误导接入方以机密客户端方式集成。
	// 库内哈希保留不影响鉴权（token 端点对公开客户端跳过 secret 校验）。
	if !isConfidential {
		secret = ""
	}
	return app, secret, nil
}

// GetApplicationByClientID retrieves an application by its client_id.
func (s *OAuthService) GetApplicationByClientID(clientID string) (*database.Application, error) {
	var app database.Application
	err := s.db.Where("client_id = ?", clientID).First(&app).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, errors.New("application not found")
	}
	if err != nil {
		return nil, fmt.Errorf("find application: %w", err)
	}
	return &app, nil
}

// ValidateClientCredentials checks the client_id and client_secret.
func (s *OAuthService) ValidateClientCredentials(clientID, clientSecret string) (*database.Application, error) {
	app, err := s.GetApplicationByClientID(clientID)
	if err != nil {
		return nil, err
	}

	if err := bcrypt.CompareHashAndPassword([]byte(app.ClientSecretHash), []byte(clientSecret)); err != nil {
		return nil, errors.New("invalid client credentials")
	}

	return app, nil
}

// ListApplications returns all registered applications.
func (s *OAuthService) ListApplications() ([]database.Application, error) {
	var apps []database.Application
	err := s.db.Order("created_at DESC").Find(&apps).Error
	if err != nil {
		return nil, fmt.Errorf("list applications: %w", err)
	}
	return apps, nil
}

// UpdateApplication updates an existing application.
func (s *OAuthService) UpdateApplication(appID string, name string, redirectURIs, scopes []string, backchannelLogoutURI string, logoURL string, homepageURL string, forceHTTPS bool, isLaxRedirect bool, appType string, allowAutoRegister bool, isConfidential bool) (*database.Application, error) {
	var app database.Application
	if err := s.db.First(&app, "id = ?", appID).Error; err != nil {
		return nil, errors.New("应用不存在")
	}

	urisJSON, _ := json.Marshal(redirectURIs)
	scopesJSON, _ := json.Marshal(scopes)

	if appType == "" {
		appType = "universal"
	}

	updates := map[string]interface{}{
		"name":                   name,
		"redirect_uris":          string(urisJSON),
		"allowed_scopes":         string(scopesJSON),
		"backchannel_logout_uri": backchannelLogoutURI,
		"logo_url":               logoURL,
		"homepage_url":           homepageURL,
		"force_https":            forceHTTPS,
		"is_lax_redirect":        isLaxRedirect,
		"app_type":               appType,
		"is_confidential":        isConfidential,
		"allow_auto_register":    allowAutoRegister,
	}

	if err := s.db.Model(&app).Updates(updates).Error; err != nil {
		return nil, fmt.Errorf("update application: %w", err)
	}

	// Re-load the application from the database to ensure all fields are synchronized
	if err := s.db.First(&app, "id = ?", appID).Error; err != nil {
		return nil, fmt.Errorf("reload updated application: %w", err)
	}

	return &app, nil
}

// ValidateSessionPolicy 校验应用级独立会话策略参数，并归一化空 session_mode 为 "portal"。
func ValidateSessionPolicy(sessionMode string, maxAppSessions, ttlHours int) (string, error) {
	mode := strings.ToLower(strings.TrimSpace(sessionMode))
	if mode == "" {
		mode = SessionTypePortal
	}
	switch mode {
	case "portal", "app", "hybrid":
	default:
		return "", errors.New("会话模式必须是 'portal'、'app' 或 'hybrid'")
	}
	if maxAppSessions < 0 || maxAppSessions > 1000 {
		return "", errors.New("单用户应用会话上限需在 0 至 1000 之间（0 表示不限制）")
	}
	if ttlHours < 0 || ttlHours > 87600 {
		return "", errors.New("独立会话有效期需在 0 至 87600 小时之间（0 表示沿用系统默认）")
	}
	return mode, nil
}

// UpdateApplicationSessionPolicy 显式持久化应用级会话策略（绕过 GORM 忽略零值标签默认值问题）。
func (s *OAuthService) UpdateApplicationSessionPolicy(appID, sessionMode string, maxAppSessions, ttlHours int) (*database.Application, error) {
	mode, err := ValidateSessionPolicy(sessionMode, maxAppSessions, ttlHours)
	if err != nil {
		return nil, err
	}
	var app database.Application
	if err := s.db.First(&app, "id = ?", appID).Error; err != nil {
		return nil, errors.New("应用不存在")
	}
	if err := s.db.Model(&app).Updates(map[string]interface{}{
		"session_mode":              mode,
		"max_app_sessions_per_user": maxAppSessions,
		"app_session_ttl_hours":     ttlHours,
	}).Error; err != nil {
		return nil, fmt.Errorf("更新应用会话策略失败: %w", err)
	}
	if err := s.db.First(&app, "id = ?", appID).Error; err != nil {
		return nil, fmt.Errorf("reload updated application: %w", err)
	}
	return &app, nil
}

// DeleteApplication removes an application.
func (s *OAuthService) DeleteApplication(appID string) error {
	result := s.db.Delete(&database.Application{}, "id = ?", appID)
	if result.Error != nil {
		return fmt.Errorf("delete application: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return errors.New("application not found")
	}
	return nil
}

// CreateAuthorizationCode creates an OAuth authorization code.
func (s *OAuthService) CreateAuthorizationCode(userID, appID, redirectURI, scopes, codeChallenge, codeChallengeMethod, sessionID, nonce string) (string, error) {
	code := generateSecureToken(32)
	codeHash := oauthHashToken(code)

	ac := &database.AuthorizationCode{
		ID:                  uuid.New().String(),
		CodeHash:            codeHash,
		UserID:              userID,
		AppID:               appID,
		SessionID:           sessionID,
		Nonce:               nonce,
		RedirectURI:         redirectURI,
		Scopes:              scopes,
		CodeChallenge:       codeChallenge,
		CodeChallengeMethod: codeChallengeMethod,
		ExpiresAt:           time.Now().Add(10 * time.Minute),
		Used:                false,
	}

	if err := s.db.Create(ac).Error; err != nil {
		return "", fmt.Errorf("create authorization code: %w", err)
	}

	return code, nil
}

// ExchangeAuthorizationCode validates and consumes an authorization code.
func (s *OAuthService) ExchangeAuthorizationCode(code, expectedAppID, redirectURI, codeVerifier string) (*database.AuthorizationCode, error) {
	codeHash := oauthHashToken(code)

	var ac database.AuthorizationCode
	err := s.db.Where("code_hash = ? AND used = ? AND expires_at > ?", codeHash, false, time.Now()).First(&ac).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, errors.New("授权码无效或已过期")
	}
	if err != nil {
		return nil, fmt.Errorf("查找授权码失败: %w", err)
	}

	// RFC 6749 §4.1.3 / OAuth 2.1：强制校验授权码与当前认证客户端严格绑定
	if expectedAppID != "" && ac.AppID != expectedAppID {
		return nil, errors.New("授权码与当前客户端不匹配")
	}

	var app database.Application
	if err := s.db.First(&app, "id = ?", ac.AppID).Error; err != nil {
		return nil, fmt.Errorf("查找应用失败: %w", err)
	}

	// Implement Adaptive HTTPS upgrade during token exchange to maintain consistency
	redirectURI = s.AdaptiveUpgradeHTTPS(&app, redirectURI)

	// 根据应用配置对 RedirectURI 进行校验（支持对第二步也应用 IsLaxRedirect）
	isMatch := false
	if ac.RedirectURI == redirectURI {
		isMatch = true
	} else if app.IsLaxRedirect {
		acURL, acErr := url.Parse(ac.RedirectURI)
		reqURL, reqErr := url.Parse(redirectURI)
		if acErr == nil && reqErr == nil && acURL.Host != "" && reqURL.Host != "" {
			if strings.ToLower(acURL.Host) == strings.ToLower(reqURL.Host) {
				isMatch = true
			}
		}
	}

	if !isMatch {
		log.Printf("[OAuth] Redirect URI mismatch: ac.RedirectURI=[%s], request.RedirectURI=[%s] (IsLaxRedirect=%v, ForceHTTPS=%v)",
			ac.RedirectURI, redirectURI, app.IsLaxRedirect, app.ForceHTTPS)
		return nil, errors.New("重定向 URI 不匹配")
	}

	// Verify PKCE code challenge (RFC 7636 / RFC 9700)
	if ac.CodeChallenge != "" {
		if codeVerifier == "" {
			return nil, errors.New("需要 code_verifier 参数")
		}
		if !verifyCodeChallenge(ac.CodeChallenge, ac.CodeChallengeMethod, codeVerifier, s.IsPKCEPlainAllowed()) {
			return nil, errors.New("无效的 code_verifier")
		}
	} else if codeVerifier != "" {
		return nil, errors.New("授权请求未启用 PKCE，禁止提交 code_verifier")
	}

	// Mark as used
	s.db.Model(&ac).Update("used", true)

	return &ac, nil
}

// AdaptiveUpgradeHTTPS checks if the redirect URI should be adaptively upgraded to HTTPS.
// 支持 force_https 配置项（强制升级非localhost的http到https）以及原本的自适应升级逻辑。
func (s *OAuthService) AdaptiveUpgradeHTTPS(app *database.Application, redirectURI string) string {
	if !strings.HasPrefix(redirectURI, "http://") {
		return redirectURI
	}

	// 本地环回地址不强制升级 HTTPS，方便本地开发调试
	isLocal := strings.HasPrefix(redirectURI, "http://localhost/") ||
		strings.HasPrefix(redirectURI, "http://localhost:") ||
		strings.HasPrefix(redirectURI, "http://127.0.0.1/") ||
		strings.HasPrefix(redirectURI, "http://127.0.0.1:") ||
		strings.HasPrefix(redirectURI, "http://[::1]/") ||
		strings.HasPrefix(redirectURI, "http://[::1]:")

	if isLocal {
		return redirectURI
	}

	// 1. 如果应用设置了强制 HTTPS 选项，则无条件升级为 https
	if app.ForceHTTPS {
		return "https://" + strings.TrimPrefix(redirectURI, "http://")
	}

	// 2. 否则，应用原有的自适应升级规则（同名 https 存在且不存在同名 http 时升级）
	var uris []string
	if err := json.Unmarshal([]byte(app.RedirectURIs), &uris); err != nil {
		return redirectURI
	}

	httpsURI := "https://" + strings.TrimPrefix(redirectURI, "http://")
	hasHTTPS := false
	hasHTTP := false

	for _, uri := range uris {
		if uri == httpsURI {
			hasHTTPS = true
		}
		if uri == redirectURI {
			hasHTTP = true
		}
	}

	if hasHTTPS && !hasHTTP {
		return httpsURI
	}

	return redirectURI
}

// ValidateRedirectURI checks if a redirect URI is registered for the application.
func (s *OAuthService) ValidateRedirectURI(app *database.Application, redirectURI string) bool {
	// 自动信任本地环回地址 (localhost, 127.0.0.1, [::1]) 方便本地开发调试
	if strings.HasPrefix(redirectURI, "http://localhost/") ||
		strings.HasPrefix(redirectURI, "http://localhost:") ||
		strings.HasPrefix(redirectURI, "http://127.0.0.1/") ||
		strings.HasPrefix(redirectURI, "http://127.0.0.1:") ||
		strings.HasPrefix(redirectURI, "http://[::1]/") ||
		strings.HasPrefix(redirectURI, "http://[::1]:") {
		return true
	}

	var uris []string
	if err := json.Unmarshal([]byte(app.RedirectURIs), &uris); err != nil {
		return false
	}
	for _, uri := range uris {
		if uri == redirectURI {
			return true
		}
	}

	// 宽松校验模式：仅校验 Host (包含域名/IP与端口)，忽略路径和协议
	if app.IsLaxRedirect {
		reqURL, err := url.Parse(redirectURI)
		if err == nil && reqURL.Host != "" {
			reqHost := strings.ToLower(reqURL.Host)
			for _, uri := range uris {
				regURL, err := url.Parse(uri)
				if err == nil && regURL.Host != "" {
					if strings.ToLower(regURL.Host) == reqHost {
						return true
					}
				}
			}
		}
	}

	return false
}

// ValidateScopes checks if requested scopes are allowed for the application.
func (s *OAuthService) ValidateScopes(app *database.Application, requestedScopes string) bool {
	var allowed []string
	if err := json.Unmarshal([]byte(app.AllowedScopes), &allowed); err != nil {
		return false
	}

	requested := strings.Fields(requestedScopes)
	allowedSet := make(map[string]bool)
	for _, scope := range allowed {
		allowedSet[scope] = true
	}

	for _, scope := range requested {
		if !allowedSet[scope] {
			return false
		}
	}
	return true
}

// GetOrCreateConsent checks for existing consent or returns nil.
func (s *OAuthService) GetOrCreateConsent(userID, appID, scopes string) (*database.Consent, bool, error) {
	var consent database.Consent
	err := s.db.Where("user_id = ? AND app_id = ?", userID, appID).First(&consent).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, fmt.Errorf("find consent: %w", err)
	}
	return &consent, true, nil
}

// SaveConsent creates or updates a consent record.
func (s *OAuthService) SaveConsent(userID, appID, scopes string) error {
	var consent database.Consent
	err := s.db.Where("user_id = ? AND app_id = ?", userID, appID).First(&consent).Error

	if errors.Is(err, gorm.ErrRecordNotFound) {
		consent = database.Consent{
			ID:            uuid.New().String(),
			UserID:        userID,
			AppID:         appID,
			GrantedScopes: scopes,
		}
		return s.db.Create(&consent).Error
	}
	if err != nil {
		return err
	}

	return s.db.Model(&consent).Updates(map[string]interface{}{
		"granted_scopes": scopes,
		"updated_at":     time.Now(),
	}).Error
}

// GetAuditLogs returns audit logs with optional filters.
func (s *OAuthService) GetAuditLogs(userID, action string, page, pageSize int) ([]database.AuditLog, int64, error) {
	var logs []database.AuditLog
	var total int64

	query := s.db.Model(&database.AuditLog{}).Preload("User")
	if userID != "" {
		query = query.Where("user_id = ?", userID)
	}
	if action != "" {
		query = query.Where("action = ?", action)
	}

	if err := query.Count(&total).Error; err != nil {
		return nil, 0, fmt.Errorf("count logs: %w", err)
	}

	offset := (page - 1) * pageSize
	if err := query.Offset(offset).Limit(pageSize).Order("created_at DESC").Find(&logs).Error; err != nil {
		return nil, 0, fmt.Errorf("list logs: %w", err)
	}

	return logs, total, nil
}

func oauthHashToken(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}

// IsValidPKCEChallenge 校验 PKCE code_challenge 是否符合 RFC 7636 §4.2 的 Base64URL 字符集与长度规范（43~128 字符）。
func IsValidPKCEChallenge(challenge string) bool {
	if len(challenge) < 43 || len(challenge) > 128 {
		return false
	}
	for i := 0; i < len(challenge); i++ {
		c := challenge[i]
		if !((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

// IsValidPKCEVerifier 校验 PKCE code_verifier 是否符合 RFC 7636 §4.1 规范（43~128 字符，[A-Za-z0-9-._~]）。
func IsValidPKCEVerifier(verifier string) bool {
	if len(verifier) < 43 || len(verifier) > 128 {
		return false
	}
	for i := 0; i < len(verifier); i++ {
		c := verifier[i]
		if !((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '.' || c == '_' || c == '~') {
			return false
		}
	}
	return true
}

func verifyCodeChallenge(challenge, method, verifier string, allowPlain bool) bool {
	switch method {
	case "S256":
		if !IsValidPKCEChallenge(challenge) || !IsValidPKCEVerifier(verifier) {
			return false
		}
		h := sha256.Sum256([]byte(verifier))
		computed := base64.RawURLEncoding.EncodeToString(h[:])
		return subtle.ConstantTimeCompare([]byte(computed), []byte(challenge)) == 1
	case "plain", "":
		if !allowPlain {
			return false
		}
		if !IsValidPKCEVerifier(challenge) || !IsValidPKCEVerifier(verifier) {
			return false
		}
		return subtle.ConstantTimeCompare([]byte(verifier), []byte(challenge)) == 1
	default:
		return false
	}
}
