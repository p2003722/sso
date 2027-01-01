package service

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Common token errors.
var (
	ErrInvalidToken = errors.New("无效的凭证")
	ErrExpiredToken = errors.New("凭证已过期")
	ErrRevokedToken = errors.New("凭证已撤销")
	ErrInvalidScope = errors.New("请求的授权范围超出原始授权")
)

// TokenService handles JWT and refresh token operations.
type TokenService struct {
	db         *gorm.DB
	cfg        *config.Config
	httpClient *http.Client
}

// NewTokenService creates a new TokenService.
func NewTokenService(db *gorm.DB, cfg *config.Config) *TokenService {
	return &TokenService{
		db:         db,
		cfg:        cfg,
		httpClient: &http.Client{Timeout: 3 * time.Second},
	}
}

// SetHTTPClient 允许自定义 Back-channel Logout HTTP 客户端（用于测试或代理调优）。
func (s *TokenService) SetHTTPClient(c *http.Client) {
	if c != nil {
		s.httpClient = c
	}
}

// CustomClaims defines the JWT claims structure.
type CustomClaims struct {
	UserID    string      `json:"uid"`
	Email     string      `json:"email"`
	Role      string      `json:"role"`
	Roles     []string    `json:"roles,omitempty"`
	Groups    []string    `json:"groups,omitempty"`
	SessionID string      `json:"sid,omitempty"`
	Scope     string      `json:"scope,omitempty"`
	TokenUse  string      `json:"token_use,omitempty"` // "access" | "id"
	// Act 描述「实际操作者」，用于 Agent 代人操作场景（RFC 8693 delegation）。
	// 当令牌由 AI Agent 代表用户签出时，sub=用户、act.sub=Agent 的 client_id，
	// 资源服务器据此区分「谁在操作」与「代表谁」。
	Act *ActorClaim `json:"act,omitempty"`
	jwt.RegisteredClaims
}

// ActorClaim 是 RFC 8693 §4.1 的 act 声明结构。
type ActorClaim struct {
	Sub      string `json:"sub"`                 // 实际操作者标识（Agent 的 client_id）
	ClientID string `json:"client_id,omitempty"` // 冗余便于消费方读取
	Type     string `json:"type,omitempty"`      // 固定为 "agent"，标识这是 Agent 代为操作
}


// GetJWTExpiry returns the configured JWT expiry duration.
func (s *TokenService) GetJWTExpiry() time.Duration {
	val := database.GetSetting(s.db, "jwt_expiry", "")
	if val != "" {
		if dur, err := time.ParseDuration(val); err == nil {
			return dur
		}
	}
	return s.cfg.JWTExpiry
}

// ResolveIssuer 返回当前实例对外声明的统一 OIDC Issuer（与 Discovery 保持完全一致）。
func (s *TokenService) ResolveIssuer() string {
	issuer := strings.TrimRight(strings.TrimSpace(database.GetSetting(s.db, "frontend_url", s.cfg.FrontendURL)), "/")
	if issuer == "" {
		issuer = "http://localhost:" + s.cfg.ServerPort
	}
	return issuer
}

// GenerateAccessToken creates a signed JWT for the given user.
//
// audience 非空时（授权码端点、小程序登录等 OAuth 应用流程）写入 aud 声明，
// 供第三方资源服务器本地验签时校验令牌受众，杜绝应用 A 的 token 被应用 B 接受；
// audience 为空（SSO 自有前端会话）时省略 aud 声明，与历史令牌行为一致。
func (s *TokenService) GenerateAccessToken(user *database.User, sessionID, audience string) (string, error) {
	return s.GenerateAccessTokenWithScope(user, sessionID, audience, "")
}

