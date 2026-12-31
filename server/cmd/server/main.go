package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/crypto"
	"sso-server/internal/database"
	"sso-server/internal/handler"
	"sso-server/internal/middleware"
	"sso-server/internal/router"
	"sso-server/internal/service"

	"strconv"
	"strings"

	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func main() {
	// Load configuration (returns error if critical settings are missing)
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("Failed to load config: %v", err)
	}

	// Initialize database
	db, err := database.New(cfg.DatabasePath)
	if err != nil {
		log.Fatalf("Failed to initialize database: %v", err)
	}

	// Run database migrations (embedded SQL files)
	sqlDB, err := database.GetSQLDB(db)
	if err != nil {
		log.Fatalf("Failed to get sql.DB for migrations: %v", err)
	}
	version, err := database.RunMigrations(sqlDB)
	if err != nil {
		log.Fatalf("Failed to run database migrations: %v", err)
	}
	log.Printf("Database migrations applied successfully (version: %d)", version)

	// 旧单组小程序凭据字段 → application_miniapps 子表（幂等，跨库）
	if err := database.MigrateLegacyMiniAppCredentials(db); err != nil {
		log.Fatalf("Failed to migrate legacy miniapp credentials: %v", err)
	}

	// Create default admin user if not exists (uses password from env)
	createDefaultAdmin(db, cfg.AdminDefaultPassword, cfg.AdminDefaultEmail, cfg.AdminDefaultPhone)

	// Seed dynamic social configs
	seedSocialConfigs(db, cfg)

	// Seed system settings
	seedSystemSettings(db, cfg)

	// Upgrade rate_limit_general to at least 300 if it exists but is lower
	var currentSetting database.SystemSetting
	if err := db.Where("key = ?", "rate_limit_general").First(&currentSetting).Error; err == nil {
		val, _ := strconv.Atoi(currentSetting.Value)
		if val < 300 {
			currentSetting.Value = "300"
			currentSetting.UpdatedAt = time.Now()
			db.Save(&currentSetting)
			log.Printf("[RATE_LIMIT] Upgraded database setting 'rate_limit_general' to 300 (was %d) to mitigate frequent 429 errors", val)
		}
	}

	// Initialize IPService
	ipService := service.NewIPService("./data/ip2region/base_full_v4.xdb", "./data/ip2region/base_full_v6.xdb")

	// Initialize services
	authService := service.NewAuthService(db, cfg.SessionExpiry, ipService)
	tokenService := service.NewTokenService(db, cfg)
	// 会话因并发上限被淘汰时，同步触发精准 Back-channel Logout 与 refresh_token 吊销
	authService.SetOnSessionsRevoked(tokenService.TriggerBackchannelLogout)
	sessionService := service.NewSessionService(db, cfg.SessionExpiry)
	userService := service.NewUserService(db, ipService)
	oauthService := service.NewOAuthService(db)
	emailService := service.NewEmailService(db, cfg.SMTP)
	emailService.SetEncryptionKey(cfg.EncryptionKey)
	emailService.SetDefaultFrontendURL(cfg.FrontendURL)
	smsService := service.NewSMSService(db, cfg.SMS)
	smsService.SetEncryptionKey(cfg.EncryptionKey)
	passkeyService := service.NewPasskeyService(db)
	miniappService := service.NewMiniAppService(db, cfg)
	agentService := service.NewAgentService(db, cfg)
	aiopsService := service.NewAIOpsService(db, cfg)
	llmService := service.NewLLMService(db, cfg.EncryptionKey)
	paygateService := service.NewPayGateService(db, cfg)
	turnstileService := service.NewTurnstileService(db, cfg.Turnstile, cfg.FrontendURL, cfg.AppEnv == "development")
	turnstileService.SetEncryptionKey(cfg.EncryptionKey)

	// Initialize handlers
	authHandler := handler.NewAuthHandler(authService, tokenService, emailService, smsService, db, cfg)
	authHandler.SetTurnstileService(turnstileService)
	socialHandler := handler.NewSocialHandler(authService, tokenService, oauthService, db, cfg)
	userHandler := handler.NewUserHandler(userService, sessionService, emailService, smsService, authService, ipService, tokenService, db, cfg)
	oauthHandler := handler.NewOAuthHandler(oauthService, tokenService, authService, db, cfg)
	adminHandler := handler.NewAdminHandler(userService, oauthService, miniappService, db, cfg, ipService, tokenService, authService)
	adminHandler.SetSMSService(smsService)
	adminHandler.SetEmailService(emailService)
	passkeyHandler := handler.NewPasskeyHandler(passkeyService, authService, db, cfg)
	miniappHandler := handler.NewMiniappHandler(authService, tokenService, oauthService, userService, miniappService, db, cfg)
	verifyHandler := handler.NewVerifyHandler(db)
	docsHandler := handler.NewDocsHandler(db, cfg)
	agentHandler := handler.NewAgentHandler(agentService, oauthService, tokenService, authService, emailService, smsService, db, cfg)
	aiHandler := handler.NewAIHandler(aiopsService, llmService, userService, tokenService, db, cfg)
	paygateHandler := handler.NewPayGateHandler(paygateService)

	// 让 OAuth Token 端点能分发 device_code 与 client_credentials grant
	oauthHandler.SetAgentHandler(agentHandler)

	// Initialize auth middleware
	authMW := middleware.NewAuthMiddleware(authService, tokenService, db)

	// 设置可信代理白名单、专用源 IP 头及动态边缘代理跳数：仅白名单内直连对端才允许采信转发头，
	// 防止伪造头绕过 IP 限流与审计定位。
	middleware.SetTrustedProxies(cfg.TrustedProxies)
	middleware.SetTrustedIPHeaders(cfg.TrustedIPHeaders)
	middleware.SetTrustedProxyHops(cfg.TrustedProxyHops)
	if len(cfg.TrustedProxies) > 0 {
		log.Printf("已启用可信代理白名单（%d 条 CIDR）: %s", len(cfg.TrustedProxies), strings.Join(cfg.TrustedProxies, ", "))
		if len(cfg.TrustedIPHeaders) > 0 {
			log.Printf("已启用可信真实 IP 请求头（按优先级）: %s", strings.Join(cfg.TrustedIPHeaders, ", "))
		}
		if cfg.TrustedProxyHops > 0 {
			log.Printf("已启用动态边缘代理跳数剥离: %d 跳", cfg.TrustedProxyHops)
		}
	} else {
		log.Println("未配置 TRUSTED_PROXIES，客户端源 IP 将一律采用直连 TCP RemoteAddr")
	}

	// Initialize API signature manager
	sigManager := middleware.NewSignatureManager(cfg.SignKey, 60, 120)

	// Setup router
	r := router.New(
		authHandler,
		socialHandler,
		userHandler,
		oauthHandler,
		adminHandler,
		passkeyHandler,
		miniappHandler,
		verifyHandler,
		docsHandler,
		agentHandler,
		aiHandler,
		paygateHandler,
		authMW,
		sigManager,
		func() string { return database.GetSetting(db, "frontend_url", cfg.FrontendURL) },
		func() []string {
			var list []string
			// 1. 从配置中读取手动指定的跨域来源
			val := database.GetSetting(db, "additional_cors_origins", "")
			if val == "" {
				list = append(list, cfg.AdditionalCORSOrigins...)
			} else {
				for _, o := range strings.Split(val, ",") {
					o = strings.TrimSpace(o)
					if o != "" {
						list = append(list, o)
					}
				}
			}
			// 2. 自动添加所有注册应用的 HomepageURL 作为允许的跨域来源
			var apps []database.Application
			if err := db.Select("homepage_url").Where("homepage_url != ''").Find(&apps).Error; err == nil {
				for _, app := range apps {
					if u, err := url.Parse(app.HomepageURL); err == nil && u.Scheme != "" && u.Host != "" {
						origin := u.Scheme + "://" + u.Host
						list = append(list, origin)
					}
				}
			}
			return list
		},
		func() int { return database.GetSettingInt(db, "rate_limit_auth", cfg.RateLimitAuth) },
		func() int { return database.GetSettingInt(db, "rate_limit_code", cfg.RateLimitCode) },
		func() int { return database.GetSettingInt(db, "rate_limit_general", cfg.RateLimitGeneral) },
	)

	// Start session cleanup and account cancellation cleanup goroutine
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	cleanupService := service.NewCleanupService(db, sessionService)
	cleanupService.SetAgentService(agentService)
	go func() {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("[CLEANUP] 后台清理协程异常恢复: %v", rec)
			}
		}()
		// 启动后异步跑首轮清理（避免频繁重启实例长期不清理）
		runCleanupSafely := func() {
			defer func() {
				if rec := recover(); rec != nil {
					log.Printf("[CLEANUP] 单轮清理异常: %v", rec)
				}
			}()
			cleanupService.RunWithContext(ctx)
		}
		runCleanupSafely()

		ticker := time.NewTicker(1 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runCleanupSafely()
			}
		}
	}()

	// Start HTTP server
	addr := net.JoinHostPort(cfg.ServerHost, cfg.ServerPort)
	server := &http.Server{
		Addr:              addr,
		Handler:           r,
		ReadHeaderTimeout: 15 * time.Second,
		// 收紧读写超时，防止慢速连接长期占用资源；
		// 大文件上传端点（xdb ~512MB）在 handler 内通过 ResponseController 单独放宽。
		ReadTimeout:  120 * time.Second,
		WriteTimeout: 120 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	// Graceful shutdown
	go func() {
		sigChan := make(chan os.Signal, 1)
		signal.Notify(sigChan, syscall.SIGINT, syscall.SIGTERM)
		<-sigChan

		log.Println("Shutting down server...")
		cancel() // Stop cleanup goroutine
		if sigManager != nil {
			sigManager.Close()
		}

		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer shutdownCancel()

		if err := server.Shutdown(shutdownCtx); err != nil {
			log.Printf("Server shutdown error: %v", err)
		}
	}()

	log.Printf("SSO Server starting on %s", addr)
	log.Printf("Frontend URL: %s", cfg.FrontendURL)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("Server error: %v", err)
	}

	log.Println("Server stopped gracefully")
}

