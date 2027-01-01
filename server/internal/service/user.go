package service

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"sso-server/internal/database"

	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

// UserService handles user profile operations.
type UserService struct {
	db               *gorm.DB
	ipService        *IPService
	auditService     *AuditService
	onSessionsRevoked func([]string)
}

// SetOnSessionsRevoked 注入会话批量吊销回调（禁用账号时同步触发 Back-channel SLO）。
func (s *UserService) SetOnSessionsRevoked(fn func([]string)) {
	s.onSessionsRevoked = fn
}

// NewUserService creates a new UserService.
func NewUserService(db *gorm.DB, ipService *IPService) *UserService {
	return &UserService{
		db:           db,
		ipService:    ipService,
		auditService: NewAuditService(db, ipService),
	}
}

// LogAudit delegates to the shared AuditService.
func (s *UserService) LogAudit(userID, action, ip, userAgent string, metadata map[string]interface{}) {
	s.auditService.LogAudit(userID, action, ip, userAgent, metadata)
}

// GetProfile returns a user by ID.
func (s *UserService) GetProfile(userID string) (*database.User, error) {
	var user database.User
	err := s.db.First(&user, "id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrUserNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("find user: %w", err)
	}
	user.HasTOTPSecret = user.TwoFactorSecret != ""
	return &user, nil
}

// UpdateProfile updates a user's display name, avatar, and optionally username with constraints.
func (s *UserService) UpdateProfile(userID, displayName, avatarURL, username string) (*database.User, error) {
	var user database.User
	err := s.db.First(&user, "id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrUserNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("find user: %w", err)
	}

	updates := map[string]interface{}{}
	if displayName != "" {
		updates["display_name"] = NormalizeLegacyEmoji(displayName)
	}
	if avatarURL != "" {
		updates["avatar_url"] = avatarURL
	}

	// Check if username is being changed
	if username != "" && username != user.Username {
		if err := ValidateUsername(username); err != nil {
			return nil, err
		}

		// 1. Uniqueness check (case-insensitive)
		var existing database.User
		err := s.db.Where("LOWER(username) = LOWER(?) AND id != ?", username, userID).First(&existing).Error
		if err == nil {
			return nil, errors.New("用户名已被使用")
		}
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, fmt.Errorf("check username uniqueness: %w", err)
		}

		// 2. 30-day frequency check
		if user.UsernameUpdatedAt != nil {
			nextAllowedTime := user.UsernameUpdatedAt.Add(30 * 24 * time.Hour)
			if time.Now().Before(nextAllowedTime) {
				remaining := time.Until(nextAllowedTime)
				days := int(remaining.Hours() / 24)
				if days < 0 {
					days = 0
				}
				return nil, fmt.Errorf("用户名每 30 天只能修改一次，还需等待 %d 天", days+1)
			}
		}

		updates["username"] = username
		now := time.Now()
		updates["username_updated_at"] = &now
	}

	if len(updates) > 0 {
		if err := s.db.Model(&user).Updates(updates).Error; err != nil {
			return nil, fmt.Errorf("update user: %w", err)
		}
		// Reload the user struct from DB
		if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
			return nil, fmt.Errorf("reload user: %w", err)
		}
	}

	return &user, nil
}

// GetIdentities returns all linked social identities for a user.
func (s *UserService) GetIdentities(userID string) ([]database.UserIdentity, error) {
	var identities []database.UserIdentity
	err := s.db.Where("user_id = ?", userID).Find(&identities).Error
	if err != nil {
		return nil, fmt.Errorf("find identities: %w", err)
	}
	return identities, nil
}

