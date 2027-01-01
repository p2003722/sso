package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"

	"sso-server/internal/database"
	"github.com/go-webauthn/webauthn/webauthn"
	"gorm.io/gorm"
)

var trustedProxyChecker func(*http.Request) bool

// SetTrustedProxyChecker 注入可信代理判断函数（避免 service 包反向依赖 middleware 造成循环引用）。
func SetTrustedProxyChecker(fn func(*http.Request) bool) {
	trustedProxyChecker = fn
}

func isTrustedProxyReq(r *http.Request) bool {
	if trustedProxyChecker == nil || r == nil {
		return false
	}
	return trustedProxyChecker(r)
}

type PasskeyService struct {
	db *gorm.DB
}

func NewPasskeyService(db *gorm.DB) *PasskeyService {
	return &PasskeyService{db: db}
}

type WebAuthnUserWrapper struct {
	User        *database.User
	Credentials []webauthn.Credential
}

func (w *WebAuthnUserWrapper) WebAuthnID() []byte {
	return []byte(w.User.ID)
}

func (w *WebAuthnUserWrapper) WebAuthnName() string {
	return w.User.Username
}

func (w *WebAuthnUserWrapper) WebAuthnDisplayName() string {
	if w.User.DisplayName != "" {
		return w.User.DisplayName
	}
	return w.User.Username
}

func (w *WebAuthnUserWrapper) WebAuthnIcon() string {
	return w.User.AvatarURL
}

func (w *WebAuthnUserWrapper) WebAuthnCredentials() []webauthn.Credential {
	return w.Credentials
}

func (s *PasskeyService) GetUserCredentials(ctx context.Context, userID string) ([]webauthn.Credential, error) {
	var passkeys []database.UserPasskey
	if err := s.db.WithContext(ctx).Where("user_id = ?", userID).Find(&passkeys).Error; err != nil {
		return nil, err
	}

	credentials := make([]webauthn.Credential, 0, len(passkeys))
	for _, pk := range passkeys {
		var cred webauthn.Credential
		if err := json.Unmarshal([]byte(pk.CredentialData), &cred); err != nil {
			return nil, fmt.Errorf("failed to unmarshal credential data for %s: %w", pk.ID, err)
		}
		credentials = append(credentials, cred)
	}
	return credentials, nil
}