func createDefaultAdmin(db *gorm.DB, adminPassword, adminEmail, adminPhone string) {
	var admin database.User
	err := db.Where("username = ?", "admin").First(&admin).Error
	if err == nil {
		log.Printf("Admin user already exists: %s (%s)", admin.Username, admin.Email)
		return
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		log.Printf("Warning: Failed to check for admin user: %v", err)
		return
	}

	// Create default admin using password from env var
	passwordHash, err := bcrypt.GenerateFromPassword([]byte(adminPassword), bcrypt.DefaultCost)
	if err != nil {
		log.Printf("Warning: Failed to hash admin password: %v", err)
		return
	}

	now := time.Now()
	admin = database.User{
		ID:            uuid.New().String(),
		Email:         adminEmail,
		Username:      "admin",
		PasswordHash:  string(passwordHash),
		DisplayName:   "Administrator",
		Role:          "admin",
		IsActive:      true,
		EmailVerified: true,
		EmailBoundAt:  &now,
	}

	if adminPhone != "" {
		admin.Phone = adminPhone
		admin.PhoneVerified = true
		admin.PhoneBoundAt = &now
	}

	if err := db.Create(&admin).Error; err != nil {
		log.Printf("Warning: Failed to create admin user: %v", err)
		return
	}

	log.Printf("Default admin user created: %s", adminEmail)
	log.Printf("IMPORTANT: Change the default admin password after first login!")
}