// GenerateAccessTokenWithScope 签发携带可选 scope 声明的访问令牌，用于 UserInfo 最小权限裁剪。
// 第三方应用令牌（audience != ""）在指定了 scope 时按最小权限裁剪 email / role / roles / groups 声明；
// 第一方门户令牌（audience == ""）保留完整声明。
func (s *TokenService) GenerateAccessTokenWithScope(user *database.User, sessionID, audience, scope string) (string, error) {
	now := time.Now()
	trimmedScope := strings.TrimSpace(scope)
	email := user.Email
	role := user.Role
	roles := []string{user.Role}
	groups := user.GroupSlice()
	if audience != "" {
		hasScope := func(target string) bool {
			if trimmedScope == "" {
				return false
			}
			for _, sc := range strings.Fields(trimmedScope) {
				if sc == target {
					return true
				}
			}
			return false
		}
		if !hasScope("email") {
			email = ""
		}
		if !hasScope("roles") {
			role = ""
			roles = nil
		}
		if !hasScope("groups") && !hasScope("roles") {
			groups = nil
		}
	}
	claims := CustomClaims{
		UserID:    user.ID,
		Email:     email,
		Role:      role,
		Roles:     roles,
		Groups:    groups,
		SessionID: sessionID,
		Scope:     trimmedScope,
		TokenUse:  "access",
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    s.ResolveIssuer(),
			Subject:   user.ID,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(s.GetJWTExpiry())),
			ID:        uuid.New().String(),
		},
	}
	if audience != "" {
		claims.Audience = jwt.ClaimStrings{audience}
	}

	token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	token.Header["kid"] = s.cfg.JWTKeyID
	signedToken, err := token.SignedString(s.cfg.JWTPrivateKey)
	if err != nil {
		return "", fmt.Errorf("sign access token: %w", err)
	}

	return signedToken, nil
}

// AgentTokenOptions 描述一次 Agent 相关令牌签发的可选参数。
type AgentTokenOptions struct {
	User      *database.User // 令牌主体（被代理用户）；client_credentials 场景可为 nil
	SessionID string         // 关联会话（可空）
	Audience  string         // aud（client_id）
	Scope     string         // 授权范围
	Expiry    time.Duration  // 有效期；<=0 时回落到默认 JWTExpiry
	Act       *ActorClaim    // 实际操作者（Agent）声明；nil 表示非代理令牌
}

// GenerateAgentAccessToken 签发一枚带 scope / act 声明的访问令牌，
// 服务于 Device Flow、Client Credentials 与 Agent 委托三类场景。
// 委托令牌的 subject 是「被代理用户」，act.sub 是「发起的 Agent」，
// 令资源服务器能从密码学上区分操作者与授权者。
func (s *TokenService) GenerateAgentAccessToken(opts AgentTokenOptions) (string, time.Duration, error) {
	now := time.Now()
	expiry := opts.Expiry
	if expiry <= 0 {
		expiry = s.GetJWTExpiry()
	}

	subject := ""
	userID := ""
	email := ""
	role := ""
	var roles []string
	var groups []string
	if opts.User != nil {
		subject = opts.User.ID
		userID = opts.User.ID
		email = opts.User.Email
		role = opts.User.Role
		if role != "" {
			roles = []string{role}
		}
		groups = opts.User.GroupSlice()
	} else if opts.Act != nil {
		// 纯机器令牌（client_credentials）：subject 为 Agent 自身
		subject = opts.Act.Sub
	}

	claims := CustomClaims{
		UserID:    userID,
		Email:     email,
		Role:      role,
		Roles:     roles,
		Groups:    groups,
		SessionID: opts.SessionID,
		Scope:     opts.Scope,
		TokenUse:  "access",
		Act:       opts.Act,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    s.ResolveIssuer(),
			Subject:   subject,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(expiry)),
			ID:        uuid.New().String(),
		},
	}
	if opts.Audience != "" {
		claims.Audience = jwt.ClaimStrings{opts.Audience}
	}

	token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	token.Header["kid"] = s.cfg.JWTKeyID
	signedToken, err := token.SignedString(s.cfg.JWTPrivateKey)
	if err != nil {
		return "", 0, fmt.Errorf("sign agent access token: %w", err)
	}
	return signedToken, expiry, nil
}

