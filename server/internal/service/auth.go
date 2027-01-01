package service

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"sso-server/internal/database"
	"sso-server/internal/provider"

	"github.com/google/uuid"
	"github.com/pquerna/otp/totp"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

// Common errors returned by AuthService.
var (
	ErrUserNotFound           = errors.New("用户不存在")
	ErrUserExists             = errors.New("用户已存在")
	ErrInvalidPassword        = errors.New("密码错误")
	ErrUserDisabled           = errors.New("账号已被禁用")
	ErrInvalidCode            = errors.New("验证码无效或已过期")
	ErrAccountPendingDeletion = errors.New("账号正在等待注销")
	ErrAccountLocked          = errors.New("账号已被临时锁定，请稍后再试")
	ErrInvalidUsernameFormat  = errors.New("用户名只能包含英文字母、数字和下划线，长度为 3-30 个字符")
	ErrReservedUsername       = errors.New("该用户名是系统保留字，不可使用")
	// TwoFactorTempToken 用途前缀常量，严禁不同流程的临时令牌混用绕过验证。
	TempTokenPurposeVerify  = "verify"
	TempTokenPurposeSetup   = "setup"
	TempTokenPurposeRecover = "recover"
)

var (
	usernameRegex = regexp.MustCompile(`^[a-zA-Z0-9_]{3,30}$`)

	reservedUsernames = map[string]struct{}{
		"admin":         {},
		"administrator": {},
		"root":          {},
		"system":        {},
		"api":           {},
		"auth":          {},
		"oauth":         {},
		"openid":        {},
		"sso":           {},
		"login":         {},
		"register":      {},
		"logout":        {},
		"null":          {},
		"undefined":     {},
		"test":          {},
		"guest":         {},
		"service":       {},
		"public":        {},
	}
)

// ValidateUsername checks if the username matches the required character set (a-z, A-Z, 0-9, _) and length (3-30),
// and is not a reserved keyword.
func ValidateUsername(username string) error {
	if !usernameRegex.MatchString(username) {
		return ErrInvalidUsernameFormat
	}
	lower := strings.ToLower(username)
	if _, reserved := reservedUsernames[lower]; reserved {
		return ErrReservedUsername
	}
	return nil
}

type AccountPendingDeletionError struct {
	UserID    string
	Username  string
	TempToken string
}

func (e *AccountPendingDeletionError) Error() string {
	return "账号正在等待注销"
}

// getMaxFailedAttempts reads the max failed login attempts from SystemSetting, with fallback to 5.
func (s *AuthService) getMaxFailedAttempts() int {
	var setting database.SystemSetting
	if err := s.db.Where("key = ?", "max_failed_attempts").First(&setting).Error; err == nil {
		if val, err := strconv.Atoi(setting.Value); err == nil && val > 0 {
			return val
		}
	}
	return 5 // 默认值
}

// getLockoutDuration reads the lockout duration from SystemSetting, with fallback to 15 minutes.
func (s *AuthService) getLockoutDuration() time.Duration {
	var setting database.SystemSetting
	if err := s.db.Where("key = ?", "lockout_duration_minutes").First(&setting).Error; err == nil {
		if val, err := strconv.Atoi(setting.Value); err == nil && val > 0 {
			return time.Duration(val) * time.Minute
		}
	}
	return 15 * time.Minute // 默认值
}

// AuthService handles authentication logic.
type AuthService struct {
	db                  *gorm.DB
	sessionExpiry       time.Duration
	ipService           *IPService
	auditService        *AuditService
	onSessionsRevoked   func([]string)
	adminResetCodeMu    sync.Mutex
	adminResetCodeFails map[string]int
	securityGuard       *SecurityGuard
	timingFloorOverride *time.Duration
}

// NewAuthService creates a new AuthService.
func NewAuthService(db *gorm.DB, sessionExpiry time.Duration, ipService *IPService) *AuthService {
	return &AuthService{
		db:                  db,
		sessionExpiry:       sessionExpiry,
		ipService:           ipService,
		auditService:        NewAuditService(db, ipService),
		adminResetCodeFails: make(map[string]int),
		securityGuard:       NewSecurityGuard(),
	}
}

func (s *AuthService) getDeviceSigningKey() string {
	var setting database.SystemSetting
	err := s.db.Where("key = ?", "device_signing_key").First(&setting).Error
	if err == nil && setting.Value != "" {
		return setting.Value
	}
	newKey := uuid.New().String() + uuid.New().String()
	newSetting := database.SystemSetting{
		Key:   "device_signing_key",
		Value: newKey,
	}
	s.db.Create(&newSetting)
	return newKey
}

func (s *AuthService) SignDeviceID(deviceID string) string {
	key := s.getDeviceSigningKey()
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(deviceID))
	signature := hex.EncodeToString(mac.Sum(nil))
	return deviceID + "." + signature
}

func (s *AuthService) VerifyDeviceID(signedDeviceID string) (string, bool) {
	parts := strings.Split(signedDeviceID, ".")
	if len(parts) != 2 {
		return "", false
	}
	deviceID := parts[0]
	signature := parts[1]

	key := s.getDeviceSigningKey()
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(deviceID))
	expectedSignature := hex.EncodeToString(mac.Sum(nil))

	if hmac.Equal([]byte(signature), []byte(expectedSignature)) {
		return deviceID, true
	}
	return "", false
}

func (s *AuthService) signTokenWithDeviceID(rawToken, deviceID string) string {
	key := s.getDeviceSigningKey()
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(rawToken + "." + deviceID))
	signature := hex.EncodeToString(mac.Sum(nil))
	return rawToken + "." + signature
}

func (s *AuthService) verifyTokenWithDeviceID(signedToken, deviceID string) (string, bool) {
	parts := strings.Split(signedToken, ".")
	if len(parts) != 2 {
		return "", false
	}
	rawToken := parts[0]
	signature := parts[1]

	key := s.getDeviceSigningKey()
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(rawToken + "." + deviceID))
	expectedSignature := hex.EncodeToString(mac.Sum(nil))

	if hmac.Equal([]byte(signature), []byte(expectedSignature)) {
		return rawToken, true
	}
	return "", false
}

func (s *AuthService) VerifyTokenWithDeviceID(signedToken, deviceID string) (string, bool) {
	return s.verifyTokenWithDeviceID(signedToken, deviceID)
}

// LogAudit delegates to the shared AuditService.
func (s *AuthService) LogAudit(userID, action, ip, userAgent string, metadata map[string]interface{}) {
	s.auditService.LogAudit(userID, action, ip, userAgent, metadata)
}

// Register creates a new user with password and username (email is optional).
func (s *AuthService) Register(email, password, username string) (*database.User, error) {
	return s.RegisterWithProfile(email, password, username, "", "")
}

// RegisterWithProfile 创建新用户，支持可选昵称与 Base64 头像（预校验通过后按 UUID 规范落盘本地）。
func (s *AuthService) RegisterWithProfile(email, password, username, displayName, avatarData string) (*database.User, error) {
	if err := ValidateUsername(username); err != nil {
		return nil, err
	}

	var customAvatarBytes []byte
	if strings.TrimSpace(avatarData) != "" {
		decoded, _, err := DecodeAvatarDataURL(avatarData)
		if err != nil {
			return nil, err
		}
		customAvatarBytes = decoded
	}

	// Check if username already exists (case-insensitive)
	var existingUsername database.User
	err := s.db.Where("LOWER(username) = LOWER(?)", username).First(&existingUsername).Error
	if err == nil {
		return nil, fmt.Errorf("%w: 用户名已被使用", ErrUserExists)
	}
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, fmt.Errorf("check existing username: %w", err)
	}

	// 邮箱统一规范化为小写存储与查重
	email = strings.ToLower(strings.TrimSpace(email))
	// Check if email already exists (case-insensitive, only if email is not empty)
	if email != "" {
		var existingEmail database.User
		err = s.db.Where("LOWER(email) = LOWER(?)", email).First(&existingEmail).Error
		if err == nil {
			return nil, fmt.Errorf("%w: email already in use", ErrUserExists)
		}
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, fmt.Errorf("check existing email: %w", err)
		}
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost+2)
	if err != nil {
		return nil, fmt.Errorf("hash password: %w", err)
	}

	resolvedDisplayName := strings.TrimSpace(NormalizeLegacyEmoji(displayName))
	if resolvedDisplayName == "" {
		resolvedDisplayName = username
	}

	user := &database.User{
		ID:           uuid.New().String(),
		Email:        email,
		Username:     username,
		PasswordHash: string(hash),
		DisplayName:  resolvedDisplayName,
		Role:         "user",
		IsActive:     true,
	}

	if len(customAvatarBytes) > 0 {
		avatarURL, err := SaveAvatarBytes(customAvatarBytes)
		if err != nil {
			return nil, err
		}
		user.AvatarURL = avatarURL
	} else {
		// Generate default Identicon avatar
		avatarURL, err := GenerateIdenticon(user.ID, username)
		if err == nil {
			user.AvatarURL = avatarURL
		}
	}

	if err := s.db.Create(user).Error; err != nil {
		return nil, fmt.Errorf("create user: %w", err)
	}

	return user, nil
}

// Login authenticates a user with email/username/phone and password and creates a session.
func (s *AuthService) Login(loginKey, password, ip, userAgent, deviceID string, opts ...SessionCreateOptions) (*database.User, *database.Session, error) {
	if s.securityGuard != nil && s.securityGuard.CheckIPBlocked(ip) {
		BurnDummyPasswordHash(password)
		return nil, nil, ErrIPTemporarilyBlocked
	}

	var user database.User
	err := s.db.Where("LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?) OR phone = ?", loginKey, loginKey, loginKey).First(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		BurnDummyPasswordHash(password)
		if s.securityGuard != nil {
			s.securityGuard.RecordAuthFailure(ip, loginKey)
		}
		return nil, nil, ErrUserNotFound
	}
	if err != nil {
		return nil, nil, fmt.Errorf("find user: %w", err)
	}

	if !user.IsActive {
		BurnDummyPasswordHash(password)
		return nil, nil, ErrUserDisabled
	}

	// Check account lockout
	if user.LockedUntil != nil && time.Now().Before(*user.LockedUntil) {
		BurnDummyPasswordHash(password)
		if s.securityGuard != nil {
			s.securityGuard.RecordAuthFailure(ip, user.Username)
		}
		return &user, nil, ErrAccountLocked
	}

	if !VerifyPasswordConstantTime(user.PasswordHash, password) {
		// Increment failed attempts
		user.FailedLoginAttempts++
		if user.FailedLoginAttempts >= s.getMaxFailedAttempts() {
			lockUntil := time.Now().Add(s.getLockoutDuration())
			user.LockedUntil = &lockUntil
		}
		s.db.Model(&user).Updates(map[string]interface{}{
			"failed_login_attempts": user.FailedLoginAttempts,
			"locked_until":          user.LockedUntil,
		})
		if s.securityGuard != nil {
			s.securityGuard.RecordAuthFailure(ip, user.Username)
		}
		return &user, nil, ErrInvalidPassword
	}

	// 记录本次成功前是否存在连续失败记录，供严格自适应风控升级判断。
	hadPriorFailures := user.FailedLoginAttempts > 0

	// Reset failed attempts on successful login
	if user.FailedLoginAttempts > 0 || user.LockedUntil != nil {
		s.db.Model(&user).Updates(map[string]interface{}{
			"failed_login_attempts": 0,
			"locked_until":          nil,
		})
	}

	if user.DeletionScheduledAt != nil {
		if time.Now().After(*user.DeletionScheduledAt) {
			return nil, nil, ErrUserNotFound
		}
		return &user, nil, ErrAccountPendingDeletion
	}

	// Check 2FA requirement (including strict adaptive Step-up 2FA)
	if errType, reason, required := s.evaluateLoginTwoFactor(&user, ip, userAgent, deviceID, hadPriorFailures, ""); required {
		tempToken, err := s.generateTwoFactorTempToken(&user, deviceID, errType)
		if err != nil {
			return nil, nil, fmt.Errorf("generate 2fa temp token: %w", err)
		}
		return &user, nil, &TwoFactorError{Type: errType, UserID: user.ID, TempToken: tempToken, Reason: reason}
	}

	session, err := s.createSessionWithOptions(user.ID, ip, userAgent, deviceID, resolveSessionOptions(opts...))
	if err != nil {
		return nil, nil, err
	}

	return &user, session, nil
}