func seedSocialConfigs(db *gorm.DB, cfg *config.Config) {
	providers := []string{"github", "google", "wechat", "wechat_mp", "qq", "weibo", "gitee", "gitcode", "apple", "gitlab", "discord", "feishu", "microsoft", "facebook", "twitter"}
	now := time.Now()
	for _, p := range providers {
		var count int64
		db.Model(&database.SocialConfig{}).Where("provider = ?", p).Count(&count)
		if count == 0 {
			var clientID, clientSecret, redirectURL string
			var teamID, keyID, privateKeyPath string
			var isActive bool

			// Load initial values from env/cfg if present
			switch p {
			case "github":
				clientID = cfg.GitHub.ClientID
				clientSecret = cfg.GitHub.ClientSecret
				redirectURL = cfg.GitHub.RedirectURL
			case "google":
				clientID = cfg.Google.ClientID
				clientSecret = cfg.Google.ClientSecret
				redirectURL = cfg.Google.RedirectURL
			case "wechat":
				clientID = cfg.WeChat.ClientID
				clientSecret = cfg.WeChat.ClientSecret
				redirectURL = cfg.WeChat.RedirectURL
			case "wechat_mp":
				clientID = cfg.WeChatMP.ClientID
				clientSecret = cfg.WeChatMP.ClientSecret
				redirectURL = cfg.WeChatMP.RedirectURL
			case "qq":
				clientID = cfg.QQ.ClientID
				clientSecret = cfg.QQ.ClientSecret
				redirectURL = cfg.QQ.RedirectURL
			case "weibo":
				clientID = cfg.Weibo.ClientID
				clientSecret = cfg.Weibo.ClientSecret
				redirectURL = cfg.Weibo.RedirectURL
			case "gitee":
				clientID = cfg.Gitee.ClientID
				clientSecret = cfg.Gitee.ClientSecret
				redirectURL = cfg.Gitee.RedirectURL
			case "gitcode":
				clientID = cfg.GitCode.ClientID
				clientSecret = cfg.GitCode.ClientSecret
				redirectURL = cfg.GitCode.RedirectURL
			case "gitlab":
				clientID = cfg.GitLab.ClientID
				clientSecret = cfg.GitLab.ClientSecret
				redirectURL = cfg.GitLab.RedirectURL
			case "discord":
				clientID = cfg.Discord.ClientID
				clientSecret = cfg.Discord.ClientSecret
				redirectURL = cfg.Discord.RedirectURL
			case "feishu":
				clientID = cfg.Feishu.ClientID
				clientSecret = cfg.Feishu.ClientSecret
				redirectURL = cfg.Feishu.RedirectURL
			case "microsoft":
				clientID = cfg.Microsoft.ClientID
				clientSecret = cfg.Microsoft.ClientSecret
				redirectURL = cfg.Microsoft.RedirectURL
			case "facebook":
				clientID = cfg.Facebook.ClientID
				clientSecret = cfg.Facebook.ClientSecret
				redirectURL = cfg.Facebook.RedirectURL
			case "twitter":
				clientID = cfg.Twitter.ClientID
				clientSecret = cfg.Twitter.ClientSecret
				redirectURL = cfg.Twitter.RedirectURL
			case "apple":
				clientID = cfg.Apple.ClientID
				teamID = cfg.Apple.TeamID
				keyID = cfg.Apple.KeyID
				privateKeyPath = cfg.Apple.PrivateKeyPath
				redirectURL = cfg.Apple.RedirectURL
			}

			if clientID != "" {
				isActive = true
			}

			sc := database.SocialConfig{
				Provider:       p,
				ClientID:       clientID,
				ClientSecret:   service.EncryptSecretWithKey(cfg.EncryptionKey, clientSecret),
				RedirectURL:    redirectURL,
				TeamID:         teamID,
				KeyID:          keyID,
				PrivateKeyPath: privateKeyPath,
				IsActive:       isActive,
				UpdatedAt:      now,
			}
			if err := db.Create(&sc).Error; err != nil {
				log.Printf("Warning: Failed to seed social config for %s: %v", p, err)
			} else {
				log.Printf("Seeded social config for %s (active: %v)", p, isActive)
			}
		}
	}
}