// UnlinkIdentity removes a social identity from a user.
func (s *UserService) UnlinkIdentity(userID, identityID string) error {
	// Ensure the user has at least one other login method
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return fmt.Errorf("find user: %w", err)
	}

	var identityCount int64
	s.db.Model(&database.UserIdentity{}).Where("user_id = ?", userID).Count(&identityCount)

	hasPassword := user.PasswordHash != ""
	if !hasPassword && identityCount <= 1 {
		return errors.New("无法解绑唯一的登录方式，请先设置密码")
	}

	result := s.db.Where("id = ? AND user_id = ?", identityID, userID).Delete(&database.UserIdentity{})
	if result.Error != nil {
		return fmt.Errorf("delete identity: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return errors.New("未找到绑定关系")
	}
	return nil
}

// ListUsers returns a paginated list of users with optional search.
func (s *UserService) ListUsers(search string, page, pageSize int) ([]database.User, int64, error) {
	var users []database.User
	var total int64

	query := s.db.Model(&database.User{})
	if kw := strings.TrimSpace(search); kw != "" {
		like := "%" + strings.ToLower(kw) + "%"
		query = query.Where(
			"LOWER(id) LIKE ? OR LOWER(email) LIKE ? OR LOWER(phone) LIKE ? OR LOWER(username) LIKE ? OR LOWER(display_name) LIKE ?",
			like, like, like, like, like,
		)
	}

	if err := query.Count(&total).Error; err != nil {
		return nil, 0, fmt.Errorf("count users: %w", err)
	}

	offset := (page - 1) * pageSize
	if err := query.Offset(offset).Limit(pageSize).Order("created_at DESC").Find(&users).Error; err != nil {
		return nil, 0, fmt.Errorf("list users: %w", err)
	}

	return users, total, nil
}

// SetUserStatus enables or disables a user account.
// 禁用时同步删除该用户全部活跃会话、吊销全部 refresh token 并触发 Back-channel SLO。
func (s *UserService) SetUserStatus(userID string, isActive bool) error {
	var revokedSessionIDs []string
	err := s.db.Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&database.User{}).Where("id = ?", userID).Update("is_active", isActive)
		if result.Error != nil {
			return fmt.Errorf("update user status: %w", result.Error)
		}
		if result.RowsAffected == 0 {
			return ErrUserNotFound
		}
		if !isActive {
			var sessions []database.Session
			if err := tx.Select("id").Where("user_id = ?", userID).Find(&sessions).Error; err == nil {
				for _, sess := range sessions {
					revokedSessionIDs = append(revokedSessionIDs, sess.ID)
				}
			}
			_ = tx.Where("user_id = ?", userID).Delete(&database.Session{}).Error
			_ = tx.Model(&database.RefreshToken{}).Where("user_id = ? AND is_revoked = ?", userID, false).Update("is_revoked", true).Error
		}
		return nil
	})
	if err != nil {
		return err
	}
	if !isActive && len(revokedSessionIDs) > 0 && s.onSessionsRevoked != nil {
		go s.onSessionsRevoked(revokedSessionIDs)
	}
	return nil
}

// BindEmail binds a verified email to a user.
func (s *UserService) BindEmail(userID, email string) (*database.User, error) {
	var existing database.User
	err := s.db.Where("email = ? AND id != ?", email, userID).First(&existing).Error
	if err == nil {
		return nil, errors.New("该邮箱已被其他账号绑定")
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}

	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return nil, err
	}

	now := time.Now()
	user.Email = email
	user.EmailVerified = true
	user.EmailBoundAt = &now

	if err := s.db.Save(&user).Error; err != nil {
		return nil, err
	}
	return &user, nil
}

// UnbindEmail unbinds email from a user.
func (s *UserService) UnbindEmail(userID string) (*database.User, error) {
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return nil, err
	}

	user.Email = ""
	user.EmailVerified = false
	user.EmailBoundAt = nil

	if err := s.db.Save(&user).Error; err != nil {
		return nil, err
	}
	return &user, nil
}

// BindPhone binds a verified phone to a user.
func (s *UserService) BindPhone(userID, phone string) (*database.User, error) {
	var existing database.User
	err := s.db.Where("phone = ? AND id != ?", phone, userID).First(&existing).Error
	if err == nil {
		return nil, errors.New("该手机号已被其他账号绑定")
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}

	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return nil, err
	}

	now := time.Now()
	user.Phone = phone
	user.PhoneVerified = true
	user.PhoneBoundAt = &now

	if err := s.db.Save(&user).Error; err != nil {
		return nil, err
	}
	return &user, nil
}