// GenerateRefreshToken creates a random refresh token and stores its hash in the database.
func (s *TokenService) GenerateRefreshToken(user *database.User, appID string) (string, error) {
	return s.GenerateRefreshTokenWithSessionAndScope(user, appID, "", "")
}

// GenerateRefreshTokenWithSession 生成绑定可选 session_id 的 refresh token，用于应用独立会话联动注销与续签。
func (s *TokenService) GenerateRefreshTokenWithSession(user *database.User, appID, sessionID string) (string, error) {
	return s.GenerateRefreshTokenWithSessionAndScope(user, appID, sessionID, "")
}

// GenerateRefreshTokenWithSessionAndScope 生成绑定可选 session_id 与授权 scopes 的 refresh token，防止刷新后 Scope 放大。
func (s *TokenService) GenerateRefreshTokenWithSessionAndScope(user *database.User, appID, sessionID, scopes string) (string, error) {
	rawToken := generateSecureToken(48)
	tokenHash := hashSHA256(rawToken)
	familyID := uuid.New().String()

	rt := &database.RefreshToken{
		ID:        uuid.New().String(),
		TokenHash: tokenHash,
		UserID:    user.ID,
		AppID:     appID,
		SessionID: sessionID,
		Scopes:    strings.TrimSpace(scopes),
		FamilyID:  familyID,
		ExpiresAt: time.Now().Add(30 * 24 * time.Hour), // 30 days
		IsRevoked: false,
	}

	if err := s.db.Create(rt).Error; err != nil {
		return "", fmt.Errorf("store refresh token: %w", err)
	}

	return rawToken, nil
}

// RefreshAccessToken validates a refresh token, rotates it, and returns a new access token and refresh token.
func (s *TokenService) RefreshAccessToken(rawRefreshToken string) (string, string, error) {
	at, rt, _, err := s.RefreshAccessTokenWithScope(rawRefreshToken, "")
	return at, rt, err
}

