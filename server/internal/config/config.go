package config

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"fmt"
	"log"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/joho/godotenv"
	"sso-server/internal/crypto"
)

// Config holds all application configuration.
type Config struct {
	ServerHost    string
	ServerPort    string
	FrontendURL   string
	SiteName      string
	DatabasePath  string
	JWTPrivateKey *rsa.PrivateKey
	JWTPublicKey  *rsa.PublicKey
	JWTKeyID      string
	JWTExpiry     time.Duration
	SessionExpiry time.Duration

	// 密钥轮换：上一代公钥（可选）。其 kid 对应的旧令牌在过渡期内仍可验签，
	// 并会随当前公钥一起出现在 JWKS 端点中。
	JWTPreviousPublicKey *rsa.PublicKey
	JWTPreviousKeyID     string

	// Admin
	AdminDefaultPassword string
	AdminPasswordFromEnv bool
	AdminDefaultEmail    string
	AdminDefaultPhone    string

	// CORS
	AdditionalCORSOrigins []string

	// Rate Limiting
	RateLimitAuth    int
	RateLimitCode    int
	RateLimitGeneral int

	// TrustedProxies 是可信反向代理 CIDR 白名单；仅来自这些地址的请求
	// 才采信专用真实 IP 头 / X-Forwarded-For / X-Real-IP（IP 限流与审计定位共用）。
	TrustedProxies []string
	// TrustedIPHeaders 是可信专用真实客户端 IP 请求头（按优先级排列），仅在直连对端命中 TrustedProxies 时读取。
	TrustedIPHeaders []string
	// TrustedProxyHops 是在剥离 TrustedProxies 后，再从 X-Forwarded-For 右侧额外跳过的动态边缘代理跳数。
	TrustedProxyHops int

	// OAuth Providers
	GitHub    OAuthProviderConfig
	Google    OAuthProviderConfig
	WeChat    OAuthProviderConfig
	WeChatMP  OAuthProviderConfig
	QQ        OAuthProviderConfig
	Weibo     OAuthProviderConfig
	Gitee     OAuthProviderConfig
	GitCode   OAuthProviderConfig
	GitLab    OAuthProviderConfig
	Discord   OAuthProviderConfig
	Feishu    OAuthProviderConfig
	Microsoft OAuthProviderConfig
	Facebook  OAuthProviderConfig
	Twitter   OAuthProviderConfig
	Apple     AppleOAuthConfig

	// SMTP
	SMTP SMTPConfig

	// SMS
	SMS SMSConfig

	// Encryption
	EncryptionKey []byte

	// API Security Signature
	SignKey string
	// PreviousSignKey 仅用于过渡期兼容旧版微信小程序 SDK 的签名校验（环境变量 SSO_SIGN_KEY_PREVIOUS）
	PreviousSignKey string

	// PayGate 支付网关用户订单查询回落配置（系统设置 DB 优先）
	PayGate PayGateConfig

	// Turnstile 人机安全验证回落配置（系统设置 DB 优先）
	Turnstile TurnstileConfig

	// AppEnv 运行环境标识（production / development）
	AppEnv string
}

// TurnstileConfig holds fallback settings for Cloudflare Turnstile verification.
type TurnstileConfig struct {
	Mode       string // off | smart | always（环境变量 TURNSTILE_MODE，默认 off）
	SiteKey    string // 环境变量 TURNSTILE_SITE_KEY
	SecretKey  string // 环境变量 TURNSTILE_SECRET_KEY
	Appearance string // interaction-only | always（环境变量 TURNSTILE_APPEARANCE，默认 interaction-only）
	Hostnames  string // 逗号分隔允许的前端域名（环境变量 TURNSTILE_HOSTNAMES）
}

// PayGateConfig holds fallback settings for querying PayGate user orders.
type PayGateConfig struct {
	Enabled     bool
	BaseURL     string
	QuerySecret string
}

// OAuthProviderConfig holds OAuth credentials for a provider.
type OAuthProviderConfig struct {
	ClientID     string
	ClientSecret string
	RedirectURL  string
}

// AppleOAuthConfig holds Apple-specific OAuth config.
type AppleOAuthConfig struct {
	ClientID       string
	TeamID         string
	KeyID          string
	PrivateKeyPath string
	RedirectURL    string
}

