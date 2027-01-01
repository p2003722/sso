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
	"os"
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

// ValidateAppWebURL 校验应用元数据中的 Web URL（homepage_url / client_uri / backchannel_logout_uri）。
// 仅允许空串或合法的 http/https 绝对地址，禁止控制字符与 javascript:/data: 等危险协议。
func ValidateAppWebURL(raw, fieldName string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if strings.ContainsAny(trimmed, "\r\n\t ") {
		return "", fmt.Errorf("%s 不得包含空白或换行字符", fieldName)
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("%s 格式无效", fieldName)
	}
	scheme := strings.ToLower(u.Scheme)
	if (scheme != "http" && scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("%s 仅支持 http/https 绝对地址", fieldName)
	}
	return trimmed, nil
}

// ValidateAppLogoURL 校验应用 Logo 地址，允许空串、站内 /uploads/ 相对路径或 http/https URL。
func ValidateAppLogoURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if strings.ContainsAny(trimmed, "\r\n\t \\") {
		return "", errors.New("logo_url 不得包含空白字符或反斜杠")
	}
	if strings.HasPrefix(trimmed, "/uploads/") {
		if strings.Contains(trimmed, "..") {
			return "", errors.New("logo_url 不得包含路径穿越片段")
		}
		return trimmed, nil
	}
	return ValidateAppWebURL(trimmed, "logo_url")
}

// allowedDynamicScopes 定义 RFC 7591 动态注册允许申请的标准 scope 白名单。
var allowedDynamicScopes = map[string]struct{}{
	"openid":         {},
	"profile":        {},
	"email":          {},
	"phone":          {},
	"groups":         {},
	"roles":          {},
	"offline_access": {},
}

func (s *OAuthService) CreateApplication(name string, redirectURIs, scopes []string, isConfidential bool, backchannelLogoutURI string, logoURL string, homepageURL string, forceHTTPS bool, isLaxRedirect bool, appType string, allowAutoRegister bool) (*database.Application, string, error) {
	var err error
	if backchannelLogoutURI, err = ValidateAppWebURL(backchannelLogoutURI, "backchannel_logout_uri"); err != nil {
		return nil, "", err
	}
	if homepageURL, err = ValidateAppWebURL(homepageURL, "homepage_url"); err != nil {
		return nil, "", err
	}
	if logoURL, err = ValidateAppLogoURL(logoURL); err != nil {
		return nil, "", err
	}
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
	database.InvalidateRuntimeCaches(s.db)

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
	// 校验 redirect_uris（动态注册客户端禁止泛域名通配，且仅允许 http/https 绝对地址）
	cleanedURIs, err := ValidateRegisteredRedirectURIs(meta.RedirectURIs, false)
	if err != nil {
		return nil, "", err
	}
	for _, uri := range cleanedURIs {
		u, parseErr := url.Parse(uri)
		if parseErr != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return nil, "", fmt.Errorf("非法的 redirect_uri: %s", uri)
		}
	}

	clientName := strings.TrimSpace(meta.ClientName)
	if clientName == "" {
		clientName = "动态注册客户端"
	}

	// scope 白名单过滤：动态注册仅允许申请标准 OIDC scope，缺省授予标准三件套
	var scopes []string
	seen := make(map[string]struct{})
	for _, sc := range strings.Fields(meta.Scope) {
		if _, ok := allowedDynamicScopes[sc]; !ok {
			continue
		}
		if _, dup := seen[sc]; dup {
			continue
		}
		seen[sc] = struct{}{}
		scopes = append(scopes, sc)
	}
	if len(scopes) == 0 {
		scopes = []string{"openid", "profile", "email"}
	}

	// 校验可选元数据 URL 协议（仅允许空串、http/https；logo_uri 允许 /uploads/）
	logoURI, err := ValidateAppLogoURL(meta.LogoURI)
	if err != nil {
		return nil, "", err
	}
	clientURI, err := ValidateAppWebURL(meta.ClientURI, "client_uri")
	if err != nil {
		return nil, "", err
	}

	// token_endpoint_auth_method=none → 公开客户端；其余（含缺省）→ 机密客户端
	isConfidential := meta.TokenEndpointAuthMethod != "none"

	app, secret, err := s.CreateApplication(
		clientName,
		cleanedURIs,
		scopes,
		isConfidential,
		"",        // backchannelLogoutURI
		logoURI,   // logoURL
		clientURI, // homepageURL
		false,     // forceHTTPS
		false,     // isLaxRedirect
		"universal",
		false,
	)
	if err != nil {
		return nil, "", err
	}
	// 标记为 RFC 7591 动态注册客户端，避免其回调域自动进入全局中继或登出白名单
	app.IsDynamic = true
	_ = s.db.Model(app).Update("is_dynamic", true).Error
	database.InvalidateRuntimeCaches(s.db)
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
	var err error
	if backchannelLogoutURI, err = ValidateAppWebURL(backchannelLogoutURI, "backchannel_logout_uri"); err != nil {
		return nil, err
	}
	if homepageURL, err = ValidateAppWebURL(homepageURL, "homepage_url"); err != nil {
		return nil, err
	}
	if logoURL, err = ValidateAppLogoURL(logoURL); err != nil {
		return nil, err
	}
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
	database.InvalidateRuntimeCaches(s.db)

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