// RefreshAccessTokenWithScope 轮换 refresh token 并严格保留/仅允许缩减原始授权 scope（RFC 6749 §6）。
func (s *TokenService) RefreshAccessTokenWithScope(rawRefreshToken, requestedScope string) (string, string, string, error) {
	tokenHash := hashSHA256(rawRefreshToken)

	var rt database.RefreshToken
	err := s.db.Where("token_hash = ?", tokenHash).First(&rt).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", "", "", ErrInvalidToken
	}
	if err != nil {
		return "", "", "", fmt.Errorf("find refresh token: %w", err)
	}

	if rt.IsRevoked {
		// Token reuse detected - revoke entire family
		s.db.Model(&database.RefreshToken{}).
			Where("family_id = ?", rt.FamilyID).
			Update("is_revoked", true)
		return "", "", "", ErrRevokedToken
	}

	if time.Now().After(rt.ExpiresAt) {
		return "", "", "", ErrExpiredToken
	}

	// 若 refresh_token 绑定了应用，应用必须仍然存在；若应用已被删除，立即吊销令牌族并拒绝刷新，防止退化为无 aud 的第一方令牌提权
	now := time.Now()
	var app *database.Application
	if rt.AppID != "" {
		var loadedApp database.Application
		if err := s.db.Select("id, client_id, app_session_ttl_hours").First(&loadedApp, "id = ?", rt.AppID).Error; err != nil {
			_ = s.RevokeRefreshTokenFamily(rt.FamilyID)
			return "", "", "", ErrRevokedToken
		}
		app = &loadedApp
	}
	if rt.SessionID != "" {
		var sess database.Session
		if err := s.db.Where("id = ? AND expires_at > ?", rt.SessionID, now).First(&sess).Error; err != nil {
			_ = s.RevokeRefreshTokenFamily(rt.FamilyID)
			return "", "", "", ErrRevokedToken
		}
		// 滑动续签并刷新最近活跃时间
		ttl := s.resolveSessionTTL(sess.SessionType, app)
		updates := map[string]interface{}{"last_active_at": now}
		if ttl > 0 && sess.ExpiresAt.Sub(now) < ttl/2 {
			updates["expires_at"] = now.Add(ttl)
		}
		_ = s.db.Model(&sess).Updates(updates).Error
	}

	// 先检查用户状态（禁用或注销中的用户一律拒绝续签并吊销整个族）
	var user database.User
	if err := s.db.First(&user, "id = ?", rt.UserID).Error; err != nil {
		return "", "", "", fmt.Errorf("find user: %w", err)
	}
	if !user.IsActive {
		_ = s.RevokeRefreshTokenFamily(rt.FamilyID)
		return "", "", "", ErrUserDisabled
	}
	if user.DeletionScheduledAt != nil {
		_ = s.RevokeRefreshTokenFamily(rt.FamilyID)
		return "", "", "", ErrRevokedToken
	}

	// 保持受众：refresh_token 记录了签发应用（AppID），反查其 ClientID
	audience := ""
	if app != nil {
		audience = app.ClientID
	}

	// 计算有效授权范围：优先沿用 refresh_token 持久化 scopes；存量老令牌回填 consent；仍为空且属第三方应用时收敛为最小 openid
	origScopes := strings.TrimSpace(rt.Scopes)
	if origScopes == "" && rt.AppID != "" {
		var consent database.Consent
		if err := s.db.Select("granted_scopes").Where("user_id = ? AND app_id = ?", rt.UserID, rt.AppID).First(&consent).Error; err == nil {
			origScopes = strings.TrimSpace(consent.GrantedScopes)
		}
	}
	if origScopes == "" && audience != "" {
		origScopes = "openid"
	}

	effectiveScope := origScopes
	if reqScope := strings.TrimSpace(requestedScope); reqScope != "" {
		allowedSet := make(map[string]struct{})
		for _, sc := range strings.Fields(origScopes) {
			allowedSet[sc] = struct{}{}
		}
		reqFields := strings.Fields(reqScope)
		for _, sc := range reqFields {
			if _, ok := allowedSet[sc]; !ok {
				return "", "", "", ErrInvalidScope
			}
		}
		effectiveScope = strings.Join(reqFields, " ")
	}

	// 原子吊销旧 Refresh Token：防止并发刷新分叉出多份有效令牌，触发重放保护
	revokeRes := s.db.Model(&database.RefreshToken{}).
		Where("id = ? AND is_revoked = ?", rt.ID, false).
		Update("is_revoked", true)
	if revokeRes.Error != nil {
		return "", "", "", fmt.Errorf("revoke old refresh token: %w", revokeRes.Error)
	}
	if revokeRes.RowsAffected == 0 {
		_ = s.RevokeRefreshTokenFamily(rt.FamilyID)
		return "", "", "", ErrRevokedToken
	}

	accessToken, err := s.GenerateAccessTokenWithScope(&user, rt.SessionID, audience, effectiveScope)
	if err != nil {
		return "", "", "", err
	}

	// Generate new refresh token in the same family, session and original scope ceiling
	newRawToken := generateSecureToken(48)
	newTokenHash := hashSHA256(newRawToken)

	newRT := &database.RefreshToken{
		ID:        uuid.New().String(),
		TokenHash: newTokenHash,
		UserID:    rt.UserID,
		AppID:     rt.AppID,
		SessionID: rt.SessionID,
		Scopes:    origScopes,
		FamilyID:  rt.FamilyID,
		ExpiresAt: now.Add(30 * 24 * time.Hour),
		IsRevoked: false,
	}

	if err := s.db.Create(newRT).Error; err != nil {
		return "", "", "", fmt.Errorf("store new refresh token: %w", err)
	}

	return accessToken, newRawToken, effectiveScope, nil
}

