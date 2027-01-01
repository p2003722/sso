package service

import (
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// AgentService 承载「AI Agent 接入 SSO」的两套标准流程：
//  1. Device Authorization Grant（RFC 8628）——无浏览器设备换取用户令牌；
//  2. Agent 委托授权（Phase C）——Agent 代人执行敏感操作前的实时人工确认。
//
// 设计约束（见 agent.md §5）：
//   - 一切设备码 / 确认码 / 委托令牌仅存 SHA-256 哈希，明文只在签发响应中出现一次；
//   - 领取令牌前必须校验状态机（pending→approved→consumed），已消费的凭证一律拒绝，防重放；
//   - 审计口径与既有 OAuth 流程一致，敏感字段交由 AuditService 统一脱敏。
type AgentService struct {
	db  *gorm.DB
	cfg *config.Config
}

func NewAgentService(db *gorm.DB, cfg *config.Config) *AgentService {
	return &AgentService{db: db, cfg: cfg}
}

// 常见错误，供 handler 映射为标准 OAuth error code。
// 注意：ErrExpiredToken 已在 token.go 定义，此处复用不再重复声明。
var (
	ErrDeviceCodeNotFound   = errors.New("device_code 不存在或已过期")
	ErrAuthorizationPending = errors.New("authorization_pending")
	ErrSlowDown             = errors.New("slow_down")
	ErrAccessDenied         = errors.New("access_denied")
	ErrDelegationNotFound   = errors.New("委托请求不存在或已过期")
	ErrDelegationPending    = errors.New("delegation_pending")
	ErrDelegationDenied     = errors.New("delegation_denied")
	ErrInvalidConfirmCode   = errors.New("确认码无效")
)

const (
	deviceCodeTTL      = 10 * time.Minute
	delegationTTL      = 15 * time.Minute
	defaultIntervalSec = 5
	userCodeCharset    = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" // 去除易混淆字符 0O1I
)

// ---------- Device Authorization Grant (RFC 8628) ----------

// DeviceAuthResponse 是设备授权端点的标准响应。
type DeviceAuthResponse struct {
	DeviceCode      string `json:"device_code"`
	UserCode        string `json:"user_code"`
	VerificationURI string `json:"verification_uri"`
	ExpiresIn       int    `json:"expires_in"`
	Interval        int    `json:"interval"`
}

// CreateDeviceCode 生成一次设备授权请求。
// frontendURL 用于拼 verification_uri；clientID 为发起设备所属应用。
func (s *AgentService) CreateDeviceCode(app *database.Application, scopes, frontendURL, nonce string) (*DeviceAuthResponse, error) {
	deviceCode := generateSecureToken(40)
	userCode, err := generateUserCode()
	if err != nil {
		return nil, err
	}

	dc := &database.DeviceCode{
		ID:             uuid.New().String(),
		DeviceCodeHash: hashSHA256(deviceCode),
		UserCode:       userCode,
		AppID:          app.ID,
		ClientID:       app.ClientID,
		Scopes:         scopes,
		Status:         "pending",
		Nonce:          nonce,
		IntervalSec:    defaultIntervalSec,
		ExpiresAt:      time.Now().Add(deviceCodeTTL),
		CreatedAt:      time.Now(),
	}
	if err := s.db.Create(dc).Error; err != nil {
		return nil, fmt.Errorf("persist device code: %w", err)
	}

	base := strings.TrimRight(frontendURL, "/")
	return &DeviceAuthResponse{
		DeviceCode:      deviceCode,
		UserCode:        userCode,
		VerificationURI: base + "/device",
		ExpiresIn:       int(deviceCodeTTL.Seconds()),
		Interval:        defaultIntervalSec,
	}, nil
}

// generateUserCode 生成 8 位分组人类可读码，格式 XXXX-XXXX。
func generateUserCode() (string, error) {
	raw := make([]byte, 8)
	max := big.NewInt(int64(len(userCodeCharset)))
	for i := range raw {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", fmt.Errorf("generate user code: %w", err)
		}
		raw[i] = userCodeCharset[n.Int64()]
	}
	return string(raw[:4]) + "-" + string(raw[4:]), nil
}

// LookupDeviceCodeByUserCode 供浏览器确认页根据用户输入的短码定位请求。
func (s *AgentService) LookupDeviceCodeByUserCode(userCode string) (*database.DeviceCode, error) {
	normalized := normalizeUserCode(userCode)
	var dc database.DeviceCode
	if err := s.db.Where("user_code = ?", normalized).First(&dc).Error; err != nil {
		return nil, ErrDeviceCodeNotFound
	}
	if time.Now().After(dc.ExpiresAt) {
		return nil, ErrExpiredToken
	}
	return &dc, nil
}