// UpdateApplicationOIDCOptions 显式持久化应用级 OIDC 用户名映射开关（绕过 GORM 忽略布尔零值问题）。
func (s *OAuthService) UpdateApplicationOIDCOptions(appID string, preferCustomUsername bool) (*database.Application, error) {
	var app database.Application
	if err := s.db.First(&app, "id = ?", appID).Error; err != nil {
		return nil, errors.New("应用不存在")
	}
	if err := s.db.Model(&app).Updates(map[string]interface{}{
		"prefer_custom_username": preferCustomUsername,
	}).Error; err != nil {
		return nil, fmt.Errorf("更新应用 OIDC 选项失败: %w", err)
	}
	database.InvalidateRuntimeCaches(s.db)
	if err := s.db.First(&app, "id = ?", appID).Error; err != nil {
		return nil, fmt.Errorf("reload updated application: %w", err)
	}
	return &app, nil
}

// DeleteApplication 在事务内删除应用并级联吊销/清理全部关联令牌、授权码、同意记录、设备码、委托单及应用独立会话。
func (s *OAuthService) DeleteApplication(appID string) error {
	var app database.Application
	if err := s.db.First(&app, "id = ?", appID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return errors.New("application not found")
		}
		return fmt.Errorf("find application: %w", err)
	}

	err := s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&database.RefreshToken{}).Where("app_id = ?", appID).Update("is_revoked", true).Error; err != nil {
			return err
		}
		if err := tx.Where("app_id = ?", appID).Delete(&database.AuthorizationCode{}).Error; err != nil {
			return err
		}
		if err := tx.Where("app_id = ?", appID).Delete(&database.Consent{}).Error; err != nil {
			return err
		}
		if err := tx.Where("app_id = ?", appID).Delete(&database.DeviceCode{}).Error; err != nil {
			return err
		}
		if err := tx.Where("app_id = ?", appID).Delete(&database.AgentDelegation{}).Error; err != nil {
			return err
		}
		if app.ClientID != "" {
			if err := tx.Where("client_id = ?", app.ClientID).Delete(&database.SessionClient{}).Error; err != nil {
				return err
			}
			if err := tx.Where("session_type = ? AND client_id = ?", SessionTypeApp, app.ClientID).Delete(&database.Session{}).Error; err != nil {
				return err
			}
		}
		result := tx.Delete(&database.Application{}, "id = ?", appID)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return errors.New("application not found")
		}
		return nil
	})
	database.InvalidateRuntimeCaches(s.db)
	if err != nil {
		return fmt.Errorf("delete application: %w", err)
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

	// 原子消费授权码：必须带 used = false 条件并校验 RowsAffected，防并发重放兑换多次
	useRes := s.db.Model(&database.AuthorizationCode{}).
		Where("id = ? AND used = ?", ac.ID, false).
		Update("used", true)
	if useRes.Error != nil {
		return nil, fmt.Errorf("mark authorization code used: %w", useRes.Error)
	}
	if useRes.RowsAffected == 0 {
		// 疑似授权码重放：吊销同一会话下关联的 refresh token
		if ac.SessionID != "" {
			_ = s.db.Model(&database.RefreshToken{}).
				Where("session_id = ? AND app_id = ?", ac.SessionID, app.ID).
				Update("is_revoked", true).Error
		}
		return nil, errors.New("授权码已被使用")
	}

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
		if MatchRedirectURIPattern(uri, httpsURI, app.IsLaxRedirect) {
			hasHTTPS = true
		}
		if MatchRedirectURIPattern(uri, redirectURI, false) {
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
	parsedReq, parseErr := url.Parse(strings.TrimSpace(redirectURI))
	if parseErr != nil || parsedReq.Scheme == "" || parsedReq.User != nil {
		// 拒绝解析失败或携带 userinfo（如 http://localhost:@evil.com）的欺骗性 URI
		return false
	}

	// 仅非生产环境自动信任严格解析后的本地环回地址 (localhost, 127.0.0.1, [::1]) 方便本地开发调试
	if os.Getenv("APP_ENV") != "production" && strings.EqualFold(parsedReq.Scheme, "http") {
		host := strings.ToLower(parsedReq.Hostname())
		if host == "localhost" || host == "127.0.0.1" || host == "::1" {
			return true
		}
	}

	var uris []string
	if err := json.Unmarshal([]byte(app.RedirectURIs), &uris); err != nil {
		return false
	}
	for _, uri := range uris {
		if MatchRedirectURIPattern(uri, redirectURI, app.IsLaxRedirect) {
			return true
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