func (s *TokenService) resolveSessionTTL(sessionType string, app *database.Application) time.Duration {
	if sessionType == SessionTypeApp && app != nil && app.AppSessionTTLHours > 0 {
		return time.Duration(app.AppSessionTTLHours) * time.Hour
	}
	val := database.GetSetting(s.db, "session_expiry", "")
	if val != "" {
		if dur, err := time.ParseDuration(val); err == nil && dur > 0 {
			return dur
		}
	}
	return 7 * 24 * time.Hour
}

// FindRefreshToken 按原始 refresh token 查询数据库记录。
func (s *TokenService) FindRefreshToken(rawToken string) (*database.RefreshToken, error) {
	if rawToken == "" {
		return nil, ErrInvalidToken
	}
	tokenHash := hashSHA256(rawToken)
	var rt database.RefreshToken
	if err := s.db.Where("token_hash = ?", tokenHash).First(&rt).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrInvalidToken
		}
		return nil, err
	}
	return &rt, nil
}

// RevokeRefreshTokenFamily 吊销同一轮换族下的全部 refresh token。
func (s *TokenService) RevokeRefreshTokenFamily(familyID string) error {
	if familyID == "" {
		return nil
	}
	return s.db.Model(&database.RefreshToken{}).
		Where("family_id = ?", familyID).
		Update("is_revoked", true).Error
}

// RevokeRefreshTokensBySessionIDs 批量吊销绑定指定会话 ID 的全部 refresh token。
func (s *TokenService) RevokeRefreshTokensBySessionIDs(sessionIDs []string) error {
	if len(sessionIDs) == 0 {
		return nil
	}
	return s.db.Model(&database.RefreshToken{}).
		Where("session_id IN ?", sessionIDs).
		Update("is_revoked", true).Error
}

// ParseIDTokenHint 验签并解析 OIDC id_token_hint（允许过期令牌），返回 sub / sid / aud(client_id)。
func (s *TokenService) ParseIDTokenHint(idToken string) (sub, sid, clientID string, err error) {
	if strings.TrimSpace(idToken) == "" {
		return "", "", "", ErrInvalidToken
	}
	claims := jwt.MapClaims{}
	token, err := jwt.ParseWithClaims(idToken, claims, func(t *jwt.Token) (interface{}, error) {
		if _, ok := t.Method.(*jwt.SigningMethodRSA); !ok {
			return nil, fmt.Errorf("unexpected signing method: %v", t.Header["alg"])
		}
		if kid, _ := t.Header["kid"].(string); kid != "" &&
			s.cfg.JWTPreviousPublicKey != nil && kid == s.cfg.JWTPreviousKeyID {
			return s.cfg.JWTPreviousPublicKey, nil
		}
		return s.cfg.JWTPublicKey, nil
	}, jwt.WithoutClaimsValidation())
	if err != nil || !token.Valid {
		return "", "", "", ErrInvalidToken
	}
	sub, _ = claims["sub"].(string)
	sid, _ = claims["sid"].(string)
	switch aud := claims["aud"].(type) {
	case string:
		clientID = aud
	case []interface{}:
		if len(aud) > 0 {
			clientID, _ = aud[0].(string)
		}
	}
	if sub == "" {
		return "", "", "", ErrInvalidToken
	}
	return sub, sid, clientID, nil
}

// RevokeRefreshToken marks a refresh token as revoked.
func (s *TokenService) RevokeRefreshToken(rawToken string) error {
	tokenHash := hashSHA256(rawToken)
	result := s.db.Model(&database.RefreshToken{}).
		Where("token_hash = ?", tokenHash).
		Update("is_revoked", true)
	if result.Error != nil {
		return fmt.Errorf("revoke refresh token: %w", result.Error)
	}
	return nil
}

