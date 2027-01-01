package database

import (
	"fmt"
	"regexp"
	"strings"
	"time"

	"gorm.io/gorm"
)

var validGroupNameRe = regexp.MustCompile(`^[a-zA-Z0-9._:-]{1,64}$`)

// User represents a registered user in the SSO system.
type User struct {
	ID                  string     `gorm:"primaryKey;type:varchar(36)" json:"id"`
	Email               string     `gorm:"type:varchar(255)" json:"email"`
	Phone               string     `gorm:"type:varchar(20)" json:"phone"`
	Username            string     `gorm:"uniqueIndex;type:varchar(50)" json:"username"`
	PasswordHash        string     `gorm:"type:varchar(255)" json:"-"`
	DisplayName         string     `gorm:"type:varchar(100)" json:"display_name"`
	AvatarURL           string     `gorm:"type:varchar(500)" json:"avatar_url"`
	Role                string     `gorm:"type:varchar(20);default:user" json:"role"`
	Groups              string     `gorm:"column:groups;type:text;default:''" json:"groups"`
	IsActive            bool       `gorm:"default:true" json:"is_active"`
	EmailVerified       bool       `gorm:"default:false" json:"email_verified"`
	PhoneVerified       bool       `gorm:"default:false" json:"phone_verified"`
	FailedLoginAttempts int        `gorm:"default:0" json:"-"`
	LockedUntil         *time.Time `json:"-"`
	EmailBoundAt        *time.Time `json:"email_bound_at"`
	PhoneBoundAt        *time.Time `json:"phone_bound_at"`
	UsernameUpdatedAt   *time.Time `json:"username_updated_at"`
	DeletionScheduledAt         *time.Time `json:"deletion_scheduled_at"`
	TwoFactorEnabled            bool       `gorm:"default:false" json:"two_factor_enabled"`
	TwoFactorMode               string     `gorm:"type:varchar(20);default:'strict'" json:"two_factor_mode"`
	TwoFactorSecret             string     `gorm:"type:varchar(255)" json:"-"`
	TwoFactorBackupCodes        string     `gorm:"type:text" json:"-"`
	TwoFactorTempToken          string     `gorm:"type:varchar(255)" json:"-"`
	TwoFactorTempTokenExpiresAt *time.Time `json:"-"`
	TwoFactorTempSecret         string     `gorm:"type:varchar(255)" json:"-"`
	TwoFactorTempBackupCodes    string     `gorm:"type:text" json:"-"`
	PasswordResetTempToken          string     `gorm:"type:varchar(255)" json:"-"`
	PasswordResetTempTokenExpiresAt *time.Time `json:"-"`
	SecurityVerifyToken             string     `gorm:"type:varchar(255)" json:"-"`
	SecurityVerifyTokenExpiresAt    *time.Time `json:"-"`
	HasTOTPSecret               bool       `gorm:"-" json:"has_totp_secret"`
	LastActiveAt                *time.Time `gorm:"-" json:"last_active_at"`
	CreatedAt                   time.Time  `json:"created_at"`
	UpdatedAt                   time.Time  `json:"updated_at"`
}

// AfterFind GORM hook populates the virtual HasTOTPSecret field.
func (u *User) AfterFind(tx *gorm.DB) (err error) {
	u.HasTOTPSecret = u.TwoFactorSecret != ""
	return nil
}

// GroupSlice 将逗号分隔的用户组字符串解析为去重且非 nil 的字符串切片。
func (u *User) GroupSlice() []string {
	if u == nil || strings.TrimSpace(u.Groups) == "" {
		return []string{}
	}
	_, slice, err := NormalizeUserGroups(u.Groups)
	if err != nil {
		return []string{}
	}
	return slice
}