// UnbindPhone unbinds phone from a user.
func (s *UserService) UnbindPhone(userID string) (*database.User, error) {
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return nil, err
	}

	user.Phone = ""
	user.PhoneVerified = false
	user.PhoneBoundAt = nil

	if err := s.db.Save(&user).Error; err != nil {
		return nil, err
	}
	return &user, nil
}

// UnbindTOTP unbinds TOTP authenticator from a user.
func (s *UserService) UnbindTOTP(userID string) (*database.User, error) {
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return nil, err
	}

	user.TwoFactorSecret = ""
	user.TwoFactorBackupCodes = ""

	if err := s.db.Save(&user).Error; err != nil {
		return nil, err
	}
	return &user, nil
}

// UpdatePassword updates a user's password. If they already have a password set, oldPassword must be verified.
func (s *UserService) UpdatePassword(userID, oldPassword, newPassword string) error {
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return err
	}

	if user.PasswordHash != "" {
		if oldPassword == "" {
			return errors.New("旧密码不能为空")
		}
		if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(oldPassword)); err != nil {
			return errors.New("旧密码错误")
		}
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost)
	if err != nil {
		return fmt.Errorf("hash password: %w", err)
	}

	user.PasswordHash = string(hash)
	if err := s.db.Save(&user).Error; err != nil {
		return err
	}

	return nil
}

// SetDeletionScheduledAt sets the cancellation schedule for a user.
func (s *UserService) SetDeletionScheduledAt(userID string, scheduledTime *time.Time) error {
	result := s.db.Model(&database.User{}).Where("id = ?", userID).Update("deletion_scheduled_at", scheduledTime)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrUserNotFound
	}
	return nil
}

// GetAuditLogs returns the audit logs for a specific user.
func (s *UserService) GetAuditLogs(userID string, page, pageSize int) ([]database.AuditLog, int64, error) {
	var logs []database.AuditLog
	var total int64

	query := s.db.Model(&database.AuditLog{}).Where("user_id = ?", userID)
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	offset := (page - 1) * pageSize
	err := query.Order("created_at DESC").Offset(offset).Limit(pageSize).Find(&logs).Error
	return logs, total, err
}

// AuthorizedAppInfo represents details of an authorized client application.
type AuthorizedAppInfo struct {
	ConsentID     string    `json:"consent_id"`
	AppID         string    `json:"app_id"`
	AppName       string    `json:"app_name"`
	LogoURL       string    `json:"logo_url"`
	ClientID      string    `json:"client_id"`
	HomepageURL   string    `json:"homepage_url"`
	GrantedScopes string    `json:"granted_scopes"`
	AuthorizedAt  time.Time `json:"authorized_at"`
}

// GetAuthorizedApps returns a list of apps authorized by the user.
func (s *UserService) GetAuthorizedApps(userID string) ([]AuthorizedAppInfo, error) {
	var results []AuthorizedAppInfo
	err := s.db.Table("consents").
		Select("consents.id as consent_id, consents.app_id, applications.name as app_name, applications.logo_url, applications.client_id, applications.homepage_url, consents.granted_scopes, consents.created_at as authorized_at").
		Joins("JOIN applications ON consents.app_id = applications.id").
		Where("consents.user_id = ?", userID).
		Order("consents.created_at DESC").
		Scan(&results).Error
	if err != nil {
		return nil, fmt.Errorf("get authorized apps: %w", err)
	}
	return results, nil
}