// ValidateAccessToken parses and validates a JWT access token.
//
// expectedAudience 可选：传入后要求令牌的 aud 声明存在且包含该值（缺失 aud 的
// 令牌直接判为无效），供第三方资源服务器做严格受众校验。SSO 内部共享端点
// （/api/user/*、userinfo 等）不传该参数，接受任何应用签发的令牌，与历史行为一致。
func (s *TokenService) ValidateAccessToken(tokenString string, expectedAudience ...string) (*CustomClaims, error) {
	var parserOpts []jwt.ParserOption
	if len(expectedAudience) > 0 && expectedAudience[0] != "" {
		parserOpts = append(parserOpts, jwt.WithAudience(expectedAudience[0]))
	}

	token, err := jwt.ParseWithClaims(tokenString, &CustomClaims{}, func(t *jwt.Token) (interface{}, error) {
		if _, ok := t.Method.(*jwt.SigningMethodRSA); !ok {
			return nil, fmt.Errorf("unexpected signing method: %v", t.Header["alg"])
		}
		// 密钥轮换过渡期：按 kid 匹配上一代公钥；无 kid 或不匹配时使用当前公钥
		if kid, _ := t.Header["kid"].(string); kid != "" &&
			s.cfg.JWTPreviousPublicKey != nil && kid == s.cfg.JWTPreviousKeyID {
			return s.cfg.JWTPreviousPublicKey, nil
		}
		return s.cfg.JWTPublicKey, nil
	}, parserOpts...)
	if err != nil {
		return nil, fmt.Errorf("parse token: %w", err)
	}

	claims, ok := token.Claims.(*CustomClaims)
	if !ok || !token.Valid {
		return nil, ErrInvalidToken
	}
	// 严禁把 OIDC ID Token 当作 Access Token 消费
	if claims.TokenUse != "" && claims.TokenUse != "access" {
		return nil, ErrInvalidToken
	}
	if claims.TokenUse == "" && claims.UserID == "" && claims.Act == nil {
		return nil, ErrInvalidToken
	}

	return claims, nil
}

// hashSHA256 returns a hex-encoded SHA-256 hash.
func hashSHA256(data string) string {
	h := sha256.Sum256([]byte(data))
	return hex.EncodeToString(h[:])
}

// generateSecureToken generates a cryptographically secure random hex string.
func generateSecureToken(length int) string {
	const charset = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
	b := make([]byte, length)
	for i := range b {
		n, _ := rand.Int(rand.Reader, big.NewInt(int64(len(charset))))
		b[i] = charset[n.Int64()]
	}
	return string(b)
}

// RegisterSessionClient associates a session with a client ID.
func (s *TokenService) RegisterSessionClient(sessionID, clientID string) error {
	if sessionID == "" || clientID == "" {
		return nil
	}

	var count int64
	err := s.db.Model(&database.SessionClient{}).
		Where("session_id = ? AND client_id = ?", sessionID, clientID).
		Count(&count).Error
	if err != nil {
		return fmt.Errorf("check session client: %w", err)
	}

	if count > 0 {
		return nil
	}

	sc := &database.SessionClient{
		ID:        uuid.New().String(),
		SessionID: sessionID,
		ClientID:  clientID,
		CreatedAt: time.Now(),
	}

	if err := s.db.Create(sc).Error; err != nil {
		return fmt.Errorf("create session client: %w", err)
	}

	return nil
}

// GenerateIDToken generates a signed OIDC ID Token for the client.
func (s *TokenService) GenerateIDToken(user *database.User, clientID, sessionID, nonce string) (string, error) {
	return s.GenerateIDTokenWithScope(user, clientID, sessionID, nonce, "")
}

// scopeAllows 辅助判断非空 scope 字符串是否包含指定权限项。
func scopeAllows(scopeStr, target string) bool {
	if strings.TrimSpace(scopeStr) == "" {
		return true
	}
	for _, s := range strings.Fields(scopeStr) {
		if s == target {
			return true
		}
	}
	return false
}