// LoginWithCode authenticates a user using a verification code.
func (s *AuthService) LoginWithCode(target, code, codeType, ip, userAgent, deviceID string, opts ...SessionCreateOptions) (*database.User, *database.Session, error) {
	if s.securityGuard != nil && s.securityGuard.CheckIPBlocked(ip) {
		return nil, nil, ErrIPTemporarilyBlocked
	}
	// 严格限定登录验证码用途白名单，禁止拿绑定/注销/重置码登录或自动建号
	if codeType != "email_login" && codeType != "sms_login" {
		return nil, nil, ErrInvalidCode
	}

	// Verify the code
	var vc database.VerificationCode
	err := s.db.Where("target = ? AND type = ? AND used = ? AND expires_at > ?",
		target, codeType, false, time.Now()).
		Order("created_at DESC").
		First(&vc).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		if s.securityGuard != nil {
			s.securityGuard.RecordAuthFailure(ip, target)
		}
		return nil, nil, ErrInvalidCode
	}
	if err != nil {
		return nil, nil, fmt.Errorf("verify code: %w", err)
	}

	if vc.Attempts >= 5 {
		_ = s.db.Model(&vc).Update("used", true).Error
		if s.securityGuard != nil {
			s.securityGuard.RecordAuthFailure(ip, target)
		}
		return nil, nil, errors.New("验证码已失效，请重新获取")
	}

	if subtle.ConstantTimeCompare([]byte(vc.Code), []byte(code)) != 1 {
		_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
			UpdateColumn("attempts", gorm.Expr("attempts + 1")).Error
		if vc.Attempts+1 >= 5 {
			_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
				Update("used", true).Error
		}
		if s.securityGuard != nil {
			s.securityGuard.RecordAuthFailure(ip, target)
		}
		return nil, nil, ErrInvalidCode
	}

	useRes := s.db.Model(&database.VerificationCode{}).
		Where("id = ? AND used = ? AND attempts < 5", vc.ID, false).
		Updates(map[string]interface{}{
			"used":     true,
			"attempts": gorm.Expr("attempts + 1"),
		})
	if useRes.Error != nil {
		return nil, nil, fmt.Errorf("consume code: %w", useRes.Error)
	}
	if useRes.RowsAffected == 0 {
		return nil, nil, ErrInvalidCode
	}

	// Find or create user
	var user database.User
	var fieldName string
	if codeType == "email_login" {
		fieldName = "email"
		target = strings.ToLower(strings.TrimSpace(target))
		err = s.db.Where("LOWER(email) = ?", target).First(&user).Error
	} else {
		fieldName = "phone"
		err = s.db.Where("phone = ?", target).First(&user).Error
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		// Auto-create user
		user = database.User{
			ID:       uuid.New().String(),
			Role:     "user",
			IsActive: true,
		}
		if fieldName == "email" {
			user.Email = target
			user.Username = "user_" + uuid.New().String()[:8]
			user.DisplayName = target
			user.EmailVerified = true
			now := time.Now()
			user.EmailBoundAt = &now
		} else {
			user.Phone = target
			user.Username = "user_" + uuid.New().String()[:8]
			user.DisplayName = target
			user.PhoneVerified = true
			now := time.Now()
			user.PhoneBoundAt = &now
		}

		// Generate default Identicon avatar
		avatarURL, err := GenerateIdenticon(user.ID, user.Username)
		if err == nil {
			user.AvatarURL = avatarURL
		}

		if err := s.db.Create(&user).Error; err != nil {
			return nil, nil, fmt.Errorf("create user: %w", err)
		}
	} else if err != nil {
		return nil, nil, fmt.Errorf("find user: %w", err)
	}

	if !user.IsActive {
		return nil, nil, ErrUserDisabled
	}

	if user.DeletionScheduledAt != nil {
		if time.Now().After(*user.DeletionScheduledAt) {
			return nil, nil, ErrUserNotFound
		}
		return &user, nil, ErrAccountPendingDeletion
	}

	// 防邮箱预占劫持（pre-hijacking）：未验证邮箱且已设密码或绑有第三方身份的账号，禁止被验证码直接合并登录
	if fieldName == "email" && !user.EmailVerified {
		var socialCount int64
		s.db.Model(&database.UserIdentity{}).Where("user_id = ?", user.ID).Count(&socialCount)
		if user.PasswordHash != "" || socialCount > 0 {
			return nil, nil, errors.New("该邮箱尚未完成归属验证，请先使用原密码或第三方账号登录并完成邮箱验证")
		}
	}

	// Update verified status
	if fieldName == "email" && !user.EmailVerified {
		now := time.Now()
		s.db.Model(&user).Updates(map[string]interface{}{
			"email_verified": true,
			"email_bound_at": &now,
		})
		user.EmailVerified = true
		user.EmailBoundAt = &now
	} else if fieldName == "phone" && !user.PhoneVerified {
		now := time.Now()
		s.db.Model(&user).Updates(map[string]interface{}{
			"phone_verified": true,
			"phone_bound_at": &now,
		})
		user.PhoneVerified = true
		user.PhoneBoundAt = &now
	}

	// Check 2FA requirement（传入已验证的渠道，避免仅单一验证渠道的账号在验证码登录后重复触发同渠道挑战）
	if errType, reason, required := s.evaluateLoginTwoFactor(&user, ip, userAgent, deviceID, user.FailedLoginAttempts > 0, fieldName); required {
		tempToken, err := s.generateTwoFactorTempToken(&user, deviceID, errType)
		if err != nil {
			return nil, nil, fmt.Errorf("generate 2fa temp token: %w", err)
		}
		return &user, nil, &TwoFactorError{Type: errType, UserID: user.ID, TempToken: tempToken, Reason: reason}
	}

	session, err := s.createSessionWithOptions(user.ID, ip, userAgent, deviceID, resolveSessionOptions(opts...))
	if err != nil {
		return nil, nil, err
	}

	return &user, session, nil
}

// SocialLogin finds or creates a user from social provider info.
func (s *AuthService) SocialLogin(providerName string, userInfo *provider.UserInfo, ip, userAgent, deviceID string, opts ...SessionCreateOptions) (*database.User, *database.Session, error) {
	var identity database.UserIdentity

	// Check if identity already exists
	var query *gorm.DB
	if providerName == "wechat" || providerName == "wechat_mp" || providerName == "wechat_miniapp" {
		query = s.db.Where("provider IN ? AND provider_user_id = ?", []string{"wechat", "wechat_mp", "wechat_miniapp"}, userInfo.ProviderUserID)
	} else {
		query = s.db.Where("provider = ? AND provider_user_id = ?", providerName, userInfo.ProviderUserID)
	}
	err := query.First(&identity).Error

	if err == nil {
		// Identity exists, find the user
		var user database.User
		if err := s.db.First(&user, "id = ?", identity.UserID).Error; err != nil {
			return nil, nil, fmt.Errorf("find user by identity: %w", err)
		}
		if !user.IsActive {
			return nil, nil, ErrUserDisabled
		}

		if user.DeletionScheduledAt != nil {
			if time.Now().After(*user.DeletionScheduledAt) {
				return nil, nil, ErrUserNotFound
			}
			// Generate a recovery temp token with explicit recover purpose
			tempToken, err := s.GenerateRecoveryTempToken(&user, deviceID)
			if err != nil {
				return nil, nil, fmt.Errorf("generate recovery temp token: %w", err)
			}
			return &user, nil, &AccountPendingDeletionError{UserID: user.ID, Username: user.Username, TempToken: tempToken}
		}

		// 解析并本地化第三方头像：若身份记录与用户均已持有有效本地自定义头像，则直接复用避免重复下载。
		localAvatar := ""
		if existingLocal, ok := ExtractLocalUploadPath(identity.ProviderAvatar); ok && !IsDefaultAvatarURL(existingLocal) && !IsDefaultAvatarURL(user.AvatarURL) && !IsExternalHTTPURL(user.AvatarURL) {
			localAvatar = existingLocal
		} else {
			localAvatar = LocalizeSocialAvatar(userInfo.AvatarURL)
			if localAvatar == "" {
				if existingLocal, ok := ExtractLocalUploadPath(identity.ProviderAvatar); ok && !IsDefaultAvatarURL(existingLocal) {
					localAvatar = existingLocal
				}
			}
		}

		normalizedName := NormalizeLegacyEmoji(userInfo.Name)

		// Update identity info（绝不存储第三方外链 URL，同时归一化旧版私有区 Emoji 昵称）
		rawJSON, _ := json.Marshal(userInfo.RawData)
		s.db.Model(&identity).Updates(map[string]interface{}{
			"provider_email":  userInfo.Email,
			"provider_name":   normalizedName,
			"provider_avatar": localAvatar,
			"provider_data":   string(rawJSON),
		})

		// 同步用户头像与默认微信昵称：
		// - 当用户当前是默认头像或历史外链头像时，自动替换为本地化后的第三方头像；
		// - 若无可用第三方头像且当前仍是外链，降级生成本地默认几何头像以消除失效裂图。
		userUpdates := make(map[string]interface{})
		if localAvatar != "" && (IsDefaultAvatarURL(user.AvatarURL) || IsExternalHTTPURL(user.AvatarURL)) {
			userUpdates["avatar_url"] = localAvatar
			user.AvatarURL = localAvatar
		} else if IsExternalHTTPURL(user.AvatarURL) {
			if fallbackURL, genErr := GenerateIdenticon(user.ID, user.Username); genErr == nil {
				userUpdates["avatar_url"] = fallbackURL
				user.AvatarURL = fallbackURL
			}
		}
		if strings.HasPrefix(providerName, "wechat") && normalizedName != "" && (user.DisplayName == "" || user.DisplayName == "微信用户" || user.DisplayName == user.Username || strings.HasPrefix(user.DisplayName, "wechat_")) {
			userUpdates["display_name"] = normalizedName
			user.DisplayName = normalizedName
		}
		if len(userUpdates) > 0 {
			s.db.Model(&user).Updates(userUpdates)
		}

		// Check 2FA requirement
		if errType, reason, required := s.evaluateLoginTwoFactor(&user, ip, userAgent, deviceID, user.FailedLoginAttempts > 0, ""); required {
			tempToken, err := s.generateTwoFactorTempToken(&user, deviceID, errType)
			if err != nil {
				return nil, nil, fmt.Errorf("generate 2fa temp token: %w", err)
			}
			return &user, nil, &TwoFactorError{Type: errType, UserID: user.ID, TempToken: tempToken, Reason: reason}
		}

		session, err := s.createSessionWithOptions(user.ID, ip, userAgent, deviceID, resolveSessionOptions(opts...))
		if err != nil {
			return nil, nil, err
		}
		return &user, session, nil
	}

	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil, fmt.Errorf("find identity: %w", err)
	}

	// 统一将第三方头像下载到本地并按 UUID 规范命名（绝不存储外链 URL），同时归一化旧版私有区 Emoji 昵称
	localAvatar := LocalizeSocialAvatar(userInfo.AvatarURL)
	normalizedName := NormalizeLegacyEmoji(userInfo.Name)

	// Identity doesn't exist - try to link by email
	var user database.User
	if userInfo.Email != "" {
		err = s.db.Where("email = ?", userInfo.Email).First(&user).Error
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil, fmt.Errorf("find user by email: %w", err)
		}
	}

	if errors.Is(err, gorm.ErrRecordNotFound) || userInfo.Email == "" {
		// Generate a unique username using base36 of timestamp + 4 hex chars of UUID
		var username string
		for {
			timestamp := strconv.FormatInt(time.Now().Unix(), 36)
			randomPart := uuid.New().String()[:4]
			username = fmt.Sprintf("%s_%s%s", providerName, timestamp, randomPart)
			var count int64
			s.db.Model(&database.User{}).Where("LOWER(username) = LOWER(?)", username).Count(&count)
			if count == 0 {
				break
			}
		}

		// Determine display name
		displayName := normalizedName
		if displayName == "" {
			if strings.HasPrefix(providerName, "wechat") {
				displayName = "微信用户"
			} else {
				displayName = username
			}
		}

		// Create new user
		user = database.User{
			ID:          uuid.New().String(),
			Email:       userInfo.Email,
			Username:    username,
			DisplayName: displayName,
			AvatarURL:   localAvatar,
			Role:        "user",
			IsActive:    true,
		}
		if userInfo.Email != "" {
			user.EmailVerified = true
			now := time.Now()
			user.EmailBoundAt = &now
		}

		if user.AvatarURL == "" {
			avatarURL, err := GenerateIdenticon(user.ID, username)
			if err == nil {
				user.AvatarURL = avatarURL
			}
		}

		if err := s.db.Create(&user).Error; err != nil {
			return nil, nil, fmt.Errorf("create user: %w", err)
		}
	} else if localAvatar != "" && IsDefaultAvatarURL(user.AvatarURL) {
		// 邮箱自动关联到已有账号且当前为默认头像时，同步使用本地化后的第三方头像
		if err := s.db.Model(&user).Update("avatar_url", localAvatar).Error; err == nil {
			user.AvatarURL = localAvatar
		}
	}

	if !user.IsActive {
		return nil, nil, ErrUserDisabled
	}

	if user.DeletionScheduledAt != nil {
		if time.Now().After(*user.DeletionScheduledAt) {
			return nil, nil, ErrUserNotFound
		}
		return &user, nil, ErrAccountPendingDeletion
	}

	// Create the identity link（仅保存本地路径）
	rawJSON, _ := json.Marshal(userInfo.RawData)
	identity = database.UserIdentity{
		ID:             uuid.New().String(),
		UserID:         user.ID,
		Provider:       providerName,
		ProviderUserID: userInfo.ProviderUserID,
		ProviderEmail:  userInfo.Email,
		ProviderName:   normalizedName,
		ProviderAvatar: localAvatar,
		ProviderData:   string(rawJSON),
	}
	if err := s.db.Create(&identity).Error; err != nil {
		return nil, nil, fmt.Errorf("create identity: %w", err)
	}

	// Check 2FA requirement
	if errType, reason, required := s.evaluateLoginTwoFactor(&user, ip, userAgent, deviceID, user.FailedLoginAttempts > 0, ""); required {
		tempToken, err := s.generateTwoFactorTempToken(&user, deviceID, errType)
		if err != nil {
			return nil, nil, fmt.Errorf("generate 2fa temp token: %w", err)
		}
		return &user, nil, &TwoFactorError{Type: errType, UserID: user.ID, TempToken: tempToken, Reason: reason}
	}

	session, err := s.createSessionWithOptions(user.ID, ip, userAgent, deviceID, resolveSessionOptions(opts...))
	if err != nil {
		return nil, nil, err
	}

	return &user, session, nil
}

// LinkSocialIdentity links a social provider identity to an existing user.
// 当目标用户当前为默认头像且第三方返回了有效头像时，自动将其本地化并同步为用户头像。
func (s *AuthService) LinkSocialIdentity(userID string, providerName string, userInfo *provider.UserInfo, ip, userAgent, deviceID string, opts ...SessionCreateOptions) (*database.User, *database.Session, error) {
	return s.linkSocialIdentity(userID, providerName, userInfo, ip, userAgent, deviceID, true, opts...)
}