func normalizeUserCode(code string) string {
	up := strings.ToUpper(strings.TrimSpace(code))
	up = strings.ReplaceAll(up, " ", "")
	up = strings.ReplaceAll(up, "-", "")
	if len(up) == 8 {
		return up[:4] + "-" + up[4:]
	}
	return up
}

// ApproveDeviceCode 由已登录用户在确认页批准后调用，原子校验 pending 状态并绑定用户身份。
func (s *AgentService) ApproveDeviceCode(userCode, userID, sessionID string) error {
	dc, err := s.LookupDeviceCodeByUserCode(userCode)
	if err != nil {
		return err
	}
	if dc.Status != "pending" {
		return ErrAccessDenied
	}
	res := s.db.Model(&database.DeviceCode{}).
		Where("id = ? AND status = ?", dc.ID, "pending").
		Updates(map[string]interface{}{
			"status":     "approved",
			"user_id":    userID,
			"session_id": sessionID,
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrAccessDenied
	}
	return nil
}

// DenyDeviceCode 用户在确认页拒绝授权（原子校验 pending 状态）。
func (s *AgentService) DenyDeviceCode(userCode string) error {
	dc, err := s.LookupDeviceCodeByUserCode(userCode)
	if err != nil {
		return err
	}
	res := s.db.Model(&database.DeviceCode{}).
		Where("id = ? AND status = ?", dc.ID, "pending").
		Update("status", "denied")
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrAccessDenied
	}
	return nil
}

// DeviceTokenResult 是设备轮询成功后的令牌载荷。
type DeviceTokenResult struct {
	User       *database.User
	DeviceCode *database.DeviceCode
}

// PollDeviceToken 供设备侧轮询 token 端点。严格实现 RFC 8628 状态机并校验调用方 client_id 归属：
//   - client_id 不匹配   → ErrAccessDenied（绝不消费）
//   - pending            → ErrAuthorizationPending（HTTP 400）
//   - 轮询过快           → ErrSlowDown，并自动将 interval +5s
//   - denied             → ErrAccessDenied
//   - expired            → ErrExpiredToken
//   - approved 且未消费  → 原子置 consumed=true 并返回，防并发重放
func (s *AgentService) PollDeviceToken(deviceCode, expectedClientID string) (*DeviceTokenResult, error) {
	var dc database.DeviceCode
	if err := s.db.Where("device_code_hash = ?", hashSHA256(deviceCode)).First(&dc).Error; err != nil {
		return nil, ErrDeviceCodeNotFound
	}
	if expectedClientID == "" || dc.ClientID != expectedClientID {
		return nil, ErrAccessDenied
	}

	now := time.Now()
	if now.After(dc.ExpiresAt) || dc.Status == "expired" {
		s.db.Model(&dc).Update("status", "expired")
		return nil, ErrExpiredToken
	}

	// 终态与就绪态立即响应，不受轮询限频影响（限频只用于 pending 的「别猛敲」）。
	switch dc.Status {
	case "denied":
		return nil, ErrAccessDenied
	case "approved":
		// 原子消费：仅当 consumed 仍为 false 时更新成功，并同步 status='consumed' 以便周期清理回收
		res := s.db.Model(&database.DeviceCode{}).
			Where("id = ? AND consumed = ?", dc.ID, false).
			Updates(map[string]interface{}{
				"consumed": true,
				"status":   "consumed",
			})
		if res.Error != nil {
			return nil, res.Error
		}
		if res.RowsAffected == 0 {
			return nil, ErrAccessDenied // 已被其他轮询消费
		}
		var user database.User
		if err := s.db.First(&user, "id = ?", dc.UserID).Error; err != nil {
			return nil, fmt.Errorf("load user for device code: %w", err)
		}
		if !user.IsActive || user.DeletionScheduledAt != nil {
			return nil, ErrAccessDenied
		}
		if dc.SessionID != "" {
			var sess database.Session
			if err := s.db.Select("id").Where("id = ? AND expires_at > ?", dc.SessionID, now).First(&sess).Error; err != nil {
				return nil, ErrAccessDenied
			}
		}
		return &DeviceTokenResult{User: &user, DeviceCode: &dc}, nil
	case "consumed":
		return nil, ErrAccessDenied
	}

	// 到这里说明仍是 pending：应用轮询限频后再回 authorization_pending
	if dc.LastPolledAt != nil {
		minNext := dc.LastPolledAt.Add(time.Duration(dc.IntervalSec) * time.Second)
		if now.Before(minNext) {
			s.db.Model(&dc).Updates(map[string]interface{}{
				"last_polled_at": now,
				"interval_sec":   dc.IntervalSec + 5,
			})
			return nil, ErrSlowDown
		}
	}
	s.db.Model(&dc).Update("last_polled_at", now)
	return nil, ErrAuthorizationPending
}