func seedSystemSetting(db *gorm.DB, key, defaultValue string) {
	var count int64
	db.Model(&database.SystemSetting{}).Where("key = ?", key).Count(&count)
	if count == 0 {
		setting := database.SystemSetting{
			Key:       key,
			Value:     defaultValue,
			UpdatedAt: time.Now(),
		}
		if err := db.Create(&setting).Error; err != nil {
			log.Printf("Warning: Failed to seed default %s setting: %v", key, err)
		} else {
			log.Printf("Default %s setting seeded: %s", key, defaultValue)
		}
	}
}

func seedSystemSettings(db *gorm.DB, cfg *config.Config) {
	seedSystemSetting(db, "session_expiry", cfg.SessionExpiry.String())

	// dynamic settings presets
	seedSystemSetting(db, "frontend_url", cfg.FrontendURL)
	seedSystemSetting(db, "additional_cors_origins", strings.Join(cfg.AdditionalCORSOrigins, ","))
	seedSystemSetting(db, "jwt_expiry", cfg.JWTExpiry.String())
	seedSystemSetting(db, "rate_limit_auth", strconv.Itoa(cfg.RateLimitAuth))
	seedSystemSetting(db, "rate_limit_code", strconv.Itoa(cfg.RateLimitCode))
	seedSystemSetting(db, "rate_limit_general", strconv.Itoa(cfg.RateLimitGeneral))

	// SMTP presets
	seedSystemSetting(db, "smtp_host", cfg.SMTP.Host)
	seedSystemSetting(db, "smtp_port", cfg.SMTP.Port)
	seedSystemSetting(db, "smtp_username", cfg.SMTP.Username)
	if len(cfg.EncryptionKey) > 0 {
		if cfg.SMTP.Password != "" {
			encrypted, err := crypto.Encrypt(cfg.SMTP.Password, cfg.EncryptionKey)
			if err == nil {
				seedSystemSetting(db, "smtp_password", "ENC:"+encrypted)
			} else {
				log.Printf("⚠️  加密 SMTP 密码失败: %v", err)
				seedSystemSetting(db, "smtp_password", cfg.SMTP.Password)
			}
		} else {
			seedSystemSetting(db, "smtp_password", cfg.SMTP.Password)
		}
	} else {
		seedSystemSetting(db, "smtp_password", cfg.SMTP.Password)
	}
	seedSystemSetting(db, "smtp_from", cfg.SMTP.From)
	if cfg.SMTP.FromName != "" {
		seedSystemSetting(db, "smtp_from_name", cfg.SMTP.FromName)
	}
	if cfg.SMTP.HeloHost != "" {
		seedSystemSetting(db, "smtp_helo_host", cfg.SMTP.HeloHost)
	}

	// SMS presets
	seedSystemSetting(db, "sms_provider", cfg.SMS.Provider)
	seedSystemSetting(db, "sms_access_key", cfg.SMS.AccessKey)
	if len(cfg.EncryptionKey) > 0 {
		if cfg.SMS.AccessSecret != "" {
			encrypted, err := crypto.Encrypt(cfg.SMS.AccessSecret, cfg.EncryptionKey)
			if err == nil {
				seedSystemSetting(db, "sms_access_secret", "ENC:"+encrypted)
			} else {
				log.Printf("⚠️  加密 SMS 密钥失败: %v", err)
				seedSystemSetting(db, "sms_access_secret", cfg.SMS.AccessSecret)
			}
		} else {
			seedSystemSetting(db, "sms_access_secret", cfg.SMS.AccessSecret)
		}
	} else {
		seedSystemSetting(db, "sms_access_secret", cfg.SMS.AccessSecret)
	}
	seedSystemSetting(db, "sms_sign_name", cfg.SMS.SignName)
	seedSystemSetting(db, "sms_template_code", cfg.SMS.TemplateCode)
	seedSystemSetting(db, service.SettingSMSTemplateParam, cfg.SMS.TemplateParam)
	seedSystemSetting(db, service.SettingSMSExpireMinutes, strconv.Itoa(cfg.SMS.ExpireMinutes))
	seedSystemSetting(db, service.SettingSMSPNVSSchemeName, cfg.SMS.PNVSSchemeName)

	// Lockout policy presets
	seedSystemSetting(db, "max_failed_attempts", "5")
	seedSystemSetting(db, "lockout_duration_minutes", "15")

	// 2FA presets
	seedSystemSetting(db, "force_2fa_all", "false")
	seedSystemSetting(db, "force_2fa_admin", "false")

	// RFC 7591 动态客户端注册：默认关闭，防止开放式注册端点被滥用刷客户端
	seedSystemSetting(db, "allow_dynamic_registration", "false")

	// AI 运维助手 LLM 配置（API Key 在管理端以 ENC: 密文保存，这里只种默认端点）
	seedSystemSetting(db, service.SettingLLMEnabled, "false")
	seedSystemSetting(db, service.SettingLLMBaseURL, "https://api.openai.com/v1")
	seedSystemSetting(db, service.SettingLLMModel, "")

	// Cloudflare Turnstile 人机安全验证默认配置（密钥在管理端以 ENC: 密文保存）
	seedSystemSetting(db, service.SettingTurnstileMode, cfg.Turnstile.Mode)
	seedSystemSetting(db, service.SettingTurnstileSiteKey, cfg.Turnstile.SiteKey)
	if cfg.Turnstile.SecretKey != "" && len(cfg.EncryptionKey) > 0 {
		seedSystemSetting(db, service.SettingTurnstileSecretKey, service.EncryptSecretWithKey(cfg.EncryptionKey, cfg.Turnstile.SecretKey))
	} else {
		seedSystemSetting(db, service.SettingTurnstileSecretKey, cfg.Turnstile.SecretKey)
	}
	seedSystemSetting(db, service.SettingTurnstileAppearance, cfg.Turnstile.Appearance)
	seedSystemSetting(db, service.SettingTurnstileHostnames, cfg.Turnstile.Hostnames)
}
