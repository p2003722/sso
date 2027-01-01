package service

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"sso-server/internal/database"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

const (
	// LoginRelayTTL 为跨端链接授权单的有效期（5 分钟）。
	LoginRelayTTL = 5 * time.Minute
	// LoginRelayCooldown 为授权端完成身份校验后必须等待的最小冷静期（3 秒）。
	LoginRelayCooldown = 3 * time.Second
)

var (
	ErrRelayNotFound            = errors.New("跨端登录链接不存在")
	ErrRelayExpired             = errors.New("跨端登录链接已过期，请重新生成")
	ErrRelayInvalidState        = errors.New("当前登录链接状态不可执行该操作")
	ErrRelayConfirmUnauthorized = errors.New("无权确认该跨端登录请求，请重新完成身份验证")
)

// RelayCooldownError 表示目标端尚处于强制安全冷静期内，携带剩余毫秒数供前端展示倒计时。
type RelayCooldownError struct {
	Remaining time.Duration
}

func (e *RelayCooldownError) Error() string {
	return "安全冷静期尚未结束，请核对信息并等待倒计时结束后再确认"
}

func generateRandomHexToken(byteLen int) (string, error) {
	b := make([]byte, byteLen)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("生成随机令牌失败: %w", err)
	}
	return hex.EncodeToString(b), nil
}

// resolveRelayProvider 校验并返回适合跨端链接使用的渠道标识：
// - "any" / "" 代表不限渠道（支持已登录端直接确认或任意已启用渠道）
// - "wechat" 时若系统已启用 wechat_mp，优先解析为 wechat_mp 以便微信内走 JSAPI 免扫码授权
func (s *AuthService) resolveRelayProvider(providerName string) (string, error) {
	p := strings.TrimSpace(strings.ToLower(providerName))
	if p == "" || p == "any" {
		return "any", nil
	}

	if p == "wechat" {
		var mp database.SocialConfig
		if err := s.db.Where("provider = ? AND is_active = ?", "wechat_mp", true).First(&mp).Error; err == nil {
			return "wechat_mp", nil
		}
		var wx database.SocialConfig
		if err := s.db.Where("provider = ? AND is_active = ?", "wechat", true).First(&wx).Error; err == nil {
			return "wechat", nil
		}
		return "", errors.New("微信登录渠道暂未启用")
	}

	var sc database.SocialConfig
	if err := s.db.Where("provider = ? AND is_active = ?", p, true).First(&sc).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", errors.New("该第三方登录渠道暂未启用")
		}
		return "", fmt.Errorf("查询登录渠道失败: %w", err)
	}
	return p, nil
}

// authorizeRelayConfirm 校验当前授权端是否有权确认或拒绝进入待确认态的授权单。
func authorizeRelayConfirm(relay *database.LoginRelay, rawConfirmToken, actingUserID string) bool {
	if rawConfirmToken != "" && relay.ConfirmTokenHash != "" && hashToken(rawConfirmToken) == relay.ConfirmTokenHash {
		return true
	}
	if actingUserID != "" && relay.UserID != "" && actingUserID == relay.UserID {
		return true
	}
	return false
}

// CanConfirmLoginRelay 供控制器校验授权端是否有权查看及确认该待确认授权单。
func (s *AuthService) CanConfirmLoginRelay(relay *database.LoginRelay, rawConfirmToken, actingUserID string) bool {
	if relay == nil {
		return false
	}
	return authorizeRelayConfirm(relay, rawConfirmToken, actingUserID)
}

// CreateLoginRelay 创建一条新的跨端链接授权单，返回持久化记录与发起端私有明文 pollToken。
func (s *AuthService) CreateLoginRelay(providerName, requesterIP, requesterUA string) (*database.LoginRelay, string, error) {
	resolvedProvider, err := s.resolveRelayProvider(providerName)
	if err != nil {
		return nil, "", err
	}

	rawPollToken, err := generateRandomHexToken(32)
	if err != nil {
		return nil, "", err
	}

	var location string
	if s.ipService != nil && requesterIP != "" {
		location = s.ipService.Lookup(requesterIP)
	}

	relay := &database.LoginRelay{
		ID:                uuid.New().String(),
		PollTokenHash:     hashToken(rawPollToken),
		Provider:          resolvedProvider,
		Status:            "pending",
		RequesterIP:       requesterIP,
		RequesterUA:       requesterUA,
		RequesterLocation: location,
		ExpiresAt:         time.Now().Add(LoginRelayTTL),
	}

	if err := s.db.Create(relay).Error; err != nil {
		return nil, "", fmt.Errorf("创建跨端登录链接失败: %w", err)
	}
	return relay, rawPollToken, nil
}