// ---------- Agent 委托授权（Phase C） ----------

// CreateDelegationRequest 由 Agent（持 client 凭证）发起，请求代表某用户执行动作。
// targetUserID 用于将待审记录直接绑定至目标用户以便用户在「Agent 授权」页查看；
// 确认码仅保存 SHA-256 哈希，不落库明文。
func (s *AgentService) CreateDelegationRequest(app *database.Application, targetUserID, targetEmail, targetPhone, action, scopes string) (*database.AgentDelegation, string, error) {
	confirmCode := generateNumericCode(6)
	d := &database.AgentDelegation{
		ID:              uuid.New().String(),
		ClientID:        app.ClientID,
		AppID:           app.ID,
		UserID:          strings.TrimSpace(targetUserID),
		TargetEmail:     strings.TrimSpace(targetEmail),
		TargetPhone:     strings.TrimSpace(targetPhone),
		Action:          strings.TrimSpace(action),
		Scopes:          scopes,
		Status:          "pending",
		ConfirmCode:     "",
		ConfirmCodeHash: hashSHA256(confirmCode),
		IntervalSec:     defaultIntervalSec,
		ExpiresAt:       time.Now().Add(delegationTTL),
		CreatedAt:       time.Now(),
	}
	if err := s.db.Create(d).Error; err != nil {
		return nil, "", fmt.Errorf("persist delegation: %w", err)
	}
	return d, confirmCode, nil
}

// ConfirmDelegation 由目标用户凭收到的确认码批准委托（强制校验归属与 pending 状态）。
func (s *AgentService) ConfirmDelegation(delegationID, userID, code string) error {
	var d database.AgentDelegation
	if err := s.db.First(&d, "id = ?", delegationID).Error; err != nil {
		return ErrDelegationNotFound
	}
	if d.UserID != "" && d.UserID != userID {
		return ErrDelegationNotFound
	}
	if time.Now().After(d.ExpiresAt) || d.Status == "expired" {
		s.db.Model(&d).Update("status", "expired")
		return ErrExpiredToken
	}
	if d.Status != "pending" {
		return ErrDelegationDenied
	}
	if d.Attempts >= 5 {
		return ErrAccessDenied
	}
	if hashSHA256(strings.TrimSpace(code)) != d.ConfirmCodeHash {
		res := s.db.Model(&database.AgentDelegation{}).
			Where("id = ? AND status = ? AND attempts < 5", delegationID, "pending").
			Update("attempts", gorm.Expr("attempts + 1"))
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return ErrAccessDenied
		}
		return ErrInvalidConfirmCode
	}

	// 原子绑定确认用户并置 approved（防并发与超限绕过）
	now := time.Now()
	res := s.db.Model(&database.AgentDelegation{}).
		Where("id = ? AND status = ? AND attempts < 5", delegationID, "pending").
		Updates(map[string]interface{}{
			"status":       "approved",
			"user_id":      userID,
			"confirmed_at": now,
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrAccessDenied
	}
	return nil
}

// DenyDelegation 用户拒绝委托（强制校验归属当前用户且处于 pending 状态，防越权作废）。
func (s *AgentService) DenyDelegation(delegationID, userID string) error {
	var d database.AgentDelegation
	if err := s.db.First(&d, "id = ?", delegationID).Error; err != nil {
		return ErrDelegationNotFound
	}
	if d.UserID != "" && d.UserID != userID {
		return ErrDelegationNotFound
	}
	if time.Now().After(d.ExpiresAt) || d.Status == "expired" {
		s.db.Model(&d).Update("status", "expired")
		return ErrExpiredToken
	}
	if d.Status != "pending" {
		return ErrDelegationDenied
	}
	return s.db.Model(&database.AgentDelegation{}).
		Where("id = ? AND status = ?", delegationID, "pending").
		Update("status", "denied").Error
}

// DelegationTokenResult 是委托轮询成功后的载荷。
type DelegationTokenResult struct {
	User       *database.User
	Delegation *database.AgentDelegation
}