// NormalizeUserGroups 解析并校验用户组列表（支持英文逗号、中文逗号或空白分隔，最多 32 个组）。
func NormalizeUserGroups(raw string) (string, []string, error) {
	cleaned := strings.ReplaceAll(raw, "，", ",")
	parts := strings.FieldsFunc(cleaned, func(r rune) bool {
		return r == ',' || r == ' ' || r == '\t' || r == '\n' || r == '\r'
	})
	seen := make(map[string]struct{}, len(parts))
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		if !validGroupNameRe.MatchString(p) {
			return "", nil, fmt.Errorf("用户组名 %q 不合法（仅允许字母、数字及 ._:-，长度 1~64）", p)
		}
		if _, exists := seen[p]; exists {
			continue
		}
		seen[p] = struct{}{}
		out = append(out, p)
		if len(out) > 32 {
			return "", nil, fmt.Errorf("单个用户最多绑定 32 个用户组")
		}
	}
	return strings.Join(out, ","), out, nil
}

// UserIdentity represents a linked social account for a user.
type UserIdentity struct {
	ID             string    `gorm:"primaryKey;type:varchar(36)" json:"id"`
	UserID         string    `gorm:"index;type:varchar(36)" json:"user_id"`
	Provider       string    `gorm:"type:varchar(50)" json:"provider"`
	ProviderUserID string    `gorm:"type:varchar(255)" json:"-"`
	ProviderEmail  string    `gorm:"type:varchar(255)" json:"provider_email"`
	ProviderName   string    `gorm:"type:varchar(100)" json:"provider_name"`
	ProviderAvatar string    `gorm:"type:varchar(500)" json:"provider_avatar"`
	ProviderData   string    `gorm:"type:text" json:"provider_data"`
	CreatedAt      time.Time `json:"created_at"`
}

// Session represents an active user session.
type Session struct {
	ID             string    `gorm:"primaryKey;type:varchar(36)" json:"id"`
	UserID         string    `gorm:"index;index:idx_sessions_user_type_client,priority:1;type:varchar(36)" json:"user_id"`
	SessionType    string    `gorm:"type:varchar(16);default:'portal';index:idx_sessions_user_type_client,priority:2" json:"session_type"`
	ClientID       string    `gorm:"type:varchar(100);default:'';index:idx_sessions_user_type_client,priority:3" json:"client_id"`
	ClientPlatform string    `gorm:"type:varchar(32);default:''" json:"client_platform"`
	TokenHash      string    `gorm:"uniqueIndex;type:varchar(255)" json:"-"`
	RawToken       string    `gorm:"-" json:"-"`
	IPAddress      string    `gorm:"type:varchar(45)" json:"ip_address"`
	LastActiveIP   string    `gorm:"type:varchar(45)" json:"last_active_ip"`
	UserAgent      string    `gorm:"type:text" json:"user_agent"`
	DeviceID       string    `gorm:"type:varchar(255);default:'';index" json:"device_id"`
	ExpiresAt      time.Time `json:"expires_at"`
	LastActiveAt   time.Time `json:"last_active_at"`
	CreatedAt      time.Time `json:"created_at"`
}

// SessionIPHistory represents the history of IP changes for a session.
type SessionIPHistory struct {
	ID        string    `gorm:"primaryKey;type:varchar(36)" json:"id"`
	SessionID string    `gorm:"index;type:varchar(36)" json:"session_id"`
	IPAddress string    `gorm:"type:varchar(45)" json:"ip_address"`
	Location  string    `gorm:"type:varchar(255)" json:"location"`
	CreatedAt time.Time `json:"created_at"`
}

// SessionClient represents the association between an active session and an OAuth client application.
type SessionClient struct {
	ID        string    `gorm:"primaryKey;type:varchar(36)" json:"id"`
	SessionID string    `gorm:"index;type:varchar(36)" json:"session_id"`
	ClientID  string    `gorm:"index;type:varchar(100)" json:"client_id"`
	CreatedAt time.Time `json:"created_at"`
}