// GetLoginRelayByID 按 ID 查询跨端授权单。
func (s *AuthService) GetLoginRelayByID(relayID string) (*database.LoginRelay, error) {
	if strings.TrimSpace(relayID) == "" {
		return nil, ErrRelayNotFound
	}
	var relay database.LoginRelay
	err := s.db.First(&relay, "id = ?", relayID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrRelayNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("查询跨端登录链接失败: %w", err)
	}
	return &relay, nil
}

// GetLoginRelayByPollToken 通过发起端私有 pollToken 查询授权单。
func (s *AuthService) GetLoginRelayByPollToken(rawPollToken string) (*database.LoginRelay, error) {
	clean := strings.TrimSpace(rawPollToken)
	if clean == "" {
		return nil, ErrRelayNotFound
	}
	var relay database.LoginRelay
	err := s.db.First(&relay, "poll_token_hash = ?", hashToken(clean)).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrRelayNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("查询跨端登录状态失败: %w", err)
	}
	return &relay, nil
}

// AttachRelayIdentity 在目标端完成身份核验后绑定目标用户，置入 awaiting_confirm 并开启 3 秒强制冷静期。
func (s *AuthService) AttachRelayIdentity(relayID, userID, authProvider string) (*database.LoginRelay, string, error) {
	relay, err := s.GetLoginRelayByID(relayID)
	if err != nil {
		return nil, "", err
	}
	if time.Now().After(relay.ExpiresAt) {
		return nil, "", ErrRelayExpired
	}
	if relay.Status != "pending" {
		return nil, "", ErrRelayInvalidState
	}

	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, "", ErrUserNotFound
		}
		return nil, "", fmt.Errorf("查询关联用户失败: %w", err)
	}
	if !user.IsActive {
		return nil, "", ErrUserDisabled
	}
	if user.DeletionScheduledAt != nil {
		return nil, "", ErrAccountPendingDeletion
	}

	rawConfirmToken, err := generateRandomHexToken(32)
	if err != nil {
		return nil, "", err
	}

	confirmReadyAt := time.Now().Add(LoginRelayCooldown)
	confirmHash := hashToken(rawConfirmToken)

	res := s.db.Model(&database.LoginRelay{}).
		Where("id = ? AND status = ?", relay.ID, "pending").
		Updates(map[string]interface{}{
			"status":             "awaiting_confirm",
			"user_id":            user.ID,
			"auth_provider":      authProvider,
			"confirm_token_hash": confirmHash,
			"confirm_ready_at":   &confirmReadyAt,
		})
	if res.Error != nil {
		return nil, "", fmt.Errorf("更新待确认状态失败: %w", res.Error)
	}
	if res.RowsAffected == 0 {
		return nil, "", ErrRelayInvalidState
	}

	updated, err := s.GetLoginRelayByID(relay.ID)
	if err != nil {
		return nil, "", err
	}
	return updated, rawConfirmToken, nil
}

// ApproveLoginRelay 校验授权凭证与服务端强制 3 秒冷静期，通过后原子标记为 approved。
func (s *AuthService) ApproveLoginRelay(relayID, rawConfirmToken, actingUserID string) (*database.LoginRelay, error) {
	relay, err := s.GetLoginRelayByID(relayID)
	if err != nil {
		return nil, err
	}
	if time.Now().After(relay.ExpiresAt) {
		return nil, ErrRelayExpired
	}
	if relay.Status != "awaiting_confirm" {
		return nil, ErrRelayInvalidState
	}
	if !authorizeRelayConfirm(relay, rawConfirmToken, actingUserID) {
		return nil, ErrRelayConfirmUnauthorized
	}

	now := time.Now()
	if relay.ConfirmReadyAt == nil || now.Before(*relay.ConfirmReadyAt) {
		remaining := LoginRelayCooldown
		if relay.ConfirmReadyAt != nil {
			remaining = relay.ConfirmReadyAt.Sub(now)
		}
		return nil, &RelayCooldownError{Remaining: remaining}
	}

	res := s.db.Model(&database.LoginRelay{}).
		Where("id = ? AND status = ?", relay.ID, "awaiting_confirm").
		Updates(map[string]interface{}{
			"status":      "approved",
			"approved_at": &now,
		})
	if res.Error != nil {
		return nil, fmt.Errorf("确认授权失败: %w", res.Error)
	}
	if res.RowsAffected == 0 {
		return nil, ErrRelayInvalidState
	}

	return s.GetLoginRelayByID(relay.ID)
}