// PollDelegationToken 供 Agent 轮询委托结果，强制绑定 expectedClientID 防先消费后鉴权越权作废，
// approved 后原子签发一次性 delegation_token（哈希落库），防重复领取。
func (s *AgentService) PollDelegationToken(delegationID, expectedClientID string) (*DelegationTokenResult, string, error) {
	var d database.AgentDelegation
	if err := s.db.First(&d, "id = ?", delegationID).Error; err != nil {
		return nil, "", ErrDelegationNotFound
	}
	if expectedClientID == "" || d.ClientID != expectedClientID {
		return nil, "", ErrAccessDenied
	}
	now := time.Now()
	if now.After(d.ExpiresAt) || d.Status == "expired" {
		s.db.Model(&d).Update("status", "expired")
		return nil, "", ErrExpiredToken
	}

	// 终态与就绪态立即响应，不受轮询限频影响。
	switch d.Status {
	case "denied":
		return nil, "", ErrDelegationDenied
	case "consumed":
		return nil, "", ErrDelegationDenied
	case "approved":
		rawToken := generateSecureToken(48)
		tokenHash := hashSHA256(rawToken)
		// 原子写入令牌哈希并转 consumed，同时校验 client_id 归属，防止越权作废与并发重复领取
		res := s.db.Model(&database.AgentDelegation{}).
			Where("id = ? AND client_id = ? AND status = ?", d.ID, expectedClientID, "approved").
			Updates(map[string]interface{}{
				"status":                "consumed",
				"delegation_token_hash": tokenHash,
			})
		if res.Error != nil {
			return nil, "", res.Error
		}
		if res.RowsAffected == 0 {
			return nil, "", ErrDelegationDenied
		}
		var user database.User
		if err := s.db.First(&user, "id = ?", d.UserID).Error; err != nil {
			return nil, "", fmt.Errorf("load user for delegation: %w", err)
		}
		if !user.IsActive || user.DeletionScheduledAt != nil {
			return nil, "", ErrAccessDenied
		}
		return &DelegationTokenResult{User: &user, Delegation: &d}, rawToken, nil
	}

	// 仍为 pending：应用轮询限频后回 delegation_pending
	if d.LastPolledAt != nil {
		minNext := d.LastPolledAt.Add(time.Duration(d.IntervalSec) * time.Second)
		if now.Before(minNext) {
			s.db.Model(&d).Updates(map[string]interface{}{
				"last_polled_at": now,
				"interval_sec":   d.IntervalSec + 5,
			})
			return nil, "", ErrSlowDown
		}
	}
	s.db.Model(&d).Update("last_polled_at", now)
	return nil, "", ErrDelegationPending
}

// CleanupExpiredAgentRecords 清理过期的设备码与委托记录，由 CleanupService 周期调用。
func (s *AgentService) CleanupExpiredAgentRecords() {
	cutoff := time.Now()
	if err := s.db.Model(&database.DeviceCode{}).
		Where("expires_at < ? AND status IN ?", cutoff, []string{"pending", "approved"}).
		Update("status", "expired").Error; err != nil {
		fmt.Printf("[AGENT] 清理过期设备码状态失败: %v\n", err)
	}
	if err := s.db.Model(&database.AgentDelegation{}).
		Where("expires_at < ? AND status IN ?", cutoff, []string{"pending", "approved"}).
		Update("status", "expired").Error; err != nil {
		fmt.Printf("[AGENT] 清理过期委托状态失败: %v\n", err)
	}
	// 物理删除已终结（含历史已消费 consumed=true）且超过一天的记录，避免无限增长
	if err := s.db.Where("created_at < ?", cutoff.Add(-24*time.Hour)).
		Where("status IN ? OR consumed = ?", []string{"expired", "consumed", "denied"}, true).
		Delete(&database.DeviceCode{}).Error; err != nil {
		fmt.Printf("[AGENT] 物理删除终结设备码失败: %v\n", err)
	}
	if err := s.db.Where("created_at < ?", cutoff.Add(-24*time.Hour)).
		Where("status IN ?", []string{"expired", "consumed", "denied"}).
		Delete(&database.AgentDelegation{}).Error; err != nil {
		fmt.Printf("[AGENT] 物理删除终结委托失败: %v\n", err)
	}
}

// ListUserDelegations 返回某用户的委托授权记录（用户中心「Agent 授权」页）。
func (s *AgentService) ListUserDelegations(userID string) ([]database.AgentDelegation, error) {
	var list []database.AgentDelegation
	err := s.db.Where("user_id = ?", userID).
		Order("created_at desc").Limit(50).Find(&list).Error
	return list, err
}