// RevokeConsent revokes consent for an application and returns app details.
func (s *UserService) RevokeConsent(userID, consentID string) (string, string, error) {
	var consent database.Consent
	if err := s.db.Where("id = ? AND user_id = ?", consentID, userID).First(&consent).Error; err != nil {
		return "", "", fmt.Errorf("find consent: %w", err)
	}

	var app database.Application
	appName := "未知应用"
	clientID := ""
	if err := s.db.First(&app, "id = ?", consent.AppID).Error; err == nil {
		appName = app.Name
		clientID = app.ClientID
	}

	if err := s.db.Delete(&consent).Error; err != nil {
		return "", "", fmt.Errorf("delete consent: %w", err)
	}

	return appName, clientID, nil
}

// GetUserByEmail retrieves a user by email.
func (s *UserService) GetUserByEmail(email string) (*database.User, error) {
	var user database.User
	err := s.db.Where("email = ?", email).First(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrUserNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("find user: %w", err)
	}
	return &user, nil
}

// FindUserByID retrieves a user by ID (alias for GetProfile but returns the user pointer).
func (s *UserService) FindUserByID(userID string) (*database.User, error) {
	return s.GetProfile(userID)
}

// UpdateUserBackupCodes updates the backup codes for a user.
func (s *UserService) UpdateUserBackupCodes(userID string, codes string) error {
	return s.db.Model(&database.User{}).Where("id = ?", userID).Update("two_factor_backup_codes", codes).Error
}

// GetLastActiveTimes returns a map of user IDs to their last active times based on sessions and audit logs.
func (s *UserService) GetLastActiveTimes(userIds []string) (map[string]time.Time, error) {
	if len(userIds) == 0 {
		return nil, nil
	}

	// 1. 查询各用户在 sessions 表中的最大 last_active_at
	type UserSessionActive struct {
		UserID     string `gorm:"column:user_id"`
		LastActive string `gorm:"column:last_active"`
	}
	var sessionActives []UserSessionActive
	err := s.db.Table("sessions").
		Select("user_id, MAX(last_active_at) as last_active").
		Where("user_id IN ?", userIds).
		Group("user_id").
		Scan(&sessionActives).Error
	if err != nil {
		return nil, err
	}

	// 2. 查询各用户在 audit_logs 中的最大 created_at
	type UserAuditActive struct {
		UserID     string `gorm:"column:user_id"`
		LastActive string `gorm:"column:last_active"`
	}
	var auditActives []UserAuditActive
	err = s.db.Table("audit_logs").
		Select("user_id, MAX(created_at) as last_active").
		Where("user_id IN ?", userIds).
		Group("user_id").
		Scan(&auditActives).Error
	if err != nil {
		return nil, err
	}

	result := make(map[string]time.Time)

	// 3. 填充 session 数据
	for _, sa := range sessionActives {
		if sa.LastActive != "" {
			t, err := parseSQLiteTime(sa.LastActive)
			if err == nil {
				result[sa.UserID] = t
			}
		}
	}

	// 4. 用 audit_logs 补充/对比，取最大者
	for _, aa := range auditActives {
		if aa.LastActive != "" {
			t, err := parseSQLiteTime(aa.LastActive)
			if err == nil {
				existingTime, exists := result[aa.UserID]
				if !exists || t.After(existingTime) {
					result[aa.UserID] = t
				}
			}
		}
	}

	return result, nil
}



func parseSQLiteTime(s string) (time.Time, error) {
	layouts := []string{
		"2006-01-02 15:04:05.999999999-07:00",
		"2006-01-02 15:04:05.999999999-0700",
		"2006-01-02 15:04:05.999999999",
		"2006-01-02 15:04:05-07:00",
		"2006-01-02 15:04:05-0700",
		"2006-01-02 15:04:05",
		time.RFC3339,
		time.RFC3339Nano,
		"2006-01-02T15:04:05.999999999-07:00",
		"2006-01-02T15:04:05-07:00",
	}
	var lastErr error
	for _, l := range layouts {
		if t, err := time.Parse(l, s); err == nil {
			return t, nil
		} else {
			lastErr = err
		}
	}
	return time.Time{}, lastErr
}