// DenyLoginRelay 拒绝此次跨端登录请求：
// pending 状态允许直接拦截（防陌生人钓鱼链），awaiting_confirm 状态需核验确认凭证或同一登录用户。
func (s *AuthService) DenyLoginRelay(relayID, rawConfirmToken, actingUserID string) (*database.LoginRelay, error) {
	relay, err := s.GetLoginRelayByID(relayID)
	if err != nil {
		return nil, err
	}
	if time.Now().After(relay.ExpiresAt) {
		return nil, ErrRelayExpired
	}
	if relay.Status != "pending" && relay.Status != "awaiting_confirm" {
		return nil, ErrRelayInvalidState
	}
	if relay.Status == "awaiting_confirm" && !authorizeRelayConfirm(relay, rawConfirmToken, actingUserID) {
		return nil, ErrRelayConfirmUnauthorized
	}

	res := s.db.Model(&database.LoginRelay{}).
		Where("id = ? AND status IN ?", relay.ID, []string{"pending", "awaiting_confirm"}).
		Update("status", "denied")
	if res.Error != nil {
		return nil, fmt.Errorf("拒绝授权失败: %w", res.Error)
	}
	if res.RowsAffected == 0 {
		return nil, ErrRelayInvalidState
	}

	return s.GetLoginRelayByID(relay.ID)
}

// ConsumeLoginRelay 由发起端持 pollToken 一次性领取已批准的登录态：
// 原子将 approved 转为 consumed，并严格执行 2FA 策略，通过后为发起端创建新会话。
func (s *AuthService) ConsumeLoginRelay(rawPollToken, ip, userAgent, deviceID string, opts ...SessionCreateOptions) (*database.User, *database.Session, *database.LoginRelay, error) {
	relay, err := s.GetLoginRelayByPollToken(rawPollToken)
	if err != nil {
		return nil, nil, nil, err
	}
	if time.Now().After(relay.ExpiresAt) {
		return nil, nil, nil, ErrRelayExpired
	}
	if relay.Status != "approved" || relay.UserID == "" {
		return nil, nil, nil, ErrRelayInvalidState
	}

	var user database.User
	if err := s.db.First(&user, "id = ?", relay.UserID).Error; err != nil {
		return nil, nil, nil, ErrUserNotFound
	}
	if !user.IsActive {
		return nil, nil, nil, ErrUserDisabled
	}
	if user.DeletionScheduledAt != nil {
		return nil, nil, nil, ErrAccountPendingDeletion
	}

	res := s.db.Model(&database.LoginRelay{}).
		Where("id = ? AND status = ?", relay.ID, "approved").
		Update("status", "consumed")
	if res.Error != nil {
		return nil, nil, nil, fmt.Errorf("领取登录状态失败: %w", res.Error)
	}
	if res.RowsAffected == 0 {
		return nil, nil, nil, ErrRelayInvalidState
	}
	relay.Status = "consumed"

	// 严格保留 2FA 安全边界：如目标设备需要两步验证，不直接发放会话 Cookie
	if errType, required := s.checkTwoFactorRequirement(&user, ip, userAgent, deviceID); required {
		tempToken, err := s.generateTwoFactorTempToken(&user, deviceID, errType)
		if err != nil {
			return nil, nil, relay, fmt.Errorf("生成两步验证临时令牌失败: %w", err)
		}
		return &user, nil, relay, &TwoFactorError{
			Type:      errType,
			UserID:    user.ID,
			TempToken: tempToken,
		}
	}

	session, err := s.createSessionWithOptions(user.ID, ip, userAgent, deviceID, resolveSessionOptions(opts...))
	if err != nil {
		return nil, nil, relay, err
	}
	return &user, session, relay, nil
}