// Application represents a registered OAuth client application.
type Application struct {
	ID                   string    `gorm:"primaryKey;type:varchar(36)" json:"id"`
	Name                 string    `gorm:"type:varchar(100)" json:"name"`
	ClientID             string    `gorm:"uniqueIndex;type:varchar(100)" json:"client_id"`
	ClientSecretHash     string    `gorm:"type:varchar(255)" json:"-"`
	RedirectURIs         string    `gorm:"type:text" json:"redirect_uris"`
	AllowedScopes        string    `gorm:"type:text" json:"allowed_scopes"`
	IsConfidential       bool      `gorm:"default:true" json:"is_confidential"`
	BackchannelLogoutURI string    `gorm:"type:varchar(500);default:''" json:"backchannel_logout_uri"`
	LogoURL              string    `gorm:"type:varchar(500);default:''" json:"logo_url"`
	HomepageURL          string    `gorm:"type:varchar(500);default:''" json:"homepage_url"`
	ForceHTTPS           bool      `gorm:"column:force_https;default:false" json:"force_https"`
	IsLaxRedirect        bool      `gorm:"column:is_lax_redirect;default:false" json:"is_lax_redirect"`
	AppType               string    `gorm:"type:varchar(20);default:'universal'" json:"app_type"`
	AllowAutoRegister     bool      `gorm:"column:allow_auto_register;default:false" json:"allow_auto_register"`
	SessionMode           string    `gorm:"column:session_mode;type:varchar(16);default:'portal'" json:"session_mode"`
	IsDynamic             bool      `gorm:"column:is_dynamic;default:false" json:"is_dynamic"`
	MaxAppSessionsPerUser int       `gorm:"column:max_app_sessions_per_user;default:5" json:"max_app_sessions_per_user"`
	AppSessionTTLHours    int       `gorm:"column:app_session_ttl_hours;default:0" json:"app_session_ttl_hours"`
	PreferCustomUsername  bool      `gorm:"column:prefer_custom_username;default:false" json:"prefer_custom_username"`
	// WechatMiniappAppID / WechatMiniappAppSecret 为 000020 时代的单组小程序凭据，
	// 已由 000021 迁入 application_miniapps 子表（多小程序）。列为遗留回滚路径保留，
	// 新代码不再读取；见 MigrateLegacyMiniAppCredentials。
	WechatMiniappAppID     string    `gorm:"column:wechat_miniapp_app_id;type:varchar(100);default:''" json:"wechat_miniapp_app_id"`
	WechatMiniappAppSecret string    `gorm:"column:wechat_miniapp_app_secret;type:varchar(255);default:''" json:"-"`
	CreatedAt            time.Time `json:"created_at"`
	UpdatedAt            time.Time `json:"updated_at"`
}