// SMTPConfig holds SMTP server configuration.
type SMTPConfig struct {
	Host     string
	Port     string
	Username string
	Password string
	From     string
	FromName string // 可选：发件人显示名（环境变量 SMTP_FROM_NAME）
	HeloHost string // 可选：SMTP EHLO 主机名（环境变量 SMTP_HELO_HOST）
	LogoURL  string // 可选：邮件页眉 Logo 地址（环境变量 SMTP_LOGO_URL，支持完整 URL 或以 / 开头的站内路径）
}

// SMSConfig holds SMS provider configuration.
type SMSConfig struct {
	Provider       string
	AccessKey      string
	AccessSecret   string
	SignName       string
	TemplateCode   string
	TemplateParam  string // 可选：模板参数 JSON 映射（环境变量 SMS_TEMPLATE_PARAM）
	ExpireMinutes  int    // 可选：验证码有效分钟数 1~60，默认 5（环境变量 SMS_CODE_EXPIRE_MINUTES）
	PNVSSchemeName string // 可选：阿里云 PNVS 认证方案名，留空使用默认方案（环境变量 SMS_PNVS_SCHEME_NAME）
}

// DataDir 返回基于 DATABASE_PATH 的统一数据根目录；内存库场景回落 "./data"。
func (c *Config) DataDir() string {
	if c == nil || c.DatabasePath == "" || c.DatabasePath == ":memory:" || strings.Contains(c.DatabasePath, "mode=memory") {
		return "./data"
	}
	dir := filepath.Dir(c.DatabasePath)
	if dir == "" || dir == "." {
		return "./data"
	}
	return dir
}