func (s *AuthService) linkSocialIdentity(userID string, providerName string, userInfo *provider.UserInfo, ip, userAgent, deviceID string, syncDefaultAvatar bool, opts ...SessionCreateOptions) (*database.User, *database.Session, error) {
	var identity database.UserIdentity

	// Check if identity already exists
	var query *gorm.DB
	if providerName == "wechat" || providerName == "wechat_mp" || providerName == "wechat_miniapp" {
		query = s.db.Where("provider IN ? AND provider_user_id = ?", []string{"wechat", "wechat_mp", "wechat_miniapp"}, userInfo.ProviderUserID)
	} else {
		query = s.db.Where("provider = ? AND provider_user_id = ?", providerName, userInfo.ProviderUserID)
	}
	err := query.First(&identity).Error

	// 本地化第三方头像（若已是本地自定义头像则幂等直接复用，绝不存外链 URL），同时归一化旧版私有区 Emoji 昵称
	localAvatar := LocalizeSocialAvatar(userInfo.AvatarURL)
	normalizedName := NormalizeLegacyEmoji(userInfo.Name)

	if err == nil {
		// Identity exists
		if identity.UserID != userID {
			return nil, nil, errors.New("该第三方账号已被绑定到其他用户")
		}
		if localAvatar == "" {
			if existingLocal, ok := ExtractLocalUploadPath(identity.ProviderAvatar); ok && !IsDefaultAvatarURL(existingLocal) {
				localAvatar = existingLocal
			}
		}

		// Update identity info
		rawJSON, _ := json.Marshal(userInfo.RawData)
		s.db.Model(&identity).Updates(map[string]interface{}{
			"provider_email":  userInfo.Email,
			"provider_name":   normalizedName,
			"provider_avatar": localAvatar,
			"provider_data":   string(rawJSON),
		})

		var user database.User
		if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
			return nil, nil, err
		}
		if syncDefaultAvatar && localAvatar != "" && IsDefaultAvatarURL(user.AvatarURL) {
			if err := s.db.Model(&user).Update("avatar_url", localAvatar).Error; err == nil {
				user.AvatarURL = localAvatar
			}
		}

		session, err := s.createSessionWithOptions(user.ID, ip, userAgent, deviceID, resolveSessionOptions(opts...))
		if err != nil {
			return nil, nil, err
		}
		return &user, session, nil
	}

	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil, fmt.Errorf("find identity: %w", err)
	}

	// 检查当前用户是否已绑定该渠道（微信生态作为整体全局互斥）
	if providerName == "wechat" || providerName == "wechat_mp" || providerName == "wechat_miniapp" {
		var existing database.UserIdentity
		if err := s.db.Where("user_id = ? AND provider IN ?", userID, []string{"wechat", "wechat_mp", "wechat_miniapp"}).First(&existing).Error; err == nil {
			displayName := existing.ProviderName
			if displayName == "" {
				displayName = "微信"
			}
			return nil, nil, fmt.Errorf("当前账号已绑定微信 [%s]，如需更换请先在个人中心解绑原微信", displayName)
		}
	} else {
		var existing database.UserIdentity
		if err := s.db.Where("user_id = ? AND provider = ?", userID, providerName).First(&existing).Error; err == nil {
			displayName := existing.ProviderName
			if displayName == "" {
				displayName = existing.ProviderEmail
			}
			if displayName == "" {
				displayName = providerName
			}
			return nil, nil, fmt.Errorf("当前账号已绑定 [%s]，如需更换请先解绑原账号", displayName)
		}
	}

	// Create the identity link（仅保存本地路径）
	rawJSON, _ := json.Marshal(userInfo.RawData)
	identity = database.UserIdentity{
		ID:             uuid.New().String(),
		UserID:         userID,
		Provider:       providerName,
		ProviderUserID: userInfo.ProviderUserID,
		ProviderEmail:  userInfo.Email,
		ProviderName:   normalizedName,
		ProviderAvatar: localAvatar,
		ProviderData:   string(rawJSON),
	}
	if err := s.db.Create(&identity).Error; err != nil {
		return nil, nil, fmt.Errorf("create identity: %w", err)
	}

	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return nil, nil, err
	}
	if syncDefaultAvatar && localAvatar != "" && IsDefaultAvatarURL(user.AvatarURL) {
		if err := s.db.Model(&user).Update("avatar_url", localAvatar).Error; err == nil {
			user.AvatarURL = localAvatar
		}
	}

	session, err := s.createSessionWithOptions(user.ID, ip, userAgent, deviceID, resolveSessionOptions(opts...))
	if err != nil {
		return nil, nil, err
	}

	return &user, session, nil
}

// Logout deletes a session by its ID and revokes associated refresh tokens.
func (s *AuthService) Logout(sessionID string) error {
	_ = s.db.Model(&database.RefreshToken{}).
		Where("session_id = ?", sessionID).
		Update("is_revoked", true).Error
	result := s.db.Delete(&database.Session{}, "id = ?", sessionID)
	if result.Error != nil {
		return fmt.Errorf("delete session: %w", result.Error)
	}
	return nil
}

// ValidateEmail 邮箱格式基础校验（与小程序端实时校验同规则）
func ValidateEmail(email string) error {
	if len(email) < 5 || len(email) > 255 || !emailFormatRe.MatchString(email) {
		return errors.New("邮箱格式不正确")
	}
	return nil
}