func (s *PasskeyService) GetWebAuthn(ctx context.Context, r *http.Request) (*webauthn.WebAuthn, error) {
	var setting database.SystemSetting
	if err := s.db.WithContext(ctx).First(&setting, "key = ?", "frontend_url").Error; err != nil {
		return nil, fmt.Errorf("failed to load frontend_url setting: %w", err)
	}

	frontendURL := setting.Value
	if frontendURL == "" {
		frontendURL = "http://localhost:3000" // fallback
	}

	u, err := url.Parse(frontendURL)
	if err != nil {
		return nil, fmt.Errorf("failed to parse frontend_url %q: %w", frontendURL, err)
	}

	rpid := u.Hostname()
	rporigin := strings.TrimSuffix(frontendURL, "/")

	// 构建可信域白名单
	allowedOrigins := map[string]bool{
		rporigin: true,
	}

	// 从数据库读取 additional_cors_origins 扩展白名单
	var corsSetting database.SystemSetting
	if err := s.db.WithContext(ctx).First(&corsSetting, "key = ?", "additional_cors_origins").Error; err == nil && corsSetting.Value != "" {
		for _, origin := range strings.Split(corsSetting.Value, ",") {
			origin = strings.TrimSpace(origin)
			if origin != "" {
				allowedOrigins[strings.TrimSuffix(strings.ToLower(origin), "/")] = true
			}
		}
	}

	// 仅在非生产环境或前端本身配置为本地回环时放行 localhost/127.0.0.1 调试源
	isDev := !strings.EqualFold(strings.TrimSpace(os.Getenv("APP_ENV")), "production")
	uHost := strings.ToLower(u.Hostname())
	if isDev || uHost == "localhost" || uHost == "127.0.0.1" {
		allowedOrigins["http://localhost:3000"] = true
		allowedOrigins["http://localhost:5173"] = true
		allowedOrigins["http://127.0.0.1:3000"] = true
		allowedOrigins["http://127.0.0.1:5173"] = true
	}

	origins := []string{rporigin}

	if r != nil {
		reqHost := r.Host
		if isTrustedProxyReq(r) {
			if xfh := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); xfh != "" {
				reqHost = strings.TrimSpace(strings.Split(xfh, ",")[0])
			}
		}

		actualHost := reqHost // keep host with port if any for origin construction

		if strings.Contains(reqHost, ":") {
			if h, _, err := net.SplitHostPort(reqHost); err == nil {
				reqHost = h
			}
		}

		scheme := "http"
		if r.TLS != nil {
			scheme = "https"
		}
		if isTrustedProxyReq(r) {
			if proto := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")); proto != "" {
				scheme = proto
			}
		}

		reqOrigin := fmt.Sprintf("%s://%s", scheme, actualHost)
		reqOrigin = strings.TrimSuffix(reqOrigin, "/")

		// 验证 reqOrigin 是否在可信白名单中
		if allowedOrigins[strings.ToLower(reqOrigin)] {
			rpid = reqHost
			origins = append(origins, reqOrigin)
		}

		// 验证 Origin Header
		if originHeader := r.Header.Get("Origin"); originHeader != "" {
			originHeaderClean := strings.TrimSuffix(originHeader, "/")
			if allowedOrigins[strings.ToLower(originHeaderClean)] {
				origins = append(origins, originHeaderClean)
			}
		}

		// 验证 Referer Header
		if refererHeader := r.Header.Get("Referer"); refererHeader != "" {
			if refURL, err := url.Parse(refererHeader); err == nil {
				refOrigin := fmt.Sprintf("%s://%s", refURL.Scheme, refURL.Host)
				refOriginClean := strings.TrimSuffix(refOrigin, "/")
				if allowedOrigins[strings.ToLower(refOriginClean)] {
					origins = append(origins, refOriginClean)
				}
			}
		}
	}

	uniqueOrigins := []string{}
	seen := map[string]bool{}
	for _, o := range origins {
		if o != "" && !seen[o] {
			seen[o] = true
			uniqueOrigins = append(uniqueOrigins, o)
		}
	}

	rpDisplayName := strings.TrimSpace(database.GetSetting(s.db, SettingBrandName, "SSO"))
	if rpDisplayName == "" {
		rpDisplayName = "SSO"
	}

	return webauthn.New(&webauthn.Config{
		RPID:          rpid,
		RPDisplayName: rpDisplayName,
		RPOrigins:     uniqueOrigins,
	})
}

// UpdatePasskeyCredential 持久化认证后更新的通行密钥数据（含 SignCount），用于克隆检测。
func (s *PasskeyService) UpdatePasskeyCredential(ctx context.Context, userID string, cred *webauthn.Credential) error {
	credBytes, err := json.Marshal(cred)
	if err != nil {
		return fmt.Errorf("failed to marshal updated credential: %w", err)
	}
	idStr := strings.TrimRight(base64.URLEncoding.EncodeToString(cred.ID), "=")
	return s.db.WithContext(ctx).
		Model(&database.UserPasskey{}).
		Where("user_id = ? AND id = ?", userID, idStr).
		Update("credential_data", string(credBytes)).Error
}

func (s *PasskeyService) AddPasskey(ctx context.Context, userID, displayName string, cred *webauthn.Credential) error {
	credBytes, err := json.Marshal(cred)
	if err != nil {
		return fmt.Errorf("failed to marshal credential: %w", err)
	}

	idStr := strings.TrimRight(base64.URLEncoding.EncodeToString(cred.ID), "=")

	passkey := database.UserPasskey{
		ID:             idStr,
		UserID:         userID,
		DisplayName:    displayName,
		CredentialData: string(credBytes),
	}

	if err := s.db.WithContext(ctx).Create(&passkey).Error; err != nil {
		return fmt.Errorf("failed to save passkey to database: %w", err)
	}
	return nil
}

func (s *PasskeyService) DeletePasskey(ctx context.Context, userID, credentialID string) error {
	result := s.db.WithContext(ctx).Where("user_id = ? AND id = ?", userID, credentialID).Delete(&database.UserPasskey{})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return fmt.Errorf("passkey not found")
	}
	return nil
}

func (s *PasskeyService) GetPasskeys(ctx context.Context, userID string) ([]database.UserPasskey, error) {
	var passkeys []database.UserPasskey
	if err := s.db.WithContext(ctx).Where("user_id = ?", userID).Find(&passkeys).Error; err != nil {
		return nil, err
	}
	return passkeys, nil
}