// Load reads .env file and populates a Config struct.
// Returns an error if critical configuration is missing or invalid.
func Load() (*Config, error) {
	// Attempt to load .env; ignore error if file not found
	_ = godotenv.Load()

	jwtExpiry, err := time.ParseDuration(getEnv("JWT_EXPIRY", "15m"))
	if err != nil {
		return nil, fmt.Errorf("invalid JWT_EXPIRY: %w", err)
	}

	sessionExpiry, err := time.ParseDuration(getEnv("SESSION_EXPIRY", "168h"))
	if err != nil {
		return nil, fmt.Errorf("invalid SESSION_EXPIRY: %w", err)
	}

	// 生产环境判定提前，供监听地址默认值与密钥基线校验共用
	isProd := strings.EqualFold(getEnv("APP_ENV", "production"), "production")

	serverPort := getEnv("SERVER_PORT", "8080")
	if serverPort == "" {
		return nil, fmt.Errorf("SERVER_PORT must not be empty")
	}
	// 开发环境默认绑定本机回环地址，避免 go run 临时二进制反复触发 Windows 防火墙弹窗
	serverHost := strings.TrimSpace(os.Getenv("SERVER_HOST"))
	if serverHost == "" && !isProd {
		serverHost = "127.0.0.1"
	}

	// Load or generate RSA key pair for JWT signing (RS256)
	rsaKeyPath := getEnv("RSA_PRIVATE_KEY_PATH", "./data/jwt_rsa.pem")
	privateKey, err := loadOrGenerateRSAKey(rsaKeyPath)
	if err != nil {
		return nil, fmt.Errorf("load RSA key: %w", err)
	}
	publicKey := &privateKey.PublicKey
	keyID := computeKeyID(publicKey)

	// 可选：加载上一代公钥用于轮换过渡期验签（支持 PKIX 公钥 PEM 或 PKCS1 私钥 PEM）
	var previousPublicKey *rsa.PublicKey
	previousKeyID := ""
	if prevPath := getEnv("RSA_PREVIOUS_PUBLIC_KEY_PATH", ""); prevPath != "" {
		prevKey, err := loadRSAPublicKey(prevPath)
		if err != nil {
			log.Printf("⚠️  加载上一代 JWT 公钥失败（%s），轮换过渡期验签不可用: %v", prevPath, err)
		} else {
			previousPublicKey = prevKey
			previousKeyID = computeKeyID(prevKey)
			if previousKeyID == keyID {
				log.Println("⚠️  RSA_PREVIOUS_PUBLIC_KEY_PATH 与当前密钥相同，忽略")
				previousPublicKey = nil
				previousKeyID = ""
			} else {
				log.Printf("已加载上一代 JWT 公钥（kid=%s），JWKS 将同时输出新旧公钥", previousKeyID)
			}
		}
	}

	adminPassword := strings.TrimSpace(getEnv("ADMIN_DEFAULT_PASSWORD", ""))
	adminPasswordFromEnv := adminPassword != ""
	if !adminPasswordFromEnv {
		// 未通过环境变量预设密码时，由 main.go 根据数据库是否为空自动启用 /setup 可视化初始化向导。
		adminPassword = generateRandomPassword(16)
	}
	adminEmail := getEnv("ADMIN_DEFAULT_EMAIL", "admin@sso.local")
	adminPhone := getEnv("ADMIN_DEFAULT_PHONE", "")

	encKeyStr := getEnv("ENCRYPTION_KEY", "")
	var encKey []byte
	if encKeyStr != "" {
		encKey = crypto.DeriveKey(encKeyStr)
	} else {
		log.Println("⚠️  未设置 ENCRYPTION_KEY，敏感数据将不会加密存储")
	}

	// 生产环境安全基线：禁止依赖任何硬编码默认密钥
	signKey := getEnv("SSO_SIGN_KEY", "")
	if isProd {
		if signKey == "" {
			return nil, fmt.Errorf("生产环境（APP_ENV=production）必须显式设置 SSO_SIGN_KEY，禁止回落到内置默认值")
		}
		if encKeyStr == "" {
			return nil, fmt.Errorf("生产环境（APP_ENV=production）必须显式设置 ENCRYPTION_KEY，敏感配置需加密存储")
		}
	}
	if signKey == "" {
		signKey = "SSO_PORTAL_SECURE_SIGN_KEY_2026" // 仅开发环境兜底
		log.Println("⚠️  未设置 SSO_SIGN_KEY，接口签名使用开发默认密钥（生产环境禁止）")
	}
	previousSignKey := strings.TrimSpace(getEnv("SSO_SIGN_KEY_PREVIOUS", ""))
	if previousSignKey == signKey {
		previousSignKey = ""
	}

	// Parse additional CORS origins
	var additionalOrigins []string
	if origins := getEnv("ADDITIONAL_CORS_ORIGINS", ""); origins != "" {
		for _, o := range strings.Split(origins, ",") {
			o = strings.TrimSpace(o)
			if o != "" {
				additionalOrigins = append(additionalOrigins, o)
			}
		}
	}

	// Parse rate limits with defaults
	rateLimitAuth := getEnvInt("RATE_LIMIT_AUTH", 20)
	rateLimitCode := getEnvInt("RATE_LIMIT_CODE", 5)
	rateLimitGeneral := getEnvInt("RATE_LIMIT_GENERAL", 300)

	// 解析可信代理 CIDR 白名单
	var trustedProxies []string
	if tp := getEnv("TRUSTED_PROXIES", ""); tp != "" {
		for _, c := range strings.Split(tp, ",") {
			if c = strings.TrimSpace(c); c != "" {
				trustedProxies = append(trustedProxies, c)
			}
		}
	}

	// 解析可信专用真实客户端 IP 请求头（按优先级排列）
	var trustedIPHeaders []string
	if th := getEnv("TRUSTED_IP_HEADERS", ""); th != "" {
		for _, h := range strings.Split(th, ",") {
			if h = strings.TrimSpace(h); h != "" {
				trustedIPHeaders = append(trustedIPHeaders, h)
			}
		}
	}

	// 解析动态边缘代理跳数（负数归零）
	trustedProxyHops := getEnvInt("TRUSTED_PROXY_HOPS", 0)
	if trustedProxyHops < 0 {
		trustedProxyHops = 0
	}

	cfg := &Config{
		ServerHost:    serverHost,
		ServerPort:    serverPort,
		FrontendURL:   getEnv("FRONTEND_URL", "http://localhost:3000"),
		SiteName:      strings.TrimSpace(getEnv("SITE_NAME", "统一身份认证中心")),
		DatabasePath:  getEnv("DATABASE_PATH", "./data/sso.db"),
		JWTPrivateKey: privateKey,
		JWTPublicKey:  publicKey,
		JWTKeyID:      keyID,
		JWTExpiry:     jwtExpiry,
		SessionExpiry: sessionExpiry,

		JWTPreviousPublicKey: previousPublicKey,
		JWTPreviousKeyID:     previousKeyID,

		AdminDefaultPassword:  adminPassword,
		AdminPasswordFromEnv:  adminPasswordFromEnv,
		AdminDefaultEmail:     adminEmail,
		AdminDefaultPhone:     adminPhone,
		EncryptionKey:         encKey,
		AdditionalCORSOrigins: additionalOrigins,

		RateLimitAuth:    rateLimitAuth,
		RateLimitCode:    rateLimitCode,
		RateLimitGeneral: rateLimitGeneral,

		TrustedProxies:   trustedProxies,
		TrustedIPHeaders: trustedIPHeaders,
		TrustedProxyHops: trustedProxyHops,

		SignKey:         signKey,
		PreviousSignKey: previousSignKey,

		PayGate: PayGateConfig{
			Enabled:     parseBoolEnv(getEnv("PAYGATE_ENABLED", "false")),
			BaseURL:     strings.TrimRight(strings.TrimSpace(getEnv("PAYGATE_BASE_URL", "")), "/"),
			QuerySecret: strings.TrimSpace(getEnv("PAYGATE_QUERY_SECRET", "")),
		},

		GitHub: OAuthProviderConfig{
			ClientID:     getEnv("GITHUB_CLIENT_ID", ""),
			ClientSecret: getEnv("GITHUB_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("GITHUB_REDIRECT_URL", ""),
		},
		Google: OAuthProviderConfig{
			ClientID:     getEnv("GOOGLE_CLIENT_ID", ""),
			ClientSecret: getEnv("GOOGLE_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("GOOGLE_REDIRECT_URL", ""),
		},
		WeChat: OAuthProviderConfig{
			ClientID:     getEnv("WECHAT_APP_ID", ""),
			ClientSecret: getEnv("WECHAT_APP_SECRET", ""),
			RedirectURL:  getEnv("WECHAT_REDIRECT_URL", ""),
		},
		WeChatMP: OAuthProviderConfig{
			ClientID:     getEnv("WECHAT_MP_APP_ID", ""),
			ClientSecret: getEnv("WECHAT_MP_APP_SECRET", ""),
			RedirectURL:  getEnv("WECHAT_MP_REDIRECT_URL", ""),
		},
		QQ: OAuthProviderConfig{
			ClientID:     getEnv("QQ_CLIENT_ID", ""),
			ClientSecret: getEnv("QQ_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("QQ_REDIRECT_URL", ""),
		},
		Weibo: OAuthProviderConfig{
			ClientID:     getEnv("WEIBO_CLIENT_ID", ""),
			ClientSecret: getEnv("WEIBO_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("WEIBO_REDIRECT_URL", ""),
		},
		Gitee: OAuthProviderConfig{
			ClientID:     getEnv("GITEE_CLIENT_ID", ""),
			ClientSecret: getEnv("GITEE_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("GITEE_REDIRECT_URL", ""),
		},
		GitCode: OAuthProviderConfig{
			ClientID:     getEnv("GITCODE_CLIENT_ID", ""),
			ClientSecret: getEnv("GITCODE_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("GITCODE_REDIRECT_URL", ""),
		},
		GitLab: OAuthProviderConfig{
			ClientID:     getEnv("GITLAB_CLIENT_ID", ""),
			ClientSecret: getEnv("GITLAB_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("GITLAB_REDIRECT_URL", ""),
		},
		Discord: OAuthProviderConfig{
			ClientID:     getEnv("DISCORD_CLIENT_ID", ""),
			ClientSecret: getEnv("DISCORD_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("DISCORD_REDIRECT_URL", ""),
		},
		Feishu: OAuthProviderConfig{
			ClientID:     getEnv("FEISHU_CLIENT_ID", ""),
			ClientSecret: getEnv("FEISHU_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("FEISHU_REDIRECT_URL", ""),
		},
		Microsoft: OAuthProviderConfig{
			ClientID:     getEnv("MICROSOFT_CLIENT_ID", ""),
			ClientSecret: getEnv("MICROSOFT_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("MICROSOFT_REDIRECT_URL", ""),
		},
		Facebook: OAuthProviderConfig{
			ClientID:     getEnv("FACEBOOK_CLIENT_ID", ""),
			ClientSecret: getEnv("FACEBOOK_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("FACEBOOK_REDIRECT_URL", ""),
		},
		Twitter: OAuthProviderConfig{
			ClientID:     getEnv("TWITTER_CLIENT_ID", ""),
			ClientSecret: getEnv("TWITTER_CLIENT_SECRET", ""),
			RedirectURL:  getEnv("TWITTER_REDIRECT_URL", ""),
		},
		Apple: AppleOAuthConfig{
			ClientID:       getEnv("APPLE_CLIENT_ID", ""),
			TeamID:         getEnv("APPLE_TEAM_ID", ""),
			KeyID:          getEnv("APPLE_KEY_ID", ""),
			PrivateKeyPath: getEnv("APPLE_PRIVATE_KEY_PATH", ""),
			RedirectURL:    getEnv("APPLE_REDIRECT_URL", ""),
		},
		SMTP: SMTPConfig{
			Host:     getEnv("SMTP_HOST", "smtp.gmail.com"),
			Port:     getEnv("SMTP_PORT", "587"),
			Username: getEnv("SMTP_USERNAME", ""),
			Password: getEnv("SMTP_PASSWORD", ""),
			From:     getEnv("SMTP_FROM", "noreply@example.com"),
			FromName: strings.TrimSpace(getEnv("SMTP_FROM_NAME", strings.TrimSpace(getEnv("SITE_NAME", "")))),
			HeloHost: strings.TrimSpace(getEnv("SMTP_HELO_HOST", "")),
			LogoURL:  strings.TrimSpace(getEnv("SMTP_LOGO_URL", "")),
		},
		SMS: SMSConfig{
			Provider:       getEnv("SMS_PROVIDER", "aliyun_sms"),
			AccessKey:      getEnv("SMS_ACCESS_KEY", ""),
			AccessSecret:   getEnv("SMS_ACCESS_SECRET", ""),
			SignName:       getEnv("SMS_SIGN_NAME", ""),
			TemplateCode:   getEnv("SMS_TEMPLATE_CODE", ""),
			TemplateParam:  strings.TrimSpace(getEnv("SMS_TEMPLATE_PARAM", "")),
			ExpireMinutes:  parseSMSExpireMinutes(getEnvInt("SMS_CODE_EXPIRE_MINUTES", 5)),
			PNVSSchemeName: strings.TrimSpace(getEnv("SMS_PNVS_SCHEME_NAME", "")),
		},
		Turnstile: TurnstileConfig{
			Mode:       strings.TrimSpace(getEnv("TURNSTILE_MODE", "off")),
			SiteKey:    strings.TrimSpace(getEnv("TURNSTILE_SITE_KEY", "")),
			SecretKey:  strings.TrimSpace(getEnv("TURNSTILE_SECRET_KEY", "")),
			Appearance: strings.TrimSpace(getEnv("TURNSTILE_APPEARANCE", "interaction-only")),
			Hostnames:  strings.TrimSpace(getEnv("TURNSTILE_HOSTNAMES", "")),
		},
		AppEnv: strings.ToLower(strings.TrimSpace(getEnv("APP_ENV", "production"))),
	}

	return cfg, nil
}

// parseSMSExpireMinutes 归一化短信验证码有效期（1~60 分钟），越界时回落至默认值 5 分钟。
func parseSMSExpireMinutes(v int) int {
	if v < 1 || v > 60 {
		return 5
	}
	return v
}

// loadOrGenerateRSAKey loads an RSA private key from the given PEM file.
// If the file does not exist, a new 2048-bit RSA key is generated, saved, and returned.
func loadOrGenerateRSAKey(path string) (*rsa.PrivateKey, error) {
	data, err := os.ReadFile(path)
	if err == nil {
		// File exists — parse it
		block, _ := pem.Decode(data)
		if block == nil {
			return nil, fmt.Errorf("failed to decode PEM block from %s", path)
		}
		key, err := x509.ParsePKCS1PrivateKey(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("parse RSA private key: %w", err)
		}
		return key, nil
	}

	if !os.IsNotExist(err) {
		return nil, fmt.Errorf("read RSA key file: %w", err)
	}

	// File doesn't exist — generate a new key
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return nil, fmt.Errorf("generate RSA key: %w", err)
	}

	// Ensure parent directory exists
	if dir := filepath.Dir(path); dir != "." {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return nil, fmt.Errorf("create directory for RSA key: %w", err)
		}
	}

	// Marshal and save the private key
	derBytes := x509.MarshalPKCS1PrivateKey(key)
	pemBlock := &pem.Block{Type: "RSA PRIVATE KEY", Bytes: derBytes}
	pemData := pem.EncodeToMemory(pemBlock)

	if err := os.WriteFile(path, pemData, 0600); err != nil {
		return nil, fmt.Errorf("write RSA key file: %w", err)
	}

	return key, nil
}

// computeKeyID produces a short key ID from the SHA-256 fingerprint of the
// DER-encoded public key (first 8 hex characters).
func computeKeyID(pub *rsa.PublicKey) string {
	derBytes, _ := x509.MarshalPKIXPublicKey(pub)
	hash := sha256.Sum256(derBytes)
	return hex.EncodeToString(hash[:4]) // first 8 hex chars
}

// loadRSAPublicKey 从 PEM 文件加载 RSA 公钥。
// 兼容三种格式：PKIX 公钥（PUBLIC KEY）、PKCS1 公钥（RSA PUBLIC KEY）、
// 以及 PKCS1 私钥（RSA PRIVATE KEY，取其公钥部分）。
func loadRSAPublicKey(path string) (*rsa.PublicKey, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read key file: %w", err)
	}
	block, _ := pem.Decode(data)
	if block == nil {
		return nil, fmt.Errorf("failed to decode PEM block from %s", path)
	}
	switch block.Type {
	case "PUBLIC KEY":
		pub, err := x509.ParsePKIXPublicKey(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("parse PKIX public key: %w", err)
		}
		rsaPub, ok := pub.(*rsa.PublicKey)
		if !ok {
			return nil, fmt.Errorf("key is not an RSA public key")
		}
		return rsaPub, nil
	case "RSA PUBLIC KEY":
		pub, err := x509.ParsePKCS1PublicKey(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("parse PKCS1 public key: %w", err)
		}
		return pub, nil
	case "RSA PRIVATE KEY":
		priv, err := x509.ParsePKCS1PrivateKey(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("parse PKCS1 private key: %w", err)
		}
		return &priv.PublicKey, nil
	default:
		return nil, fmt.Errorf("unsupported PEM block type %q", block.Type)
	}
}

// ServerHMACKey 基于服务端私密根密钥按用途派生 HMAC-SHA256 签名密钥，
// 严禁使用公开在 JWKS 中的 JWTKeyID 对服务端 Cookie 进行签名。
func (c *Config) ServerHMACKey(purpose string) []byte {
	var seed []byte
	if c != nil && len(c.EncryptionKey) > 0 {
		seed = c.EncryptionKey
	} else if c != nil && c.JWTPrivateKey != nil {
		sum := sha256.Sum256(x509.MarshalPKCS1PrivateKey(c.JWTPrivateKey))
		seed = sum[:]
	} else {
		return []byte("dev-fallback-hmac:" + purpose)
	}
	mac := hmac.New(sha256.New, seed)
	mac.Write([]byte("server-hmac:" + purpose))
	return mac.Sum(nil)
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func getEnvInt(key string, fallback int) int {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}
	var n int
	if _, err := fmt.Sscanf(v, "%d", &n); err != nil {
		return fallback
	}
	return n
}

func parseBoolEnv(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

func generateRandomPassword(length int) string {
	const charset = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*"
	b := make([]byte, length)
	for i := range b {
		num, _ := rand.Int(rand.Reader, big.NewInt(int64(len(charset))))
		b[i] = charset[num.Int64()]
	}
	return string(b)
}