// GenerateIDTokenWithScope 按应用级 prefer_custom_username 开关与请求的 scope 裁剪签发 OIDC ID Token。
func (s *TokenService) GenerateIDTokenWithScope(user *database.User, clientID, sessionID, nonce, scope string) (string, error) {
	now := time.Now()
	issuer := s.ResolveIssuer()

	claims := jwt.MapClaims{
		"iss":       issuer,
		"sub":       user.ID,
		"aud":       clientID,
		"token_use": "id",
		"exp":       now.Add(s.GetJWTExpiry()).Unix(),
		"iat":       now.Unix(),
	}

	if sessionID != "" {
		claims["sid"] = sessionID
	}
	if nonce != "" {
		claims["nonce"] = nonce
	}

	preferCustom := false
	if clientID != "" && s.db != nil {
		var app database.Application
		if err := s.db.Select("prefer_custom_username").Where("client_id = ?", clientID).First(&app).Error; err == nil {
			preferCustom = app.PreferCustomUsername
		}
	}

	preferredUsername := user.ID
	if preferCustom && strings.TrimSpace(user.Username) != "" {
		preferredUsername = user.Username
	}

	name := user.DisplayName
	if name == "" {
		name = user.Username
	}
	if name == "" {
		name = user.ID
	}

	claims["preferred_username"] = preferredUsername
	claims["username"] = preferredUsername
	claims["login"] = preferredUsername
	claims["user_id"] = user.ID
	claims["custom_username"] = user.Username
	claims["display_username"] = user.Username

	hasProfile := scopeAllows(scope, "profile")
	hasEmail := scopeAllows(scope, "email")
	hasGroupsOrRoles := scopeAllows(scope, "groups") || scopeAllows(scope, "roles")

	if hasProfile || hasGroupsOrRoles {
		claims["role"] = user.Role
		claims["roles"] = []string{user.Role}
		claims["groups"] = user.GroupSlice()
	}
	if hasProfile {
		claims["name"] = name
		claims["nickname"] = name
		avatarURL := user.AvatarURL
		if avatarURL != "" {
			if !strings.HasPrefix(avatarURL, "http://") && !strings.HasPrefix(avatarURL, "https://") {
				if !strings.HasPrefix(avatarURL, "/") {
					avatarURL = "/" + avatarURL
				}
				avatarURL = strings.TrimRight(issuer, "/") + avatarURL
			}
			claims["picture"] = avatarURL
			claims["avatar"] = avatarURL
			claims["avatar_url"] = avatarURL
		}
	}
	if hasEmail {
		claims["email"] = user.Email
		claims["email_verified"] = user.EmailVerified
	}

	token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	token.Header["kid"] = s.cfg.JWTKeyID
	signedToken, err := token.SignedString(s.cfg.JWTPrivateKey)
	if err != nil {
		return "", fmt.Errorf("sign ID token: %w", err)
	}

	return signedToken, nil
}

// LogoutTokenClaims represents the claims of an OIDC Logout Token.
type LogoutTokenClaims struct {
	Events map[string]interface{} `json:"events"`
	Sid    string                 `json:"sid,omitempty"`
	jwt.RegisteredClaims
}