var emailFormatRe = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]{2,}$`)

// CheckEmailAvailable 邮箱是否可注册（大小写不敏感；空串视为可用）
func (s *AuthService) CheckEmailAvailable(email string) (bool, error) {
	if email == "" {
		return true, nil
	}
	if err := ValidateEmail(email); err != nil {
		return false, err
	}
	var count int64
	err := s.db.Model(&database.User{}).Where("LOWER(email) = LOWER(?)", email).Count(&count).Error
	if err != nil {
		return false, fmt.Errorf("check email: %w", err)
	}
	return count == 0, nil
}

// CheckUsernameAvailable checks if the given username is available (not in use) and valid.
func (s *AuthService) CheckUsernameAvailable(username string) (bool, error) {
	if err := ValidateUsername(username); err != nil {
		return false, err
	}
	var count int64
	err := s.db.Model(&database.User{}).Where("LOWER(username) = LOWER(?)", username).Count(&count).Error
	if err != nil {
		return false, fmt.Errorf("check username: %w", err)
	}
	return count == 0, nil
}

// GetUserByID retrieves a user by ID.
func (s *AuthService) GetUserByID(userID string) (*database.User, error) {
	var user database.User
	err := s.db.First(&user, "id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrUserNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("find user: %w", err)
	}
	if user.DeletionScheduledAt != nil {
		return nil, ErrUserNotFound
	}
	if !user.IsActive {
		return nil, ErrUserDisabled
	}
	user.HasTOTPSecret = user.TwoFactorSecret != ""
	return &user, nil
}

// GetSessionExpiry returns the configured session expiry duration.
func (s *AuthService) GetSessionExpiry() time.Duration {
	var setting database.SystemSetting
	err := s.db.First(&setting, "key = ?", "session_expiry").Error
	if err == nil && setting.Value != "" {
		if dur, err := time.ParseDuration(setting.Value); err == nil {
			return dur
		}
	}
	return s.sessionExpiry
}

// ValidateSession checks a session token and returns the associated user.
// It also returns a boolean indicating whether the session was extended.
func (s *AuthService) ValidateSession(sessionToken string, currentIP, deviceID string) (*database.User, *database.Session, bool, error) {
	tokenHash := hashToken(sessionToken)

	var session database.Session
	err := s.db.Where("token_hash = ? AND expires_at > ?", tokenHash, time.Now()).First(&session).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil, false, fmt.Errorf("invalid or expired session")
	}
	if err != nil {
		return nil, nil, false, fmt.Errorf("find session: %w", err)
	}

	// 严禁把独立应用会话（session_type='app'）当作门户主 Cookie 使用
	if session.SessionType == SessionTypeApp {
		return nil, nil, false, fmt.Errorf("app session cannot be used as portal session")
	}

	// Session Hijack Detection
	if session.DeviceID != "" && deviceID != "" && session.DeviceID != deviceID {
		s.db.Delete(&session)
		return nil, nil, false, errors.New("session_hijacked")
	}

	extended := false
	now := time.Now()
	expiry := s.GetSessionExpiry()

	// Record IP history change if currentIP is different from last recorded active IP
	if session.LastActiveIP != currentIP {
		ipHistory := &database.SessionIPHistory{
			ID:        uuid.New().String(),
			SessionID: session.ID,
			IPAddress: currentIP,
			Location:  s.ipService.Lookup(currentIP),
			CreatedAt: now,
		}
		if err := s.db.Create(ipHistory).Error; err != nil {
			// Log but don't fail authentication
			fmt.Printf("[AUTH] Failed to record IP history change for session %s: %v\n", session.ID, err)
		}
	}

	session.LastActiveIP = currentIP

	// If remaining session duration is less than half of the total session lifespan, renew it.
	if session.ExpiresAt.Sub(now) < expiry/2 {
		session.ExpiresAt = now.Add(expiry)
		extended = true
		err = s.db.Model(&session).Updates(map[string]interface{}{
			"last_active_at": now,
			"expires_at":     session.ExpiresAt,
			"last_active_ip": currentIP,
		}).Error
		if err != nil {
			// Log the error but don't fail authentication
			fmt.Printf("[AUTH] Failed to auto-renew session %s: %v\n", session.ID, err)
		}
	} else {
		s.db.Model(&session).Updates(map[string]interface{}{
			"last_active_at": now,
			"last_active_ip": currentIP,
		})
	}

	var user database.User
	if err := s.db.First(&user, "id = ?", session.UserID).Error; err != nil {
		return nil, nil, false, fmt.Errorf("find user: %w", err)
	}

	if !user.IsActive {
		return nil, nil, false, ErrUserDisabled
	}
	if user.DeletionScheduledAt != nil {
		return nil, nil, false, fmt.Errorf("account is pending deletion")
	}

	return &user, &session, extended, nil
}

// PeekPortalSession 只读校验门户会话令牌是否有效且归属当前设备（不修改活跃时间或 IP，不写审计，供多账号槽位展示与切换前核验）。
func (s *AuthService) PeekPortalSession(sessionToken, deviceID string) (*database.User, *database.Session, error) {
	if strings.TrimSpace(sessionToken) == "" {
		return nil, nil, fmt.Errorf("empty session token")
	}
	tokenHash := hashToken(sessionToken)

	var session database.Session
	err := s.db.Where("token_hash = ? AND expires_at > ?", tokenHash, time.Now()).First(&session).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil, fmt.Errorf("invalid or expired session")
	}
	if err != nil {
		return nil, nil, fmt.Errorf("find session: %w", err)
	}

	// 严禁将独立应用会话（session_type='app'）纳入浏览器门户多账号槽位
	if session.SessionType == SessionTypeApp {
		return nil, nil, fmt.Errorf("app session cannot be used as portal session")
	}

	if session.DeviceID != "" && deviceID != "" && session.DeviceID != deviceID {
		return nil, nil, errors.New("session_hijacked")
	}

	var user database.User
	if err := s.db.First(&user, "id = ?", session.UserID).Error; err != nil {
		return nil, nil, fmt.Errorf("find user: %w", err)
	}
	if !user.IsActive {
		return nil, nil, ErrUserDisabled
	}
	if user.DeletionScheduledAt != nil {
		return nil, nil, fmt.Errorf("account is pending deletion")
	}

	return &user, &session, nil
}

// loadActiveSession 查询未过期的会话记录。
func (s *AuthService) loadActiveSession(sessionID string) (*database.Session, error) {
	var session database.Session
	err := s.db.Where("id = ? AND expires_at > ?", sessionID, time.Now()).First(&session).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, fmt.Errorf("invalid or expired session")
	}
	if err != nil {
		return nil, fmt.Errorf("find session: %w", err)
	}
	return &session, nil
}

// loadActiveUser 查询处于正常状态（未申请注销）的会话所属用户。
func (s *AuthService) loadActiveUser(userID string) (*database.User, error) {
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return nil, fmt.Errorf("find user: %w", err)
	}
	if !user.IsActive {
		return nil, ErrUserDisabled
	}
	if user.DeletionScheduledAt != nil {
		return nil, fmt.Errorf("account is pending deletion")
	}
	return &user, nil
}

// ValidateSessionByID checks a session by its ID (UUID) instead of token hash, and returns the associated user.
// This is used for stateful verification of verified JWT access tokens.
func (s *AuthService) ValidateSessionByID(sessionID, currentIP, deviceID string) (*database.User, *database.Session, error) {
	session, err := s.loadActiveSession(sessionID)
	if err != nil {
		return nil, nil, err
	}

	// Session Hijack Detection
	if session.DeviceID != "" && deviceID != "" && session.DeviceID != deviceID {
		s.db.Delete(session)
		return nil, nil, errors.New("session_hijacked")
	}

	now := time.Now()
	// Update active time and IP
	s.db.Model(session).Updates(map[string]interface{}{
		"last_active_at": now,
		"last_active_ip": currentIP,
	})

	user, err := s.loadActiveUser(session.UserID)
	if err != nil {
		return nil, nil, err
	}

	return user, session, nil
}

// CheckSessionByID 仅校验会话是否仍然有效（未过期/未撤销）且关联用户正常，
// 不更新门户会话的活跃 IP 与 UA；对于独立应用会话低频刷新 last_active_at。
func (s *AuthService) CheckSessionByID(sessionID string) (*database.User, *database.Session, error) {
	session, err := s.loadActiveSession(sessionID)
	if err != nil {
		return nil, nil, err
	}

	user, err := s.loadActiveUser(session.UserID)
	if err != nil {
		return nil, nil, err
	}

	if session.SessionType == SessionTypeApp && time.Since(session.LastActiveAt) >= 5*time.Minute {
		now := time.Now()
		_ = s.db.Model(session).Update("last_active_at", now).Error
		session.LastActiveAt = now
	}

	return user, session, nil
}


// ForgotPassword generates a password reset token and returns it.
// The caller (handler) should send the token via email.
func (s *AuthService) ForgotPassword(email string) (string, error) {
	var user database.User
	err := s.db.Where("email = ? AND email_verified = ?", email, true).First(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		// Don't reveal whether the email exists
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("find user: %w", err)
	}

	// Generate a secure reset token
	rawToken := uuid.New().String() + "-" + uuid.New().String()
	tokenHash := hashToken(rawToken)

	resetToken := &database.PasswordResetToken{
		ID:        uuid.New().String(),
		UserID:    user.ID,
		TokenHash: tokenHash,
		ExpiresAt: time.Now().Add(30 * time.Minute),
		Used:      false,
	}

	if err := s.db.Create(resetToken).Error; err != nil {
		return "", fmt.Errorf("create reset token: %w", err)
	}

	return rawToken, nil
}

// ResetPassword validates a reset token and updates the user's password.
func (s *AuthService) ResetPassword(rawToken, newPassword, deviceID string) error {
	rawVerifyToken := strings.TrimSpace(rawToken)
	// 带点号的签名令牌走设备绑定校验；邮件跨设备重置令牌为裸 UUID 组合，直接按哈希查库校验
	if strings.Contains(rawVerifyToken, ".") {
		var validToken bool
		rawVerifyToken, validToken = s.verifyTokenWithDeviceID(rawVerifyToken, deviceID)
		if !validToken {
			return errors.New("安全验证环境已变更，请重新发起")
		}
	}
	tokenHash := hashToken(rawVerifyToken)

	var resetToken database.PasswordResetToken
	err := s.db.Where("token_hash = ? AND used = ? AND expires_at > ?", tokenHash, false, time.Now()).First(&resetToken).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return errors.New("无效或已过期的重置链接")
	}
	if err != nil {
		return fmt.Errorf("find reset token: %w", err)
	}

	// Check password history
	if err := s.CheckPasswordHistory(resetToken.UserID, newPassword); err != nil {
		return err
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost+2)
	if err != nil {
		return fmt.Errorf("hash password: %w", err)
	}

	// 查询并记录待吊销的既有会话，改密后统一吊销并触发 Back-channel SLO
	var existingSessions []database.Session
	_ = s.db.Select("id").Where("user_id = ?", resetToken.UserID).Find(&existingSessions).Error
	revokedIDs := make([]string, 0, len(existingSessions))
	for _, sess := range existingSessions {
		revokedIDs = append(revokedIDs, sess.ID)
	}

	// Update password, clear temp security tokens, revoke sessions and mark token as used in a transaction
	err = s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&database.User{}).Where("id = ?", resetToken.UserID).Updates(map[string]interface{}{
			"password_hash":                   string(hash),
			"failed_login_attempts":           0,
			"locked_until":                    nil,
			"security_verify_token":           "",
			"security_verify_token_expires_at": nil,
		}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", resetToken.UserID).Delete(&database.Session{}).Error; err != nil {
			return err
		}
		if err := tx.Model(&database.RefreshToken{}).Where("user_id = ? AND is_revoked = ?", resetToken.UserID, false).Update("is_revoked", true).Error; err != nil {
			return err
		}
		return tx.Model(&resetToken).Update("used", true).Error
	})
	if err != nil {
		return err
	}

	s.revokeEvictedSessions(revokedIDs)
	// Save to password history
	s.SavePasswordHistory(resetToken.UserID, string(hash))
	return nil
}

func (s *AuthService) InitPasswordReset(identifier, deviceID string) (string, string, []string, string, string, error) {
	if identifier == "" {
		return "", "", nil, "", "", errors.New("标识符不能为空")
	}

	var user database.User
	// Find user by username, email, or phone (case-insensitive for username and email)
	err := s.db.Where("LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?) OR phone = ?", identifier, identifier, identifier).First(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", "", nil, "", "", ErrUserNotFound
	}
	if err != nil {
		return "", "", nil, "", "", err
	}

	// Generate secure temp token
	tempToken := uuid.New().String()
	tokenHash := hashToken(tempToken)
	expiresAt := time.Now().Add(10 * time.Minute)

	err = s.db.Model(&user).Updates(map[string]interface{}{
		"password_reset_temp_token":            tokenHash,
		"password_reset_temp_token_expires_at": &expiresAt,
	}).Error
	if err != nil {
		return "", "", nil, "", "", err
	}

	// Gather methods
	var methods []string
	if user.TwoFactorSecret != "" {
		methods = append(methods, "totp")
	}
	if user.Phone != "" && user.PhoneVerified {
		methods = append(methods, "phone")
	}
	if user.Email != "" && user.EmailVerified {
		methods = append(methods, "email")
	}

	// If no methods are configured, we cannot reset via this flow
	if len(methods) == 0 {
		return "", "", nil, "", "", errors.New("该账户没有绑定已验证的邮箱、手机或验证器，无法重置密码")
	}

	signedToken := s.signTokenWithDeviceID(tempToken, deviceID)
	return user.ID, signedToken, methods, user.Phone, user.Email, nil
}

func (s *AuthService) VerifyPasswordResetTempToken(userID, tempToken, deviceID string) (*database.User, error) {
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return nil, ErrUserNotFound
	}

	rawTempToken, validToken := s.verifyTokenWithDeviceID(tempToken, deviceID)
	if !validToken {
		return nil, errors.New("安全验证环境已变更，请重新发起")
	}

	tokenHash := hashToken(rawTempToken)
	if user.PasswordResetTempToken == "" || user.PasswordResetTempToken != tokenHash {
		return nil, errors.New("无效的重置会话令牌")
	}
	if user.PasswordResetTempTokenExpiresAt == nil || time.Now().After(*user.PasswordResetTempTokenExpiresAt) {
		return nil, errors.New("重置会话令牌已过期，请重新发起")
	}

	return &user, nil
}

func (s *AuthService) VerifyPasswordResetCode(userID, tempToken, method, code, deviceID string) (string, error) {
	user, err := s.VerifyPasswordResetTempToken(userID, tempToken, deviceID)
	if err != nil {
		return "", err
	}

	onResetVerifyFail := func(baseErr error) error {
		if s.securityGuard != nil && s.securityGuard.RecordTempTokenFailure(user.PasswordResetTempToken, defaultTwoFactorMaxF) {
			s.db.Model(user).Updates(map[string]interface{}{
				"password_reset_temp_token":            "",
				"password_reset_temp_token_expires_at": nil,
			})
			return ErrTwoFactorMaxAttempts
		}
		return baseErr
	}

	var valid bool
	if method == "phone" {
		if user.Phone == "" || !user.PhoneVerified {
			return "", errors.New("用户未绑定或验证手机号")
		}
		var vc database.VerificationCode
		err := s.db.Where("target = ? AND type = ? AND used = ? AND expires_at > ?",
			user.Phone, "reset_sms", false, time.Now()).
			Order("created_at DESC").
			First(&vc).Error
		if err != nil {
			return "", onResetVerifyFail(errors.New("短信验证码无效或已过期"))
		}

		if vc.Attempts >= 5 {
			_ = s.db.Model(&vc).Update("used", true).Error
			return "", onResetVerifyFail(errors.New("验证码已失效，请重新获取"))
		}

		if subtle.ConstantTimeCompare([]byte(vc.Code), []byte(code)) != 1 {
			_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
				UpdateColumn("attempts", gorm.Expr("attempts + 1")).Error
			if vc.Attempts+1 >= 5 {
				_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
					Update("used", true).Error
			}
			return "", onResetVerifyFail(errors.New("短信验证码错误"))
		}

		useRes := s.db.Model(&database.VerificationCode{}).
			Where("id = ? AND used = ? AND attempts < 5", vc.ID, false).
			Updates(map[string]interface{}{
				"used":     true,
				"attempts": gorm.Expr("attempts + 1"),
			})
		if useRes.Error != nil || useRes.RowsAffected == 0 {
			return "", onResetVerifyFail(errors.New("短信验证码无效或已过期"))
		}
		valid = true
	} else if method == "email" {
		if user.Email == "" || !user.EmailVerified {
			return "", errors.New("用户未绑定或验证邮箱")
		}
		var vc database.VerificationCode
		err := s.db.Where("target = ? AND type = ? AND used = ? AND expires_at > ?",
			user.Email, "reset_email", false, time.Now()).
			Order("created_at DESC").
			First(&vc).Error
		if err != nil {
			return "", onResetVerifyFail(errors.New("邮箱验证码无效或已过期"))
		}

		if vc.Attempts >= 5 {
			_ = s.db.Model(&vc).Update("used", true).Error
			return "", onResetVerifyFail(errors.New("验证码已失效，请重新获取"))
		}

		if subtle.ConstantTimeCompare([]byte(vc.Code), []byte(code)) != 1 {
			_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
				UpdateColumn("attempts", gorm.Expr("attempts + 1")).Error
			if vc.Attempts+1 >= 5 {
				_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
					Update("used", true).Error
			}
			return "", onResetVerifyFail(errors.New("邮箱验证码错误"))
		}

		useRes := s.db.Model(&database.VerificationCode{}).
			Where("id = ? AND used = ? AND attempts < 5", vc.ID, false).
			Updates(map[string]interface{}{
				"used":     true,
				"attempts": gorm.Expr("attempts + 1"),
			})
		if useRes.Error != nil || useRes.RowsAffected == 0 {
			return "", onResetVerifyFail(errors.New("邮箱验证码无效或已过期"))
		}
		valid = true
	} else if method == "totp" {
		if user.TwoFactorSecret == "" {
			return "", errors.New("用户未绑定身份验证器")
		}
		var replayed bool
		if s.securityGuard != nil {
			valid, replayed = s.securityGuard.ConsumeTOTP(user.ID, user.TwoFactorSecret, code)
		} else {
			valid = totp.Validate(code, user.TwoFactorSecret)
		}
		if replayed {
			return "", onResetVerifyFail(ErrTOTPCodeReplayed)
		}
		if !valid {
			// Try backup codes
			if user.TwoFactorBackupCodes != "" {
				var backupCodes []string
				if err := json.Unmarshal([]byte(user.TwoFactorBackupCodes), &backupCodes); err == nil {
					foundIdx := -1
					for i, hashedCode := range backupCodes {
						if bcrypt.CompareHashAndPassword([]byte(hashedCode), []byte(code)) == nil {
							foundIdx = i
							break
						}
					}
					if foundIdx != -1 {
						// Remove used backup code
						backupCodes = append(backupCodes[:foundIdx], backupCodes[foundIdx+1:]...)
						newCodesJSON, _ := json.Marshal(backupCodes)
						user.TwoFactorBackupCodes = string(newCodesJSON)
						valid = true
					}
				}
			}
		}
		if !valid {
			return "", onResetVerifyFail(errors.New("两步验证码错误"))
		}
	} else {
		return "", errors.New("不支持的验证方式")
	}

	if s.securityGuard != nil {
		s.securityGuard.ClearTempTokenFailure(user.PasswordResetTempToken)
	}

	// Generate final reset token
	rawToken := uuid.New().String() + "-" + uuid.New().String()
	tokenHash := hashToken(rawToken)

	resetToken := &database.PasswordResetToken{
		ID:        uuid.New().String(),
		UserID:    user.ID,
		TokenHash: tokenHash,
		ExpiresAt: time.Now().Add(15 * time.Minute), // 15 mins to set new password
		Used:      false,
	}

	err = s.db.Transaction(func(tx *gorm.DB) error {
		// Clear temp token on user
		if err := tx.Model(user).Updates(map[string]interface{}{
			"password_reset_temp_token":            "",
			"password_reset_temp_token_expires_at": nil,
			"two_factor_backup_codes":              user.TwoFactorBackupCodes,
		}).Error; err != nil {
			return err
		}
		return tx.Create(resetToken).Error
	})
	if err != nil {
		return "", fmt.Errorf("create final reset token: %w", err)
	}

	signedToken := s.signTokenWithDeviceID(rawToken, deviceID)
	return signedToken, nil
}

// CreateSession is an exported wrapper around createSession.
func (s *AuthService) CreateSession(userID, ip, userAgent, deviceID string) (*database.Session, error) {
	return s.createSession(userID, ip, userAgent, deviceID)
}

// createSession 生成门户主会话（portal），仅占用全局 max_user_sessions 额度。
func (s *AuthService) createSession(userID, ip, userAgent, deviceID string) (*database.Session, error) {
	return s.createSessionWithOptions(userID, ip, userAgent, deviceID, SessionCreateOptions{SessionType: SessionTypePortal})
}

// hashToken creates a SHA-256 hash of the token.
func hashToken(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}

// RecoverAccount restores a user account from pending cancellation.
func (s *AuthService) RecoverAccount(userID, password, ip, userAgent, deviceID string, opts ...SessionCreateOptions) (*database.User, *database.Session, error) {
	if s.securityGuard != nil && s.securityGuard.CheckIPBlocked(ip) {
		BurnDummyPasswordHash(password)
		return nil, nil, ErrIPTemporarilyBlocked
	}

	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		BurnDummyPasswordHash(password)
		if s.securityGuard != nil {
			s.securityGuard.RecordAuthFailure(ip, userID)
		}
		return nil, nil, ErrUserNotFound
	}

	if user.DeletionScheduledAt == nil {
		return nil, nil, errors.New("账号未处于注销冷静期")
	}

	if time.Now().After(*user.DeletionScheduledAt) {
		BurnDummyPasswordHash(password)
		return nil, nil, ErrUserNotFound // Already expired
	}

	if !VerifyPasswordConstantTime(user.PasswordHash, password) {
		if s.securityGuard != nil {
			s.securityGuard.RecordAuthFailure(ip, user.Username)
		}
		return nil, nil, ErrInvalidPassword
	}

	// 先重新评估 2FA 与自适应风控：需要 2FA 时绝不提前撤销注销冷静期，防仅持密码攻击者取消注销
	if errType, reason, required := s.evaluateLoginTwoFactor(&user, ip, userAgent, deviceID, user.FailedLoginAttempts > 0, ""); required {
		tempToken, err := s.generateTwoFactorTempToken(&user, deviceID, errType)
		if err != nil {
			return nil, nil, fmt.Errorf("generate 2fa temp token: %w", err)
		}
		return &user, nil, &TwoFactorError{Type: errType, UserID: user.ID, TempToken: tempToken, Reason: reason}
	}

	// 仅在通过全部鉴权（无需 2FA）后恢复账号，避免并发整行覆写
	if err := s.db.Model(&user).Update("deletion_scheduled_at", nil).Error; err != nil {
		return nil, nil, fmt.Errorf("restore user: %w", err)
	}
	user.DeletionScheduledAt = nil

	// Create session
	session, err := s.createSessionWithOptions(user.ID, ip, userAgent, deviceID, resolveSessionOptions(opts...))
	if err != nil {
		return nil, nil, err
	}

	return &user, session, nil
}

func (s *AuthService) RecoverAccountWithToken(userID, tempToken, ip, userAgent, deviceID string, opts ...SessionCreateOptions) (*database.User, *database.Session, error) {
	user, err := s.VerifyTwoFactorTempToken(userID, tempToken, deviceID, TempTokenPurposeRecover)
	if err != nil {
		return nil, nil, errors.New("无效或已过期的恢复会话，请重新登录")
	}

	if user.DeletionScheduledAt == nil {
		return nil, nil, errors.New("账号未处于注销冷静期")
	}

	if time.Now().After(*user.DeletionScheduledAt) {
		return nil, nil, ErrUserNotFound // Already expired
	}

	// 先重新评估 2FA 与自适应风控：需要 2FA 时绝不提前撤销注销冷静期，防仅凭恢复令牌绕过 2FA 取消注销
	if errType, reason, required := s.evaluateLoginTwoFactor(user, ip, userAgent, deviceID, user.FailedLoginAttempts > 0, ""); required {
		nextTempToken, err := s.generateTwoFactorTempToken(user, deviceID, errType)
		if err != nil {
			return nil, nil, fmt.Errorf("generate 2fa temp token: %w", err)
		}
		return user, nil, &TwoFactorError{Type: errType, UserID: user.ID, TempToken: nextTempToken, Reason: reason}
	}

	// Restore account and consume recovery temp token atomically
	if err := s.db.Model(user).Updates(map[string]interface{}{
		"deletion_scheduled_at":            nil,
		"two_factor_temp_token":            "",
		"two_factor_temp_token_expires_at": nil,
	}).Error; err != nil {
		return nil, nil, fmt.Errorf("restore user: %w", err)
	}
	user.DeletionScheduledAt = nil
	user.TwoFactorTempToken = ""
	user.TwoFactorTempTokenExpiresAt = nil

	// Create session
	session, err := s.createSessionWithOptions(user.ID, ip, userAgent, deviceID, resolveSessionOptions(opts...))
	if err != nil {
		return nil, nil, err
	}

	return user, session, nil
}

// TwoFactorError represents a login failure because TOTP verification or setup is required.
type TwoFactorError struct {
	Type      string // "verify" or "setup"
	UserID    string
	TempToken string
	Reason    string // 触发原因（如 user_2fa_strict、new_untrusted_device、elevated_ip_risk）
}

func (e *TwoFactorError) Error() string {
	if e.Type == "setup" {
		return "2fa_setup_required"
	}
	return "2fa_required"
}

func (s *AuthService) generateTwoFactorTempToken(user *database.User, deviceID string, purpose ...string) (string, error) {
	p := TempTokenPurposeVerify
	if len(purpose) > 0 && purpose[0] != "" {
		p = purpose[0]
	}
	ttl := 5 * time.Minute
	if p == TempTokenPurposeRecover {
		ttl = 10 * time.Minute
	}
	tempToken := uuid.New().String()
	stored := p + ":" + hashToken(tempToken)
	expiresAt := time.Now().Add(ttl)

	err := s.db.Model(user).Updates(map[string]interface{}{
		"two_factor_temp_token":            stored,
		"two_factor_temp_token_expires_at": &expiresAt,
	}).Error
	if err != nil {
		return "", err
	}
	return s.signTokenWithDeviceID(tempToken, deviceID), nil
}

// GenerateRecoveryTempToken 生成绑定设备指纹与 recover 用途的注销冷静期恢复临时凭证。
func (s *AuthService) GenerateRecoveryTempToken(user *database.User, deviceID string) (string, error) {
	return s.generateTwoFactorTempToken(user, deviceID, TempTokenPurposeRecover)
}

// VerifyTwoFactorTempToken 统一校验临时凭证的设备签名、过期时间、用户状态与用途前缀，杜绝跨流程混用绕过 2FA。
func (s *AuthService) VerifyTwoFactorTempToken(userID, signedTempToken, deviceID string, allowedPurposes ...string) (*database.User, error) {
	userID = strings.TrimSpace(userID)
	signedTempToken = strings.TrimSpace(signedTempToken)
	if userID == "" || signedTempToken == "" {
		return nil, errors.New("参数不足")
	}

	rawTempToken, validToken := s.verifyTokenWithDeviceID(signedTempToken, deviceID)
	if !validToken {
		return nil, errors.New("安全验证环境已变更，请重新登录")
	}

	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return nil, errors.New("无效的会话令牌")
	}
	if !user.IsActive {
		return nil, ErrUserDisabled
	}
	if user.TwoFactorTempToken == "" {
		return nil, errors.New("无效的会话令牌")
	}
	if user.TwoFactorTempTokenExpiresAt == nil || time.Now().After(*user.TwoFactorTempTokenExpiresAt) {
		return nil, errors.New("会话令牌已过期，请重新登录")
	}

	parts := strings.SplitN(user.TwoFactorTempToken, ":", 2)
	if len(parts) != 2 {
		return nil, errors.New("无效的会话令牌")
	}
	storedPurpose, storedHash := parts[0], parts[1]
	purposeAllowed := false
	for _, ap := range allowedPurposes {
		if ap == storedPurpose {
			purposeAllowed = true
			break
		}
	}
	if !purposeAllowed {
		return nil, errors.New("会话令牌用途不匹配，请重新登录")
	}
	expectedHash := hashToken(rawTempToken)
	if subtle.ConstantTimeCompare([]byte(storedHash), []byte(expectedHash)) != 1 {
		return nil, errors.New("无效的会话令牌")
	}
	return &user, nil
}

// getCityRegion extracts country/province/city level information from ip2region string.
func (s *AuthService) getCityRegion(location string) string {
	if location == "" || strings.Contains(location, "保留") || strings.Contains(location, "局域网") || strings.Contains(location, "本地") || strings.Contains(location, "内网") {
		return "local"
	}
	fields := strings.Fields(location)
	if len(fields) >= 3 {
		if fields[0] == "中国" {
			// e.g. "中国 浙江 杭州 移动" -> "浙江 杭州"
			return fields[1] + " " + fields[2]
		}
		// e.g. "美国 加利福尼亚 圣克拉拉 谷歌" -> "美国 加利福尼亚 圣克拉拉"
		return fields[0] + " " + fields[1] + " " + fields[2]
	} else if len(fields) >= 2 {
		return fields[0] + " " + fields[1]
	}
	return location
}

// IsCommonLoginLocation checks if the current login location is common for the user.
func isPrivateIPStr(ipStr string) bool {
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return false
	}
	if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return true
	}
	if ip4 := ip.To4(); ip4 != nil {
		return ip4[0] == 10 ||
			(ip4[0] == 172 && ip4[1] >= 16 && ip4[1] <= 31) ||
			(ip4[0] == 192 && ip4[1] == 168)
	}
	if ip6 := ip.To16(); ip6 != nil {
		return (ip6[0]&0xfe) == 0xfc || (ip6[0] == 0xfe && (ip6[1]&0xc0) == 0x80)
	}
	return false
}

func (s *AuthService) IsCommonDeviceAndLocation(userID, ip, userAgent, deviceID string) bool {
	// If private/intranet IP, trust it by default
	if isPrivateIPStr(ip) {
		return true
	}

	// If loopback address, trust it for local development convenience
	currentLoc := s.ipService.Lookup(ip)
	currentRegion := s.getCityRegion(currentLoc)
	if currentRegion == "local" {
		return true
	}

	now := time.Now()
	thirtyDaysAgo := now.Add(-30 * 24 * time.Hour)
	sevenDaysAgo := now.Add(-7 * 24 * time.Hour)

	var logs []database.AuditLog
	err := s.db.Where("user_id = ? AND action IN ('login', 'login_code', 'login_2fa', 'login_2fa_passkey', 'social_login') AND created_at >= ?", userID, thirtyDaysAgo).
		Order("created_at DESC").
		Find(&logs).Error
	if err != nil || len(logs) == 0 {
		// New account or no logs - allow pass to prevent cold start block
		return true
	}

	// 1. Device ID count check: in last 30 days, device_id was successfully logged in >= 3 times
	deviceLoginCount := 0
	if deviceID != "" {
		for _, log := range logs {
			var meta map[string]interface{}
			if log.Metadata != "" {
				if err := json.Unmarshal([]byte(log.Metadata), &meta); err == nil {
					if metaDevice, ok := meta["device_id"].(string); ok && metaDevice == deviceID {
						deviceLoginCount++
					}
				}
			}
		}
	}
	isCommonDevice := deviceLoginCount >= 3

	// 2. Common location check (Double active-day window):
	// Active days in last 7 days >= 2 days, OR Active days in last 30 days >= 5 days
	activeDays7d := make(map[string]bool)
	activeDays30d := make(map[string]bool)

	for _, log := range logs {
		region := s.getCityRegion(log.Location)
		if region == currentRegion {
			dayStr := log.CreatedAt.Format("2006-01-02")
			activeDays30d[dayStr] = true
			if log.CreatedAt.After(sevenDaysAgo) {
				activeDays7d[dayStr] = true
			}
		}
	}

	isCommonLocation := len(activeDays7d) >= 2 || len(activeDays30d) >= 5

	return isCommonDevice && isCommonLocation
}

func (s *AuthService) IsCommonLoginLocation(userID, currentIP string) bool {
	// If private/intranet IP, trust it by default
	if isPrivateIPStr(currentIP) {
		return true
	}

	// Keep for backwards compatibility
	currentLoc := s.ipService.Lookup(currentIP)
	currentRegion := s.getCityRegion(currentLoc)
	if currentRegion == "local" {
		return true
	}

	now := time.Now()
	threeDaysAgo := now.Add(-3 * 24 * time.Hour)
	sevenDaysAgo := now.Add(-7 * 24 * time.Hour)

	var logs []database.AuditLog
	err := s.db.Where("user_id = ? AND action IN ('login', 'login_2fa', 'login_2fa_passkey', 'social_login') AND created_at >= ?", userID, sevenDaysAgo).
		Order("created_at DESC").
		Find(&logs).Error
	if err != nil || len(logs) == 0 {
		return true
	}

	count3d := 0
	count7d := 0
	for _, log := range logs {
		region := s.getCityRegion(log.Location)
		if region == currentRegion {
			count7d++
			if log.CreatedAt.After(threeDaysAgo) {
				count3d++
			}
		}
	}
	return count3d >= 2 || count7d >= 3
}

// countUserPasskeys 统计用户已绑定通行密钥数量；表未迁移时安全降级为 0。
func (s *AuthService) countUserPasskeys(userID string) int64 {
	var pkCount int64
	if err := s.db.Model(&database.UserPasskey{}).Where("user_id = ?", userID).Count(&pkCount).Error; err != nil {
		return 0
	}
	return pkCount
}

// userHasAny2FAMethod 判断用户是否拥有至少一种可用二次验证方式（含通行密钥）。
func (s *AuthService) userHasAny2FAMethod(user *database.User) bool {
	if user == nil {
		return false
	}
	return user.TwoFactorSecret != "" ||
		(user.Email != "" && user.EmailVerified) ||
		(user.Phone != "" && user.PhoneVerified) ||
		s.countUserPasskeys(user.ID) > 0
}

// userHasOther2FAMethod 判断除刚完成校验的单一渠道外，是否仍存在其他可用二次验证因子。
func (s *AuthService) userHasOther2FAMethod(user *database.User, excludeChannel string) bool {
	if user == nil {
		return false
	}
	if user.TwoFactorSecret != "" || s.countUserPasskeys(user.ID) > 0 {
		return true
	}
	if excludeChannel != "email" && user.Email != "" && user.EmailVerified {
		return true
	}
	if excludeChannel != "phone" && user.Phone != "" && user.PhoneVerified {
		return true
	}
	return false
}

// IsKnownTrustedDevice 判定当前 deviceID 是否为该账号的已知授信设备。
// 当账号历史上既无任何会话也无任何成功登录审计记录时，返回 coldStart=true 以便首次登录建立信任基线。
func (s *AuthService) IsKnownTrustedDevice(userID, deviceID string) (trusted bool, coldStart bool) {
	successActions := []string{"login", "login_code", "login_passkey", "login_2fa", "login_2fa_passkey", "social_login"}

	var sessTotal int64
	if err := s.db.Model(&database.Session{}).Where("user_id = ?", userID).Count(&sessTotal).Error; err != nil {
		sessTotal = 0
	}
	var loginLogTotal int64
	if err := s.db.Model(&database.AuditLog{}).Where("user_id = ? AND action IN ?", userID, successActions).Count(&loginLogTotal).Error; err != nil {
		loginLogTotal = 0
	}
	if sessTotal == 0 && loginLogTotal == 0 {
		return false, true
	}

	trimmedDeviceID := strings.TrimSpace(deviceID)
	if trimmedDeviceID == "" {
		return false, false
	}

	var activeMatch int64
	if err := s.db.Model(&database.Session{}).
		Where("user_id = ? AND device_id = ? AND expires_at > ?", userID, trimmedDeviceID, time.Now()).
		Count(&activeMatch).Error; err == nil && activeMatch > 0 {
		return true, false
	}

	thirtyDaysAgo := time.Now().Add(-30 * 24 * time.Hour)
	var logs []database.AuditLog
	if err := s.db.Select("metadata").
		Where("user_id = ? AND action IN ? AND created_at >= ?", userID, successActions, thirtyDaysAgo).
		Order("created_at DESC").
		Limit(100).
		Find(&logs).Error; err == nil {
		for _, entry := range logs {
			if entry.Metadata == "" {
				continue
			}
			var meta map[string]interface{}
			if json.Unmarshal([]byte(entry.Metadata), &meta) == nil {
				if metaDevice, ok := meta["device_id"].(string); ok && metaDevice == trimmedDeviceID {
					return true, false
				}
			}
		}
	}

	return false, false
}

// evaluateLoginTwoFactor 统一评估显式 2FA、全局强制策略与 Google 级严格自适应风控 Step-up。
func (s *AuthService) evaluateLoginTwoFactor(
	user *database.User,
	ip, userAgent, deviceID string,
	hadPriorFailures bool,
	verifiedChannel string,
) (string, string, bool) {
	forceAll := database.GetSetting(s.db, "force_2fa_all", "false") == "true"
	forceAdmin := database.GetSetting(s.db, "force_2fa_admin", "false") == "true"
	isForced := forceAll || (forceAdmin && user.Role == "admin")

	has2FAMethod := s.userHasAny2FAMethod(user)
	adaptiveMode := strings.ToLower(strings.TrimSpace(database.GetSetting(s.db, SettingAdaptiveRiskMode, AdaptiveRiskModeStrict)))
	if adaptiveMode == "" {
		adaptiveMode = AdaptiveRiskModeStrict
	}
	ipElevated := s.securityGuard != nil && s.securityGuard.IsIPElevatedRisk(ip)

	// 强制 2FA 或用户已开启 2FA 但未配置任何可用方式时，必须先完成首次绑定（签发 setup 专用 temp_token）。
	if (isForced || user.TwoFactorEnabled) && !has2FAMethod {
		return "setup", "forced_2fa_setup", true
	}

	// 分支 A：用户已显式开启 2FA，或命中管理员全局强制策略。
	if user.TwoFactorEnabled || isForced {
		mode := user.TwoFactorMode
		if mode == "" {
			mode = "strict"
		}
		if isForced && mode == "loose" {
			mode = "smart"
		}

		if mode == "strict" {
			return "verify", "user_2fa_strict", true
		}
		if mode == "loose" {
			return "", "", false
		}
		if !s.IsCommonDeviceAndLocation(user.ID, ip, userAgent, deviceID) {
			return "verify", "uncommon_device_or_location", true
		}
		if adaptiveMode == AdaptiveRiskModeStrict {
			trusted, coldStart := s.IsKnownTrustedDevice(user.ID, deviceID)
			if (!trusted && !coldStart) || hadPriorFailures || ipElevated {
				return "verify", "strict_risk_step_up", true
			}
		}
		return "", "", false
	}

	// 分支 B：未显式开启 2FA 且未全局强制，但绑定了可用手段时执行自适应风控 Step-up。
	if !has2FAMethod {
		return "", "", false
	}
	if verifiedChannel != "" && !s.userHasOther2FAMethod(user, verifiedChannel) {
		return "", "", false
	}
	if adaptiveMode == AdaptiveRiskModeOff {
		return "", "", false
	}
	if hadPriorFailures {
		return "verify", "prior_failed_attempts", true
	}
	if ipElevated {
		return "verify", "elevated_ip_risk", true
	}
	if !s.IsCommonLoginLocation(user.ID, ip) {
		return "verify", "uncommon_location", true
	}
	if adaptiveMode == AdaptiveRiskModeStrict {
		trusted, coldStart := s.IsKnownTrustedDevice(user.ID, deviceID)
		if !trusted && !coldStart {
			return "verify", "new_untrusted_device", true
		}
		return "", "", false
	}
	if adaptiveMode == AdaptiveRiskModeBalanced {
		if !s.IsCommonDeviceAndLocation(user.ID, ip, userAgent, deviceID) {
			return "verify", "uncommon_device_or_location", true
		}
	}

	return "", "", false
}

func (s *AuthService) checkTwoFactorRequirement(user *database.User, ip, userAgent, deviceID string) (string, bool) {
	errType, _, required := s.evaluateLoginTwoFactor(user, ip, userAgent, deviceID, user.FailedLoginAttempts > 0, "")
	return errType, required
}

func (s *AuthService) VerifyTwoFactorCode(userID, method, code, tempToken, ip, userAgent, deviceID string, opts ...SessionCreateOptions) (*database.User, *database.Session, error) {
	if s.securityGuard != nil && s.securityGuard.CheckIPBlocked(ip) {
		return nil, nil, ErrIPTemporarilyBlocked
	}

	var user database.User
	err := s.db.First(&user, "id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil, ErrUserNotFound
	}
	if err != nil {
		return nil, nil, err
	}

	// Validate temp token with deviceID & explicit verify purpose
	verifiedUser, err := s.VerifyTwoFactorTempToken(userID, tempToken, deviceID, TempTokenPurposeVerify)
	if err != nil {
		return nil, nil, err
	}
	user = *verifiedUser
	rawTempToken, _ := s.verifyTokenWithDeviceID(tempToken, deviceID)
	tokenHash := hashToken(rawTempToken)

	// 兼容自适应风控 Step-up 签发的临时令牌（此时 TwoFactorEnabled 可能仍为 false）
	if !user.TwoFactorEnabled && !s.userHasAny2FAMethod(&user) {
		if _, required := s.checkTwoFactorRequirement(&user, ip, userAgent, deviceID); !required {
			return nil, nil, errors.New("两步验证未启用")
		}
	}

	onVerifyFail := func(baseErr error) error {
		if s.securityGuard != nil {
			s.securityGuard.RecordAuthFailure(ip, user.Username)
			if s.securityGuard.RecordTempTokenFailure(tokenHash, defaultTwoFactorMaxF) {
				s.db.Model(&user).Updates(map[string]interface{}{
					"two_factor_temp_token":            "",
					"two_factor_temp_token_expires_at": nil,
				})
				return ErrTwoFactorMaxAttempts
			}
		}
		return baseErr
	}

	var valid bool
	if method == "phone" {
		if user.Phone == "" || !user.PhoneVerified {
			return nil, nil, errors.New("用户未绑定或验证手机号")
		}
		var vc database.VerificationCode
		err := s.db.Where("target = ? AND type = ? AND used = ? AND expires_at > ?",
			user.Phone, "2fa_sms", false, time.Now()).
			Order("created_at DESC").
			First(&vc).Error
		if err != nil {
			return nil, nil, onVerifyFail(errors.New("短信验证码无效或已过期"))
		}

		if vc.Attempts >= 5 {
			_ = s.db.Model(&vc).Update("used", true).Error
			return nil, nil, onVerifyFail(errors.New("验证码已失效，请重新获取"))
		}

		if subtle.ConstantTimeCompare([]byte(vc.Code), []byte(code)) != 1 {
			_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
				UpdateColumn("attempts", gorm.Expr("attempts + 1")).Error
			if vc.Attempts+1 >= 5 {
				_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
					Update("used", true).Error
			}
			return nil, nil, onVerifyFail(errors.New("短信验证码错误"))
		}

		useRes := s.db.Model(&database.VerificationCode{}).
			Where("id = ? AND used = ? AND attempts < 5", vc.ID, false).
			Updates(map[string]interface{}{
				"used":     true,
				"attempts": gorm.Expr("attempts + 1"),
			})
		if useRes.Error != nil || useRes.RowsAffected == 0 {
			return nil, nil, onVerifyFail(errors.New("短信验证码无效或已过期"))
		}
		valid = true
	} else if method == "email" {
		if user.Email == "" || !user.EmailVerified {
			return nil, nil, errors.New("用户未绑定或验证邮箱")
		}
		var vc database.VerificationCode
		err := s.db.Where("target = ? AND type = ? AND used = ? AND expires_at > ?",
			user.Email, "2fa_email", false, time.Now()).
			Order("created_at DESC").
			First(&vc).Error
		if err != nil {
			return nil, nil, onVerifyFail(errors.New("邮箱验证码无效或已过期"))
		}

		if vc.Attempts >= 5 {
			_ = s.db.Model(&vc).Update("used", true).Error
			return nil, nil, onVerifyFail(errors.New("验证码已失效，请重新获取"))
		}

		if subtle.ConstantTimeCompare([]byte(vc.Code), []byte(code)) != 1 {
			_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
				UpdateColumn("attempts", gorm.Expr("attempts + 1")).Error
			if vc.Attempts+1 >= 5 {
				_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
					Update("used", true).Error
			}
			return nil, nil, onVerifyFail(errors.New("邮箱验证码错误"))
		}

		useRes := s.db.Model(&database.VerificationCode{}).
			Where("id = ? AND used = ? AND attempts < 5", vc.ID, false).
			Updates(map[string]interface{}{
				"used":     true,
				"attempts": gorm.Expr("attempts + 1"),
			})
		if useRes.Error != nil || useRes.RowsAffected == 0 {
			return nil, nil, onVerifyFail(errors.New("邮箱验证码无效或已过期"))
		}
		valid = true
	} else {
		// Default to totp (with RFC 6238 replay protection)
		var replayed bool
		if s.securityGuard != nil {
			valid, replayed = s.securityGuard.ConsumeTOTP(user.ID, user.TwoFactorSecret, code)
		} else {
			valid = totp.Validate(code, user.TwoFactorSecret)
		}
		if replayed {
			return nil, nil, onVerifyFail(ErrTOTPCodeReplayed)
		}
		if !valid {
			// Try backup codes
			if user.TwoFactorBackupCodes != "" {
				var backupCodes []string
				if err := json.Unmarshal([]byte(user.TwoFactorBackupCodes), &backupCodes); err == nil {
					foundIdx := -1
					for i, hashedCode := range backupCodes {
						if bcrypt.CompareHashAndPassword([]byte(hashedCode), []byte(code)) == nil {
							foundIdx = i
							break
						}
					}
					if foundIdx != -1 {
						// Remove used backup code
						backupCodes = append(backupCodes[:foundIdx], backupCodes[foundIdx+1:]...)
						newCodesJSON, _ := json.Marshal(backupCodes)
						user.TwoFactorBackupCodes = string(newCodesJSON)
						valid = true
					}
				}
			}
		}
		if !valid {
			return nil, nil, onVerifyFail(errors.New("两步验证码错误"))
		}
	}

	if s.securityGuard != nil {
		s.securityGuard.ClearTempTokenFailure(tokenHash)
	}

	// Clear temp token atomically (avoid full-row Save clobbering concurrent updates)
	clearUpdates := map[string]interface{}{
		"two_factor_temp_token":            "",
		"two_factor_temp_token_expires_at": nil,
	}
	// 若账号处于注销冷静期且尚未超期，在 2FA 校验通过后同步撤销注销；若已超期则拒绝恢复
	if user.DeletionScheduledAt != nil {
		if time.Now().After(*user.DeletionScheduledAt) {
			return nil, nil, ErrUserNotFound
		}
		clearUpdates["deletion_scheduled_at"] = nil
		user.DeletionScheduledAt = nil
	}
	if user.TwoFactorBackupCodes != "" {
		clearUpdates["two_factor_backup_codes"] = user.TwoFactorBackupCodes
	}
	if err := s.db.Model(&user).Updates(clearUpdates).Error; err != nil {
		return nil, nil, err
	}

	session, err := s.createSessionWithOptions(user.ID, ip, userAgent, deviceID, resolveSessionOptions(opts...))
	if err != nil {
		return nil, nil, err
	}

	return &user, session, nil
}


func (s *AuthService) InitTwoFactorSetup(userID, tempToken, deviceID string) (string, string, []string, error) {
	var user database.User
	err := s.db.First(&user, "id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", "", nil, ErrUserNotFound
	}
	if err != nil {
		return "", "", nil, err
	}

	// Validate temp token if provided (must be explicit setup purpose; reject overriding already-bound 2FA factors)
	if tempToken != "" {
		verifiedUser, verr := s.VerifyTwoFactorTempToken(userID, tempToken, deviceID, TempTokenPurposeSetup)
		if verr != nil {
			return "", "", nil, verr
		}
		if s.userHasAny2FAMethod(verifiedUser) {
			return "", "", nil, errors.New("当前账号已绑定验证方式，请使用原验证方式完成两步验证")
		}
	}

	accountName := user.Email
	if accountName == "" {
		accountName = user.Username
	}

	key, err := totp.Generate(totp.GenerateOpts{
		Issuer:      "SSO",
		AccountName: accountName,
	})
	if err != nil {
		return "", "", nil, fmt.Errorf("generate TOTP key: %w", err)
	}

	secret := key.Secret()
	keyURI := key.URL()

	// Generate 8 backup recovery codes
	backupCodes := make([]string, 8)
	hashedBackupCodes := make([]string, 8)
	for i := 0; i < 8; i++ {
		code := strings.ReplaceAll(uuid.New().String()[:8], "-", "a")
		backupCodes[i] = code
		hash, _ := bcrypt.GenerateFromPassword([]byte(code), bcrypt.MinCost)
		hashedBackupCodes[i] = string(hash)
	}

	backupCodesJSON, _ := json.Marshal(hashedBackupCodes)

	// Save temporary secret and backup codes to temporary fields on user but do NOT enable it yet
	err = s.db.Model(&user).Updates(map[string]interface{}{
		"two_factor_temp_secret":       secret,
		"two_factor_temp_backup_codes": string(backupCodesJSON),
	}).Error
	if err != nil {
		return "", "", nil, err
	}

	return secret, keyURI, backupCodes, nil
}

func (s *AuthService) ConfirmTwoFactorSetup(userID, code, tempToken, ip, userAgent, deviceID string, opts ...SessionCreateOptions) (*database.Session, error) {
	var user database.User
	err := s.db.First(&user, "id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrUserNotFound
	}
	if err != nil {
		return nil, err
	}

	// Validate temp token if provided (must be explicit setup purpose; reject overriding already-bound 2FA factors)
	if tempToken != "" {
		verifiedUser, verr := s.VerifyTwoFactorTempToken(userID, tempToken, deviceID, TempTokenPurposeSetup)
		if verr != nil {
			return nil, verr
		}
		if s.userHasAny2FAMethod(verifiedUser) {
			return nil, errors.New("当前账号已绑定验证方式，请使用原验证方式完成两步验证")
		}
	}

	if user.TwoFactorTempSecret == "" {
		return nil, errors.New("两步验证未初始化，请先请求初始化接口")
	}

	valid := totp.Validate(code, user.TwoFactorTempSecret)
	if !valid {
		return nil, errors.New("验证码错误，请重试")
	}
	if s.securityGuard != nil {
		s.securityGuard.MarkTOTPUsed(user.ID, code)
	}

	// Move temporary secret and backup codes to permanent columns, clear temp token
	updates := map[string]interface{}{
		"two_factor_secret":                user.TwoFactorTempSecret,
		"two_factor_backup_codes":          user.TwoFactorTempBackupCodes,
		"two_factor_temp_secret":           "",
		"two_factor_temp_backup_codes":     "",
		"two_factor_temp_token":            "",
		"two_factor_temp_token_expires_at": nil,
		"two_factor_enabled":               true, // 成功绑定确认后默认开启全局 2FA 开关
	}
	if tempToken != "" && user.DeletionScheduledAt != nil {
		if time.Now().After(*user.DeletionScheduledAt) {
			return nil, ErrUserNotFound
		}
		updates["deletion_scheduled_at"] = nil
	}

	if err := s.db.Model(&user).Updates(updates).Error; err != nil {
		return nil, err
	}

	// Create session if it was pre-login forced enrollment setup
	var session *database.Session
	if tempToken != "" {
		session, err = s.createSessionWithOptions(user.ID, ip, userAgent, deviceID, resolveSessionOptions(opts...))
		if err != nil {
			return nil, err
		}
	}

	return session, nil
}

func (s *AuthService) DisableTwoFactor(userID, method, code string) error {
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return ErrUserNotFound
	}

	if !user.TwoFactorEnabled {
		return nil // Already disabled
	}

	var valid bool
	if method == "phone" {
		if user.Phone == "" || !user.PhoneVerified {
			return errors.New("用户未绑定或验证手机号")
		}
		var vc database.VerificationCode
		err := s.db.Where("target = ? AND code = ? AND type = ? AND used = ? AND expires_at > ?",
			user.Phone, code, "2fa_sms", false, time.Now()).
			Order("created_at DESC").
			First(&vc).Error
		if err != nil {
			return errors.New("短信验证码无效或已过期")
		}
		s.db.Model(&vc).Update("used", true)
		valid = true
	} else if method == "email" {
		if user.Email == "" || !user.EmailVerified {
			return errors.New("用户未绑定或验证邮箱")
		}
		var vc database.VerificationCode
		err := s.db.Where("target = ? AND code = ? AND type = ? AND used = ? AND expires_at > ?",
			user.Email, code, "2fa_email", false, time.Now()).
			Order("created_at DESC").
			First(&vc).Error
		if err != nil {
			return errors.New("邮箱验证码无效或已过期")
		}
		s.db.Model(&vc).Update("used", true)
		valid = true
	} else if method == "totp" {
		if user.TwoFactorSecret == "" {
			return errors.New("用户未绑定身份验证器")
		}
		var replayed bool
		if s.securityGuard != nil {
			valid, replayed = s.securityGuard.ConsumeTOTP(user.ID, user.TwoFactorSecret, code)
		} else {
			valid = totp.Validate(code, user.TwoFactorSecret)
		}
		if replayed {
			return ErrTOTPCodeReplayed
		}
		if !valid {
			// Try backup codes
			if user.TwoFactorBackupCodes != "" {
				var backupCodes []string
				if err := json.Unmarshal([]byte(user.TwoFactorBackupCodes), &backupCodes); err == nil {
					foundIdx := -1
					for i, hashedCode := range backupCodes {
						if bcrypt.CompareHashAndPassword([]byte(hashedCode), []byte(code)) == nil {
							foundIdx = i
							break
						}
					}
					if foundIdx != -1 {
						// Remove used backup code
						backupCodes = append(backupCodes[:foundIdx], backupCodes[foundIdx+1:]...)
						newCodesJSON, _ := json.Marshal(backupCodes)
						user.TwoFactorBackupCodes = string(newCodesJSON)
						valid = true
					}
				}
			}
		}
		if !valid {
			return errors.New("两步验证码错误")
		}
	} else {
		return errors.New("不支持的验证方式")
	}

	user.TwoFactorEnabled = false
	return s.db.Save(&user).Error
}

func (s *AuthService) AdminDisableTwoFactor(userID string) error {
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return ErrUserNotFound
	}

	return s.db.Model(&user).Update("two_factor_enabled", false).Error
}

// DirectDisableTwoFactor disables 2FA directly after checking credentials elsewhere
func (s *AuthService) DirectDisableTwoFactor(userID string) error {
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return ErrUserNotFound
	}
	user.TwoFactorEnabled = false
	return s.db.Save(&user).Error
}

// VerifySecurityAction verifies user password + one of available 2FA codes for sensitive actions (unbind/change settings), or verify via verifyToken (Passkey)
func (s *AuthService) VerifySecurityAction(userID, password, method, code, verifyToken, deviceID string) error {
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return ErrUserNotFound
	}

	// 0. 校验安全验证凭证（verifyToken 需与 deviceID 签名绑定，且在 5 分钟窗口内可安全复用）
	if verifyToken != "" {
		rawVerifyToken, validToken := s.verifyTokenWithDeviceID(verifyToken, deviceID)
		if !validToken {
			return errors.New("安全验证环境已变更，请重新验证")
		}

		tokenHash := hashToken(rawVerifyToken)
		if user.SecurityVerifyToken != "" && user.SecurityVerifyToken == tokenHash {
			if user.SecurityVerifyTokenExpiresAt != nil && time.Now().Before(*user.SecurityVerifyTokenExpiresAt) {
				// 保留短窗口内令牌，允许重试或连续管理操作（如取消 WebAuthn 后重试、增删通行密钥、重输新验证码）
				return nil
			}
		}
		return errors.New("安全验证凭证无效或已过期，请重新验证身份")
	}

	// 1. Verify Password if user has a password set
	if user.PasswordHash != "" {
		if password == "" {
			return errors.New("为保障账号安全，需要输入当前账户密码以确认身份")
		}
		if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(password)); err != nil {
			return errors.New("密码错误，验证失败")
		}
	}

	// 2. Gather available 2FA methods for this user
	var availableMethods []string
	if user.TwoFactorSecret != "" {
		availableMethods = append(availableMethods, "totp")
	}
	if user.Phone != "" && user.PhoneVerified {
		availableMethods = append(availableMethods, "phone")
	}
	if user.Email != "" && user.EmailVerified {
		availableMethods = append(availableMethods, "email")
	}

	// If the user has any configured 2FA methods, they MUST verify one of them
	if len(availableMethods) > 0 {
		if method == "" || code == "" {
			return errors.New("敏感操作需要提供两步验证凭证")
		}

		// Check if the chosen method is actually available for this user
		methodValid := false
		for _, m := range availableMethods {
			if m == method {
				methodValid = true
				break
			}
		}
		if !methodValid {
			return errors.New("不支持或未配置的验证方式")
		}

		// Verify the code based on the method
		var valid bool
		if method == "phone" {
			var vc database.VerificationCode
			err := s.db.Where("target = ? AND code = ? AND type = ? AND used = ? AND expires_at > ?",
				user.Phone, code, "2fa_sms", false, time.Now()).
				Order("created_at DESC").
				First(&vc).Error
			if err == nil {
				s.db.Model(&vc).Update("used", true)
				valid = true
			} else {
				return errors.New("短信验证码无效或已过期")
			}
		} else if method == "email" {
			var vc database.VerificationCode
			err := s.db.Where("target = ? AND code = ? AND type = ? AND used = ? AND expires_at > ?",
				user.Email, code, "2fa_email", false, time.Now()).
				Order("created_at DESC").
				First(&vc).Error
			if err == nil {
				s.db.Model(&vc).Update("used", true)
				valid = true
			} else {
				return errors.New("邮箱验证码无效或已过期")
			}
		} else if method == "totp" {
			var replayed bool
			if s.securityGuard != nil {
				valid, replayed = s.securityGuard.ConsumeTOTP(user.ID, user.TwoFactorSecret, code)
			} else {
				valid = totp.Validate(code, user.TwoFactorSecret)
			}
			if replayed {
				return ErrTOTPCodeReplayed
			}
			if !valid {
				// Try backup codes
				if user.TwoFactorBackupCodes != "" {
					var backupCodes []string
					if err := json.Unmarshal([]byte(user.TwoFactorBackupCodes), &backupCodes); err == nil {
						foundIdx := -1
						for i, hashedCode := range backupCodes {
							if bcrypt.CompareHashAndPassword([]byte(hashedCode), []byte(code)) == nil {
								foundIdx = i
								break
							}
						}
						if foundIdx != -1 {
							// Remove used backup code
							backupCodes = append(backupCodes[:foundIdx], backupCodes[foundIdx+1:]...)
							newCodesJSON, _ := json.Marshal(backupCodes)
							user.TwoFactorBackupCodes = string(newCodesJSON)
							s.db.Model(&user).Update("two_factor_backup_codes", user.TwoFactorBackupCodes)
							valid = true
						}
					}
				}
			}
			if !valid {
				return errors.New("两步验证码错误")
			}
		}
	}

	return nil
}

// GenerateSecurityVerifyToken generates a temporary verification token valid for 5 minutes
func (s *AuthService) GenerateSecurityVerifyToken(userID, deviceID string) (string, error) {
	var user database.User
	if err := s.db.First(&user, "id = ?", userID).Error; err != nil {
		return "", err
	}

	rawToken := uuid.New().String()
	tokenHash := hashToken(rawToken)
	expiresAt := time.Now().Add(5 * time.Minute)

	err := s.db.Model(&user).Updates(map[string]interface{}{
		"security_verify_token":            tokenHash,
		"security_verify_token_expires_at": &expiresAt,
	}).Error
	if err != nil {
		return "", err
	}

	return s.signTokenWithDeviceID(rawToken, deviceID), nil
}

// ClearSecurityVerifyToken clears the security verify token for a user
func (s *AuthService) ClearSecurityVerifyToken(userID string) error {
	return s.db.Model(&database.User{}).Where("id = ?", userID).Updates(map[string]interface{}{
		"security_verify_token":            "",
		"security_verify_token_expires_at": nil,
	}).Error
}

// CreateTempSocialLogin creates a temporary social login record.
// 在进入 /social-bind 预览前即将第三方头像本地化落盘，防止存储或展示即将过期的外链 URL。
func (s *AuthService) CreateTempSocialLogin(providerName string, userInfo *provider.UserInfo) (string, error) {
	rawJSON, _ := json.Marshal(userInfo.RawData)
	localAvatar := LocalizeSocialAvatar(userInfo.AvatarURL)
	id := uuid.New().String()
	tempLogin := database.TempSocialLogin{
		ID:             id,
		Provider:       providerName,
		ProviderUserID: userInfo.ProviderUserID,
		ProviderEmail:  userInfo.Email,
		ProviderName:   NormalizeLegacyEmoji(userInfo.Name),
		ProviderAvatar: localAvatar,
		ProviderData:   string(rawJSON),
		ExpiresAt:      time.Now().Add(10 * time.Minute),
	}
	if err := s.db.Create(&tempLogin).Error; err != nil {
		return "", err
	}
	return id, nil
}

// GetTempSocialLogin retrieves and validates a temporary social login.
func (s *AuthService) GetTempSocialLogin(id string) (*database.TempSocialLogin, error) {
	var tempLogin database.TempSocialLogin
	if err := s.db.First(&tempLogin, "id = ?", id).Error; err != nil {
		return nil, err
	}
	if time.Now().After(tempLogin.ExpiresAt) {
		return nil, errors.New("临时登录凭证已过期")
	}
	return &tempLogin, nil
}

// DeleteTempSocialLogin deletes a temporary social login record.
func (s *AuthService) DeleteTempSocialLogin(id string) error {
	return s.db.Delete(&database.TempSocialLogin{}, "id = ?", id).Error
}

// BindSocialToExistingUser links a temporary social login to an existing user credentials account.
func (s *AuthService) BindSocialToExistingUser(
	tempSocialToken string,
	userID string,
	identifier string,
	password string,
	method string,
	code string,
	twoFactorTempToken string,
	ip string,
	userAgent string,
	deviceID string,
	opts ...SessionCreateOptions,
) (*database.User, *database.Session, error) {
	// 1. Verify temporary social token
	tempLogin, err := s.GetTempSocialLogin(tempSocialToken)
	if err != nil {
		return nil, nil, err
	}

	var user *database.User
	var session *database.Session

	if twoFactorTempToken != "" {
		// 2FA verification path
		user, session, err = s.VerifyTwoFactorCode(userID, method, code, twoFactorTempToken, ip, userAgent, deviceID, opts...)
		if err != nil {
			return nil, nil, err
		}
	} else {
		// Credentials or verification code verification path
		if identifier == "" {
			return nil, nil, errors.New("用户名/邮箱/手机号不能为空")
		}

		if password != "" {
			user, session, err = s.Login(identifier, password, ip, userAgent, deviceID, opts...)
			if err != nil {
				return nil, nil, err // Can be TwoFactorError
			}
		} else if code != "" && method != "" {
			// Verification code authentication
			// Find existing user first to avoid auto-creating user for binding
			var u database.User
			var fieldName string
			if method == "email_login" || method == "email_verify" {
				fieldName = "email"
			} else {
				fieldName = "phone"
			}
			err = s.db.Where(fieldName+" = ?", identifier).First(&u).Error
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, nil, errors.New("未找到匹配的已有账户，请检查输入或直接创建新账户")
			} else if err != nil {
				return nil, nil, fmt.Errorf("查找账户失败: %w", err)
			}

			user, session, err = s.LoginWithCode(identifier, code, method, ip, userAgent, deviceID, opts...)
			if err != nil {
				return nil, nil, err // Can be TwoFactorError
			}
		} else {
			return nil, nil, errors.New("密码和验证码均为空")
		}
	}

	// 2. Link the social identity
	var providerData map[string]interface{}
	_ = json.Unmarshal([]byte(tempLogin.ProviderData), &providerData)
	userInfo := &provider.UserInfo{
		ProviderUserID: tempLogin.ProviderUserID,
		Email:          tempLogin.ProviderEmail,
		Name:           tempLogin.ProviderName,
		AvatarURL:      tempLogin.ProviderAvatar,
		RawData:        providerData,
	}

	// If there's already a session from Login/Verify2FA, we might replace or keep it.
	// LinkSocialIdentity will create a fresh session for the linked user.
	linkedUser, linkedSession, err := s.LinkSocialIdentity(user.ID, tempLogin.Provider, userInfo, ip, userAgent, deviceID, opts...)
	if err != nil {
		return nil, nil, err
	}

	// Delete old session from Login/2FA if it differs from the linkedSession
	if session != nil && session.ID != linkedSession.ID {
		_ = s.Logout(session.ID)
	}

	// 3. Delete temporary social login token
	_ = s.DeleteTempSocialLogin(tempSocialToken)

	return linkedUser, linkedSession, nil
}

// BindSocialToNewUser registers a new user and links a temporary social login to it.
func (s *AuthService) BindSocialToNewUser(
	tempSocialToken string,
	username string,
	displayName string,
	password string,
	email string,
	ip string,
	userAgent string,
	deviceID string,
) (*database.User, *database.Session, error) {
	return s.BindSocialToNewUserWithAvatar(tempSocialToken, username, displayName, password, email, "social", "", ip, userAgent, deviceID)
}

// BindSocialToNewUserWithAvatar 创建新账号并关联第三方身份，支持选择头像模式：
// - "custom"（或 avatarData 非空）：使用用户裁剪上传的 Base64 头像，不被第三方头像覆盖；
// - "default"：保留系统生成的默认几何头像；
// - 其他（默认 "social"）：优先同步本地化后的第三方头像（无可用头像时保留默认几何头像）。
func (s *AuthService) BindSocialToNewUserWithAvatar(
	tempSocialToken string,
	username string,
	displayName string,
	password string,
	email string,
	avatarMode string,
	avatarData string,
	ip string,
	userAgent string,
	deviceID string,
	opts ...SessionCreateOptions,
) (*database.User, *database.Session, error) {
	// 1. Verify temporary social token
	tempLogin, err := s.GetTempSocialLogin(tempSocialToken)
	if err != nil {
		return nil, nil, err
	}

	if username == "" || password == "" {
		return nil, nil, errors.New("用户名和密码不能为空")
	}

	normalizedMode := strings.ToLower(strings.TrimSpace(avatarMode))
	trimmedAvatarData := strings.TrimSpace(avatarData)
	if normalizedMode == "custom" && trimmedAvatarData == "" {
		return nil, nil, errors.New("请选择并裁剪自定义头像")
	}
	if trimmedAvatarData != "" {
		if _, _, err := DecodeAvatarDataURL(trimmedAvatarData); err != nil {
			return nil, nil, err
		}
	}

	finalEmail := email
	if finalEmail == "" {
		finalEmail = tempLogin.ProviderEmail
	}

	resolvedDisplayName := strings.TrimSpace(NormalizeLegacyEmoji(displayName))
	if resolvedDisplayName == "" {
		resolvedDisplayName = strings.TrimSpace(NormalizeLegacyEmoji(tempLogin.ProviderName))
	}

	// 2. Register user（传入自定义头像或生成默认几何头像）
	user, err := s.RegisterWithProfile(finalEmail, password, username, resolvedDisplayName, trimmedAvatarData)
	if err != nil {
		return nil, nil, err
	}

	// 3. Link the social identity
	var providerData map[string]interface{}
	_ = json.Unmarshal([]byte(tempLogin.ProviderData), &providerData)
	userInfo := &provider.UserInfo{
		ProviderUserID: tempLogin.ProviderUserID,
		Email:          tempLogin.ProviderEmail,
		Name:           tempLogin.ProviderName,
		AvatarURL:      tempLogin.ProviderAvatar,
		RawData:        providerData,
	}

	syncDefaultAvatar := trimmedAvatarData == "" && normalizedMode != "default"
	linkedUser, session, err := s.linkSocialIdentity(user.ID, tempLogin.Provider, userInfo, ip, userAgent, deviceID, syncDefaultAvatar, opts...)
	if err != nil {
		return nil, nil, err
	}

	// 4. Delete temporary social login token
	_ = s.DeleteTempSocialLogin(tempSocialToken)

	return linkedUser, session, nil
}

// CheckPasswordHistory checks if the new password was recently used.
func (s *AuthService) CheckPasswordHistory(userID string, newPassword string) error {
	var histories []database.PasswordHistory
	s.db.Where("user_id = ?", userID).Order("created_at DESC").Limit(5).Find(&histories)
	for _, h := range histories {
		if bcrypt.CompareHashAndPassword([]byte(h.PasswordHash), []byte(newPassword)) == nil {
			return fmt.Errorf("不能使用最近使用过的密码")
		}
	}
	return nil
}

// SavePasswordHistory saves a password hash to the user's history.
func (s *AuthService) SavePasswordHistory(userID string, passwordHash string) {
	history := database.PasswordHistory{
		ID:           uuid.New().String(),
		UserID:       userID,
		PasswordHash: passwordHash,
	}
	s.db.Create(&history)
	// Only keep the last 5 entries
	var count int64
	s.db.Model(&database.PasswordHistory{}).Where("user_id = ?", userID).Count(&count)
	if count > 5 {
		s.db.Where("user_id = ? AND id NOT IN (?)",
			userID,
			s.db.Model(&database.PasswordHistory{}).Select("id").Where("user_id = ?", userID).Order("created_at DESC").Limit(5),
		).Delete(&database.PasswordHistory{})
	}
}

const (
	// adminResetCodeHashPrefix 与普通找回令牌隔离哈希域，防止两套流程交叉消费。
	adminResetCodeHashPrefix = "admin_reset_code:"
	// 去除 0/O/1/I/L 易混字符的 31 字符集（16 位 ≈ 79.3 bit 随机熵）。
	adminResetCodeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
	adminResetCodeLength   = 16
	// 同一重置码连续输错账号归属信息的上限，达到后自动作废该重置码以防暴力枚举。
	adminResetCodeMaxAccountFails = 5
)

var (
	adminResetCodeSanitizer            = strings.NewReplacer("-", "", " ", "", "\t", "", "\r", "", "\n", "")
	errInvalidAdminResetCodeOrAccount = errors.New("账号信息与重置码不匹配，或重置码已过期")
)

// generateAdminResetCode 使用密码学安全随机数生成 XXXX-XXXX-XXXX-XXXX 格式重置码及其无横杠规范串。
func generateAdminResetCode() (formatted string, normalized string, err error) {
	max := big.NewInt(int64(len(adminResetCodeAlphabet)))
	raw := make([]byte, adminResetCodeLength)
	for i := 0; i < adminResetCodeLength; i++ {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", "", fmt.Errorf("生成重置码失败: %w", err)
		}
		raw[i] = adminResetCodeAlphabet[n.Int64()]
	}
	normalized = string(raw)
	formatted = fmt.Sprintf("%s-%s-%s-%s", normalized[0:4], normalized[4:8], normalized[8:12], normalized[12:16])
	return formatted, normalized, nil
}

// normalizeAdminResetCode 清理空白与连字符并转大写，校验重置码字符集与长度合法性。
func normalizeAdminResetCode(raw string) (string, bool) {
	clean := strings.ToUpper(adminResetCodeSanitizer.Replace(strings.TrimSpace(raw)))
	if len(clean) != adminResetCodeLength {
		return "", false
	}
	for i := 0; i < len(clean); i++ {
		if strings.IndexByte(adminResetCodeAlphabet, clean[i]) < 0 {
			return "", false
		}
	}
	return clean, true
}

func hashAdminResetCode(normalized string) string {
	return hashToken(adminResetCodeHashPrefix + normalized)
}

// GenerateAdminPasswordResetCode 由管理员为目标用户生成一次性找回密码重置码（默认 30 分钟有效）。
// 数据库仅保存域隔离后的 SHA-256 哈希，重新生成会自动作废该用户此前未使用的重置凭证。
func (s *AuthService) GenerateAdminPasswordResetCode(targetUserID string, ttl time.Duration) (string, time.Time, error) {
	if ttl <= 0 {
		ttl = 30 * time.Minute
	}
	if ttl < 5*time.Minute || ttl > 24*time.Hour {
		return "", time.Time{}, errors.New("重置码有效期需在 5 分钟至 24 小时之间")
	}

	var user database.User
	err := s.db.First(&user, "id = ?", targetUserID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", time.Time{}, ErrUserNotFound
	}
	if err != nil {
		return "", time.Time{}, fmt.Errorf("查询用户失败: %w", err)
	}
	if !user.IsActive {
		return "", time.Time{}, errors.New("该用户已被禁用，请先启用后再生成重置码")
	}
	if user.DeletionScheduledAt != nil {
		return "", time.Time{}, errors.New("该账号正处于注销冷静期，无法生成重置码")
	}

	formatted, normalized, err := generateAdminResetCode()
	if err != nil {
		return "", time.Time{}, err
	}

	expiresAt := time.Now().Add(ttl)
	tokenHash := hashAdminResetCode(normalized)
	resetToken := &database.PasswordResetToken{
		ID:        uuid.New().String(),
		UserID:    user.ID,
		TokenHash: tokenHash,
		ExpiresAt: expiresAt,
		Used:      false,
	}

	err = s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&database.PasswordResetToken{}).
			Where("user_id = ? AND used = ?", user.ID, false).
			Update("used", true).Error; err != nil {
			return err
		}
		return tx.Create(resetToken).Error
	})
	if err != nil {
		return "", time.Time{}, fmt.Errorf("保存重置码失败: %w", err)
	}

	return formatted, expiresAt, nil
}

// matchesAdminResetCodeOwner 精确核验用户手动输入的账号标识是否属于重置码目标账号。
// 仅匹配非空的用户名（忽略大小写）、已绑定邮箱（忽略大小写）或已绑定手机号，不匹配昵称且不做模糊匹配。
func matchesAdminResetCodeOwner(user *database.User, identifier string) bool {
	if user == nil {
		return false
	}
	ident := strings.TrimSpace(identifier)
	if ident == "" {
		return false
	}
	if u := strings.TrimSpace(user.Username); u != "" && strings.EqualFold(ident, u) {
		return true
	}
	if e := strings.TrimSpace(user.Email); e != "" && strings.EqualFold(ident, e) {
		return true
	}
	if p := strings.TrimSpace(user.Phone); p != "" && ident == p {
		return true
	}
	return false
}

// recordAdminResetCodeFail 累加指定重置码的归属核验失败次数，达到上限时清理并返回 true。
func (s *AuthService) recordAdminResetCodeFail(tokenID string) bool {
	s.adminResetCodeMu.Lock()
	defer s.adminResetCodeMu.Unlock()
	if s.adminResetCodeFails == nil {
		s.adminResetCodeFails = make(map[string]int)
	}
	s.adminResetCodeFails[tokenID]++
	if s.adminResetCodeFails[tokenID] >= adminResetCodeMaxAccountFails {
		delete(s.adminResetCodeFails, tokenID)
		return true
	}
	return false
}

// clearAdminResetCodeFail 清除指定重置码的失败计数。
func (s *AuthService) clearAdminResetCodeFail(tokenID string) {
	s.adminResetCodeMu.Lock()
	defer s.adminResetCodeMu.Unlock()
	delete(s.adminResetCodeFails, tokenID)
}

// ResetPasswordWithAdminCode 校验账号归属与管理员生成的一次性重置码并为用户重设密码。
// 归属不匹配与重置码无效返回统一错误防枚举；同一重置码连续输错归属信息达到上限后自动作废。
// 校验历史密码失败时不消耗重置码，也不计入归属失败；成功后在事务内原子置为已使用、解除登录锁定并下线所有既有会话。
func (s *AuthService) ResetPasswordWithAdminCode(identifier, rawCode, newPassword string) (string, error) {
	ident := strings.TrimSpace(identifier)
	if ident == "" {
		return "", errors.New("请输入要重置密码的用户名、邮箱或手机号")
	}

	normalized, ok := normalizeAdminResetCode(rawCode)
	if !ok {
		return "", errInvalidAdminResetCodeOrAccount
	}

	tokenHash := hashAdminResetCode(normalized)
	var resetToken database.PasswordResetToken
	err := s.db.Where("token_hash = ? AND used = ? AND expires_at > ?", tokenHash, false, time.Now()).
		First(&resetToken).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", errInvalidAdminResetCodeOrAccount
	}
	if err != nil {
		return "", fmt.Errorf("校验重置码失败: %w", err)
	}

	var user database.User
	if err := s.db.First(&user, "id = ?", resetToken.UserID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", errInvalidAdminResetCodeOrAccount
		}
		return "", fmt.Errorf("校验重置码失败: %w", err)
	}

	if !matchesAdminResetCodeOwner(&user, ident) {
		if s.recordAdminResetCodeFail(resetToken.ID) {
			_ = s.db.Model(&database.PasswordResetToken{}).
				Where("id = ? AND used = ?", resetToken.ID, false).
				Update("used", true).Error
		}
		return "", errInvalidAdminResetCodeOrAccount
	}

	if !user.IsActive {
		return "", errors.New("该账号已被禁用，无法重置密码")
	}
	if user.DeletionScheduledAt != nil {
		return "", errors.New("该账号正处于注销冷静期，无法重置密码")
	}

	// 先校验密码历史，命中最近密码时不消耗一次性重置码
	if err := s.CheckPasswordHistory(resetToken.UserID, newPassword); err != nil {
		return "", err
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost+2)
	if err != nil {
		return "", fmt.Errorf("生成密码哈希失败: %w", err)
	}

	var existingSessions []database.Session
	_ = s.db.Select("id").Where("user_id = ?", resetToken.UserID).Find(&existingSessions).Error
	revokedIDs := make([]string, 0, len(existingSessions))
	for _, sess := range existingSessions {
		revokedIDs = append(revokedIDs, sess.ID)
	}

	err = s.db.Transaction(func(tx *gorm.DB) error {
		res := tx.Model(&database.PasswordResetToken{}).
			Where("id = ? AND used = ?", resetToken.ID, false).
			Update("used", true)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return errInvalidAdminResetCodeOrAccount
		}

		if err := tx.Model(&database.User{}).Where("id = ?", resetToken.UserID).Updates(map[string]interface{}{
			"password_hash":                        string(hash),
			"failed_login_attempts":                0,
			"locked_until":                         nil,
			"password_reset_temp_token":            "",
			"password_reset_temp_token_expires_at": nil,
			"security_verify_token":                "",
			"security_verify_token_expires_at":     nil,
		}).Error; err != nil {
			return err
		}

		if err := tx.Model(&database.RefreshToken{}).Where("user_id = ? AND is_revoked = ?", resetToken.UserID, false).Update("is_revoked", true).Error; err != nil {
			return err
		}
		return tx.Where("user_id = ?", resetToken.UserID).Delete(&database.Session{}).Error
	})
	if err != nil {
		return "", err
	}

	s.revokeEvictedSessions(revokedIDs)
	s.clearAdminResetCodeFail(resetToken.ID)
	s.SavePasswordHistory(resetToken.UserID, string(hash))
	return resetToken.UserID, nil
}