// ApplicationMiniapp 为应用挂载的一条微信小程序凭据（000021）。
// 一个应用可挂多条；请求到达时以微信客户端 Referer
// （https://servicewechat.com/{appid}/…）中的 appid 匹配使用哪一条。
// WxSecret 以 AES-256-GCM 密文（ENC: 前缀）存储，且永不参与 JSON 序列化；
// wx_app_id 全局唯一——同一小程序只允许归属一个应用，避免 Referer 匹配歧义。
type ApplicationMiniapp struct {
	ID        string    `gorm:"primaryKey;type:varchar(36)" json:"id"`
	AppID     string    `gorm:"index;type:varchar(36)" json:"app_id"`
	WxAppID   string    `gorm:"column:wx_app_id;uniqueIndex;type:varchar(100)" json:"wx_app_id"`
	WxSecret  string    `gorm:"column:wx_secret;type:varchar(255);default:''" json:"-"`
	Remark    string    `gorm:"type:varchar(100);default:''" json:"remark"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// AuthorizationCode represents an OAuth authorization code.
type AuthorizationCode struct {
	ID                  string    `gorm:"primaryKey;type:varchar(36)"`
	CodeHash            string    `gorm:"uniqueIndex;type:varchar(255)"`
	UserID              string    `gorm:"type:varchar(36)"`
	AppID               string    `gorm:"type:varchar(36)"`
	SessionID           string    `gorm:"type:varchar(36)"`
	Nonce               string    `gorm:"type:varchar(255)"`
	RedirectURI         string    `gorm:"type:varchar(500)"`
	Scopes              string    `gorm:"type:text"`
	CodeChallenge       string    `gorm:"type:varchar(255)"`
	CodeChallengeMethod string    `gorm:"type:varchar(10)"`
	ExpiresAt           time.Time
	Used                bool      `gorm:"default:false"`
	CreatedAt           time.Time
}


// RefreshToken represents an OAuth refresh token.
type RefreshToken struct {
	ID        string    `gorm:"primaryKey;type:varchar(36)"`
	TokenHash string    `gorm:"uniqueIndex;type:varchar(255)"`
	UserID    string    `gorm:"index;type:varchar(36)"`
	AppID     string    `gorm:"type:varchar(36)"`
	SessionID string    `gorm:"type:varchar(36);default:'';index"`
	Scopes    string    `gorm:"column:scopes;type:text;default:''"`
	FamilyID  string    `gorm:"index;type:varchar(36)"`
	ExpiresAt time.Time
	IsRevoked bool      `gorm:"default:false"`
	CreatedAt time.Time
}

// Consent represents a user's OAuth consent for an application.
type Consent struct {
	ID            string    `gorm:"primaryKey;type:varchar(36)"`
	UserID        string    `gorm:"type:varchar(36)"`
	AppID         string    `gorm:"type:varchar(36)"`
	GrantedScopes string    `gorm:"type:text"`
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

// VerificationCode represents an email or SMS verification code.
type VerificationCode struct {
	ID        string    `gorm:"primaryKey;type:varchar(36)"`
	Target    string    `gorm:"type:varchar(255)"`
	Code      string    `gorm:"type:varchar(10)"`
	Type      string    `gorm:"type:varchar(20)"`
	Used      bool      `gorm:"default:false"`
	Attempts  int       `gorm:"default:0" json:"attempts"`
	ExpiresAt time.Time
	CreatedAt time.Time
}

// AuditLog represents an audit trail entry.
type AuditLog struct {
	ID        string    `gorm:"primaryKey;type:varchar(36)" json:"id"`
	UserID    string    `gorm:"index;type:varchar(36)" json:"user_id"`
	User      User      `gorm:"foreignKey:UserID" json:"user"`
	Action    string    `gorm:"index;type:varchar(50)" json:"action"`
	IPAddress string    `gorm:"type:varchar(45)" json:"ip_address"`
	Location  string    `gorm:"type:varchar(255)" json:"location"`
	UserAgent string    `gorm:"type:text" json:"user_agent"`
	Metadata  string    `gorm:"type:text" json:"metadata"`
	CreatedAt time.Time `gorm:"index" json:"created_at"`
}

// SocialConfig represents database-backed OAuth configuration for a provider.
type SocialConfig struct {
	Provider       string    `gorm:"primaryKey;type:varchar(50)" json:"provider"` // github, google, apple, etc.
	ClientID       string    `gorm:"type:varchar(255)" json:"client_id"`
	ClientSecret   string    `gorm:"type:varchar(255)" json:"client_secret"`
	RedirectURL    string    `gorm:"type:varchar(500)" json:"redirect_url"`

	// Apple-specific fields
	TeamID         string    `gorm:"type:varchar(100)" json:"team_id,omitempty"`
	KeyID          string    `gorm:"type:varchar(100)" json:"key_id,omitempty"`
	PrivateKeyPEM  string    `gorm:"type:text" json:"private_key_pem,omitempty"`
	PrivateKeyPath string    `gorm:"type:varchar(500)" json:"private_key_path,omitempty"`

	IsActive       bool      `gorm:"default:false" json:"is_active"`
	UpdatedAt      time.Time `json:"updated_at"`
}

// AfterCreate / AfterUpdate / AfterDelete 在应用变更后立即失效 CORS 白名单缓存。
func (a *Application) AfterCreate(tx *gorm.DB) error {
	InvalidateRuntimeCaches(tx)
	return nil
}

func (a *Application) AfterUpdate(tx *gorm.DB) error {
	InvalidateRuntimeCaches(tx)
	return nil
}

func (a *Application) AfterDelete(tx *gorm.DB) error {
	InvalidateRuntimeCaches(tx)
	return nil
}

// SystemSetting represents dynamic system settings.
type SystemSetting struct {
	Key       string    `gorm:"primaryKey;type:varchar(100)" json:"key"`
	Value     string    `gorm:"type:text" json:"value"`
	UpdatedAt time.Time `json:"updated_at"`
}

// AfterSave / AfterDelete 在系统设置变更后立即失效内存缓存。
func (s *SystemSetting) AfterSave(tx *gorm.DB) error {
	InvalidateRuntimeCaches(tx)
	return nil
}

func (s *SystemSetting) AfterDelete(tx *gorm.DB) error {
	InvalidateRuntimeCaches(tx)
	return nil
}

// PasswordResetToken represents a password reset token.
type PasswordResetToken struct {
	ID        string    `gorm:"primaryKey;type:varchar(36)"`
	UserID    string    `gorm:"index;type:varchar(36)"`
	TokenHash string    `gorm:"uniqueIndex;type:varchar(255)"`
	ExpiresAt time.Time
	Used      bool      `gorm:"default:false"`
	CreatedAt time.Time
}

// PasswordHistory stores historical password hashes for reuse prevention.
type PasswordHistory struct {
	ID           string    `gorm:"primaryKey;type:varchar(36)" json:"id"`
	UserID       string    `gorm:"type:varchar(36);index" json:"user_id"`
	PasswordHash string    `gorm:"type:varchar(255)" json:"-"`
	CreatedAt    time.Time `json:"created_at"`
}

// UserPasskey represents a registered WebAuthn credential (Passkey).
type UserPasskey struct {
	ID             string    `gorm:"primaryKey;type:varchar(255)" json:"id"` // Credential ID (base64url)
	UserID         string    `gorm:"index;type:varchar(36)" json:"user_id"`
	DisplayName    string    `gorm:"type:varchar(100)" json:"display_name"`
	CredentialData string    `gorm:"type:text" json:"-"`
	CreatedAt      time.Time `json:"created_at"`
}

// TempSocialLogin represents database-backed temporary login data.
type TempSocialLogin struct {
	ID             string    `gorm:"primaryKey;type:varchar(36)" json:"id"`
	Provider       string    `gorm:"type:varchar(50)" json:"provider"`
	ProviderUserID string    `gorm:"type:varchar(255)" json:"provider_user_id"`
	ProviderEmail  string    `gorm:"type:varchar(255)" json:"provider_email"`
	ProviderName   string    `gorm:"type:varchar(100)" json:"provider_name"`
	ProviderAvatar string    `gorm:"type:varchar(500)" json:"provider_avatar"`
	ProviderData   string    `gorm:"type:text" json:"provider_data"`
	ExpiresAt      time.Time `json:"expires_at"`
	CreatedAt      time.Time `json:"created_at"`
}

// DeviceCode 表示一次 OAuth 2.0 Device Authorization Grant（RFC 8628）授权请求。
// 无浏览器 / 输入受限的 AI Agent、CLI、IoT 设备通过该流程换取令牌：
// 设备侧拿到 user_code 引导人类在浏览器确认，随后轮询 token 端点领取令牌。
type DeviceCode struct {
	ID           string    `gorm:"primaryKey;type:varchar(36)" json:"id"`
	DeviceCodeHash string  `gorm:"uniqueIndex;type:varchar(255)" json:"-"` // 设备码仅存哈希
	UserCode     string    `gorm:"uniqueIndex;type:varchar(16)" json:"user_code"` // 人类可读短码
	AppID        string    `gorm:"type:varchar(36);index" json:"app_id"`
	ClientID     string    `gorm:"type:varchar(100);index" json:"client_id"`
	Scopes       string    `gorm:"type:text" json:"scopes"`
	Status       string    `gorm:"type:varchar(20);default:'pending'" json:"status"` // pending/approved/denied/expired
	UserID       string    `gorm:"type:varchar(36)" json:"user_id"`  // 用户确认后写入
	SessionID    string    `gorm:"type:varchar(36)" json:"session_id"`
	Nonce        string    `gorm:"type:varchar(255)" json:"-"`
	LastPolledAt *time.Time `json:"last_polled_at"` // 限频轮询
	IntervalSec  int       `gorm:"default:5" json:"interval_sec"`
	ExpiresAt    time.Time `json:"expires_at"`
	Consumed     bool      `gorm:"default:false" json:"consumed"` // 令牌已发放，防重放
	CreatedAt    time.Time `json:"created_at"`
}

// AgentDelegation 表示一次「Agent 代人操作」的委托授权请求（Phase C）。
// AI Agent 以其 client 身份发起，声明要代表某用户执行的动作与 scope；
// 用户通过短信/邮件/站内确认后，签发窄范围、短时效、绑定该 Agent 的委托令牌。
type AgentDelegation struct {
	ID            string     `gorm:"primaryKey;type:varchar(36)" json:"id"`
	ClientID      string     `gorm:"type:varchar(100);index" json:"client_id"` // 发起的 Agent
	AppID         string     `gorm:"type:varchar(36)" json:"app_id"`
	UserID        string     `gorm:"type:varchar(36);index" json:"user_id"` // 被代理的用户（确认前可能为空，靠 target 定位）
	TargetEmail   string     `gorm:"type:varchar(255)" json:"target_email"` // 目标用户邮箱（脱敏展示）
	TargetPhone   string     `gorm:"type:varchar(20)" json:"target_phone"`
	Action        string     `gorm:"type:varchar(255)" json:"action"`      // 人类可读的动作描述
	Scopes        string     `gorm:"type:text" json:"scopes"`
	Status        string     `gorm:"type:varchar(20);default:'pending'" json:"status"` // pending/approved/denied/expired/consumed
	ConfirmCode   string     `gorm:"type:varchar(10)" json:"-"`     // 短信/邮件确认码（哈希存）
	ConfirmCodeHash string   `gorm:"type:varchar(255)" json:"-"`
	DelegationTokenHash string `gorm:"type:varchar(255)" json:"-"`  // 已签发委托令牌的哈希（防重放领取）
	Attempts      int        `gorm:"default:0" json:"attempts"`
	LastPolledAt  *time.Time `json:"last_polled_at"`
	IntervalSec   int        `gorm:"default:5" json:"interval_sec"`
	ExpiresAt     time.Time  `json:"expires_at"`
	ConfirmedAt   *time.Time `json:"confirmed_at"`
	CreatedAt     time.Time  `json:"created_at"`
}

// LoginRelay 表示一次跨端链接授权登录请求：
// 用户在当前浏览器发起后，可将授权链接复制到微信（走 JSAPI 免扫码）或其他应用/已登录浏览器打开，
// 目标端完成身份校验后必须经用户二次确认且满 3 秒冷静期，原浏览器才可领取登录态。
type LoginRelay struct {
	ID                string     `gorm:"primaryKey;type:varchar(36)" json:"id"`
	PollTokenHash     string     `gorm:"uniqueIndex;type:varchar(255)" json:"-"`
	ConfirmTokenHash  string     `gorm:"type:varchar(255)" json:"-"`
	Provider          string     `gorm:"type:varchar(50);default:'any'" json:"provider"`
	AuthProvider      string     `gorm:"type:varchar(50)" json:"auth_provider"`
	Status            string     `gorm:"type:varchar(24);index;default:'pending'" json:"status"` // pending/awaiting_confirm/approved/denied/consumed
	UserID            string     `gorm:"type:varchar(36)" json:"user_id"`
	RequesterIP       string     `gorm:"type:varchar(45)" json:"requester_ip"`
	RequesterUA       string     `gorm:"type:text" json:"requester_ua"`
	RequesterLocation string     `gorm:"type:varchar(255)" json:"requester_location"`
	ConfirmReadyAt    *time.Time `json:"confirm_ready_at"`
	ApprovedAt        *time.Time `json:"approved_at"`
	ExpiresAt         time.Time  `gorm:"index" json:"expires_at"`
	CreatedAt         time.Time  `json:"created_at"`
}