// TriggerBackchannelLogout 触发精准单点登出（SLO）推送并同步吊销关联 refresh token：
//   - 若为独立应用会话（session_type='app'）：仅向该会话绑定的 client_id 推送精确 sub+sid，绝不误伤其他应用；
//   - 若为门户主会话（portal）：向挂载在该门户会话下的 session_clients 推送。
func (s *TokenService) TriggerBackchannelLogout(sessionIDs []string) {
	if len(sessionIDs) == 0 {
		return
	}

	// 同步吊销绑定这些会话的全部 refresh token
	if err := s.RevokeRefreshTokensBySessionIDs(sessionIDs); err != nil {
		log.Printf("[SLO] Failed to revoke refresh tokens for sessions %v: %v", sessionIDs, err)
	}

	var sessions []database.Session
	if err := s.db.Where("id IN ?", sessionIDs).Find(&sessions).Error; err != nil {
		log.Printf("[SLO] Failed to fetch sessions %v: %v", sessionIDs, err)
		return
	}
	sessByID := make(map[string]database.Session, len(sessions))
	var portalSessionIDs []string
	for _, sess := range sessions {
		sessByID[sess.ID] = sess
		if sess.SessionType == SessionTypeApp {
			if sess.ClientID == "" {
				continue
			}
			var app database.Application
			if err := s.db.Where("client_id = ?", sess.ClientID).First(&app).Error; err != nil {
				log.Printf("[SLO] Application not found for app session %s client %s: %v", sess.ID, sess.ClientID, err)
				continue
			}
			if app.BackchannelLogoutURI == "" {
				continue
			}
			go s.sendBackchannelLogoutRequest(sess.UserID, app.ClientID, app.BackchannelLogoutURI, sess.ID)
		} else {
			portalSessionIDs = append(portalSessionIDs, sess.ID)
		}
	}

	if len(portalSessionIDs) > 0 {
		var sessionClients []database.SessionClient
		if err := s.db.Where("session_id IN ?", portalSessionIDs).Find(&sessionClients).Error; err != nil {
			log.Printf("[SLO] Failed to fetch session clients for sessions %v: %v", portalSessionIDs, err)
		} else {
			for _, sc := range sessionClients {
				sess, ok := sessByID[sc.SessionID]
				if !ok {
					continue
				}
				var app database.Application
				if err := s.db.Where("client_id = ?", sc.ClientID).First(&app).Error; err != nil {
					log.Printf("[SLO] Application not found for client ID %s: %v", sc.ClientID, err)
					continue
				}
				if app.BackchannelLogoutURI == "" {
					continue
				}
				go s.sendBackchannelLogoutRequest(sess.UserID, app.ClientID, app.BackchannelLogoutURI, sc.SessionID)
			}
		}
	}

	// Clean up session clients records
	if err := s.db.Where("session_id IN ?", sessionIDs).Delete(&database.SessionClient{}).Error; err != nil {
		log.Printf("[SLO] Failed to clean up session clients for sessions %v: %v", sessionIDs, err)
	}
}

func (s *TokenService) sendBackchannelLogoutRequest(userID, clientID, logoutURI, sessionID string) {
	now := time.Now()
	issuer := s.ResolveIssuer()

	claims := LogoutTokenClaims{
		Events: map[string]interface{}{
			"http://schemas.openid.net/event/backchannel-logout": map[string]interface{}{},
		},
		Sid: sessionID,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    issuer,
			Subject:   userID,
			Audience:  jwt.ClaimStrings{clientID},
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(2 * time.Minute)),
			ID:        uuid.New().String(),
		},
	}

	token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	token.Header["kid"] = s.cfg.JWTKeyID
	signedToken, err := token.SignedString(s.cfg.JWTPrivateKey)
	if err != nil {
		log.Printf("[SLO] Failed to sign logout token for user %s, client %s: %v", userID, clientID, err)
		return
	}

	// 校验目标 URL 并使用内置 SSRF 防护与禁止重定向的出站客户端
	if _, err := ValidateAppWebURL(logoutURI, "backchannel_logout_uri"); err != nil {
		log.Printf("[SLO] Blocked invalid logout URI %s: %v", logoutURI, err)
		return
	}

	// POST to the client's Back-Channel Logout URI
	client := s.httpClient
	if client == nil {
		allowLoopback := s.cfg != nil && strings.EqualFold(s.cfg.AppEnv, "development")
		client = NewSafeOutboundHTTPClient(3*time.Second, !allowLoopback, false)
	}

	form := url.Values{}
	form.Set("logout_token", signedToken)

	resp, err := client.PostForm(logoutURI, form)
	if err != nil {
		log.Printf("[SLO] Failed to send logout request to %s: %v", logoutURI, err)
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		log.Printf("[SLO] Logout request to %s returned status %d", logoutURI, resp.StatusCode)
		return
	}

	log.Printf("[SLO] Successfully sent logout token to %s for session %s", logoutURI, sessionID)
}



