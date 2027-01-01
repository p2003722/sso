package router

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"sso-server/internal/handler"
	"sso-server/internal/middleware"

	"github.com/go-chi/chi/v5"
)

// noDirListingFS 包装 http.FileSystem，禁止 /uploads/ 返回目录文件列表。
type noDirListingFS struct {
	fs http.FileSystem
}

func (n noDirListingFS) Open(name string) (http.File, error) {
	f, err := n.fs.Open(name)
	if err != nil {
		return nil, err
	}
	stat, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	if stat.IsDir() {
		_ = f.Close()
		return nil, os.ErrNotExist
	}
	return f, nil
}

// resolveUploadsDir 基于 DATABASE_PATH 计算上传目录，保持 router.New 签名兼容。
func resolveUploadsDir() string {
	dbPath := strings.TrimSpace(os.Getenv("DATABASE_PATH"))
	if dbPath == "" || dbPath == ":memory:" || strings.Contains(dbPath, "mode=memory") {
		return "./data/uploads"
	}
	dir := filepath.Dir(dbPath)
	if dir == "" || dir == "." {
		return "./data/uploads"
	}
	return filepath.Join(dir, "uploads")
}

// New creates and configures the Chi router with all routes and middleware.
func New(
	authHandler *handler.AuthHandler,
	socialHandler *handler.SocialHandler,
	userHandler *handler.UserHandler,
	oauthHandler *handler.OAuthHandler,
	adminHandler *handler.AdminHandler,
	passkeyHandler *handler.PasskeyHandler,
	miniappHandler *handler.MiniappHandler,
	verifyHandler *handler.VerifyHandler,
	docsHandler *handler.DocsHandler,
	agentHandler *handler.AgentHandler,
	aiHandler *handler.AIHandler,
	paygateHandler *handler.PayGateHandler,
	authMiddleware *middleware.AuthMiddleware,
	sigManager *middleware.SignatureManager,
	frontendURLFunc func() string,
	additionalOriginsFunc func() []string,
	thirdPartyAppOriginsFunc func() []string,
	rateLimitAuth func() int,
	rateLimitCode func() int,
	rateLimitGeneral func() int,
) *chi.Mux {
	r := chi.NewRouter()
	isDev := os.Getenv("APP_ENV") == "development"

	// Global middleware（RequestID 最外层：panic 日志也能携带请求 ID）
	metricsCollector := handler.NewMetricsCollector(nil)
	if adminHandler != nil {
		metricsCollector = adminHandler.MetricsCollector()
	}
	r.Use(middleware.RequestID)
	r.Use(middleware.Recoverer)
	r.Use(metricsCollector.Middleware)
	r.Use(middleware.Logger)
	r.Use(middleware.SecurityHeaders)
	r.Use(middleware.CORSMiddleware(frontendURLFunc, additionalOriginsFunc, thirdPartyAppOriginsFunc, isDev))
	// 先按路径施加请求体上限，再进入验签读取 Body，避免超大报文 OOM
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") && r.Body != nil {
				switch r.URL.Path {
				case "/api/user/upload-avatar",
					"/api/admin/apps/upload-logo":
					r.Body = http.MaxBytesReader(w, r.Body, 4<<20)
				case "/api/admin/ip2region/upload":
					r.Body = http.MaxBytesReader(w, r.Body, 512<<20)
				case "/api/auth/register",
					"/api/social/bind-new":
					r.Body = http.MaxBytesReader(w, r.Body, 3<<20)
				default:
					r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
				}
			}
			next.ServeHTTP(w, r)
		})
	})
	if sigManager != nil {
		r.Use(sigManager.Middleware)
	}

	// Rate limiters (configurable via env)
	authRateLimiter := middleware.NewRateLimiter(rateLimitAuth, 1*time.Minute)
	codeRateLimiter := middleware.NewRateLimiter(rateLimitCode, 1*time.Minute)
	generalRateLimiter := middleware.NewRateLimiter(rateLimitGeneral, 1*time.Minute)
	lookupRateLimiter := middleware.NewRateLimiter(func() int { return 60 }, 1*time.Minute)
	middleware.SetAdditionalCORSOriginsFunc(additionalOriginsFunc)
	cookieCSRFJSON := middleware.CookieCSRFGuard(frontendURLFunc, true)
	cookieCSRFUpload := middleware.CookieCSRFGuard(frontendURLFunc, false)

	// Health check（委托给 adminHandler 执行带 2 秒超时的真实数据库探活）
	r.Get("/health", func(w http.ResponseWriter, r *http.Request) {
		if adminHandler != nil {
			adminHandler.Health(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"status":"ok"}`))
	})

	// Prometheus 可观测性指标（受 METRICS_TOKEN 或内网回环限制保护）
	r.Get("/metrics", metricsCollector.ServeHTTP)

	// AI & Developer Documentation (LLM-friendly, unauthenticated)
	r.Get("/llms.txt", docsHandler.HandleAIDocs)

	// WeChat & third-party domain verification files (e.g. GET /MP_verify_xxxx.txt)
	r.Get("/{filename:[a-zA-Z0-9_-]+\\.txt}", verifyHandler.HandleVerifyFile)

	// OIDC Discovery (item 17), OAuth 2.0 Authorization Server Metadata (RFC 8414) & Mobile App Links
	r.Get("/.well-known/openid-configuration", oauthHandler.OIDCDiscovery)
	r.Get("/.well-known/oauth-authorization-server", oauthHandler.OIDCDiscovery)
	r.Get("/.well-known/jwks.json", oauthHandler.JWKSEndpoint)
	r.Get("/.well-known/assetlinks.json", verifyHandler.HandleAssetLinks)
	r.Get("/.well-known/apple-app-site-association", verifyHandler.HandleAppleAppSiteAssociation)
	r.Get("/apple-app-site-association", verifyHandler.HandleAppleAppSiteAssociation)

	// Serve static files from the uploads directory with security headers
	r.Route("/uploads", func(r chi.Router) {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("X-Content-Type-Options", "nosniff")
				w.Header().Set("Content-Security-Policy", "default-src 'none'")
				w.Header().Set("X-Frame-Options", "DENY")
				next.ServeHTTP(w, r)
			})
		})
		r.Handle("/*", http.StripPrefix("/uploads/", http.FileServer(noDirListingFS{fs: http.Dir(resolveUploadsDir())})))
	})

	r.Route("/api", func(r chi.Router) {
		r.Use(generalRateLimiter.Limit)

		// 公开只读品牌配置（DB 系统设置热生效 > .env 兜底）与门户临时签名票据
		r.Get("/public/branding", adminHandler.GetPublicBranding)
		r.Get("/public/web-ticket", adminHandler.GetPublicWebTicket)

		// 首次启动可视化初始化向导（库内无用户时启用，反代访问需携带一次性 setup_token）
		r.Get("/setup/status", adminHandler.GetSetupStatus)
		r.With(authRateLimiter.Limit).Post("/setup/init", adminHandler.InitSetup)

		// Auth routes (public)
		r.Route("/auth", func(r chi.Router) {
			r.With(authRateLimiter.Limit).Post("/register", authHandler.Register)
			r.With(authRateLimiter.Limit).Post("/identify", authHandler.Identify)
			r.With(authRateLimiter.Limit).Post("/login", authHandler.Login)
			r.With(authRateLimiter.Limit).Post("/login/code", authHandler.LoginWithCode)
			r.With(codeRateLimiter.Limit, authMiddleware.OptionalAuth).Post("/send-code", authHandler.SendCode)
			r.Get("/captcha-config", authHandler.GetCaptchaConfig)
			r.With(lookupRateLimiter.Limit).Get("/check-username", authHandler.CheckUsername)
			r.With(lookupRateLimiter.Limit).Get("/check-email", authHandler.CheckEmail)
			r.With(authRateLimiter.Limit).Post("/recover-account", authHandler.RecoverAccount)
			r.With(authRateLimiter.Limit).Post("/miniapp/exchange", socialHandler.MiniAppExchange)

			r.Route("/passkey", func(r chi.Router) {
				r.With(authRateLimiter.Limit).Post("/login/init", passkeyHandler.LoginInit)
				r.With(authRateLimiter.Limit).Post("/login/confirm", passkeyHandler.LoginConfirm)
			})

			// Password reset (item 11)
			r.With(codeRateLimiter.Limit).Post("/forgot-password", authHandler.ForgotPassword)
			r.Route("/forgot-password", func(r chi.Router) {
				r.With(authRateLimiter.Limit).Post("/init", authHandler.InitForgotPassword)
				r.With(codeRateLimiter.Limit).Post("/send-code", authHandler.SendForgotPasswordCode)
				r.With(authRateLimiter.Limit).Post("/verify", authHandler.VerifyForgotPasswordCode)
			})
			r.With(authRateLimiter.Limit).Post("/reset-password", authHandler.ResetPassword)
			r.With(authRateLimiter.Limit).Post("/reset-password/code", authHandler.ResetPasswordWithCode)

			// 跨端链接授权登录（Login Relay）
			r.Route("/relay", func(r chi.Router) {
				r.With(authRateLimiter.Limit).Post("/create", authHandler.CreateLoginRelay)
				r.Post("/poll", authHandler.PollLoginRelay)
				r.With(authRateLimiter.Limit).Post("/consume", authHandler.ConsumeLoginRelay)
				r.With(authMiddleware.OptionalAuth).Get("/{id}", authHandler.GetLoginRelay)
				r.With(authMiddleware.Authenticate).Post("/{id}/prepare", authHandler.PrepareLoginRelay)
				r.With(authRateLimiter.Limit, authMiddleware.OptionalAuth).Post("/{id}/approve", authHandler.ApproveLoginRelay)
				r.With(authRateLimiter.Limit, authMiddleware.OptionalAuth).Post("/{id}/deny", authHandler.DenyLoginRelay)
			})

			// 2FA endpoints
			r.Route("/2fa", func(r chi.Router) {
				r.Use(authMiddleware.OptionalAuth)
				r.With(authRateLimiter.Limit).Post("/verify", authHandler.Verify2FA)
				r.Post("/setup-init", authHandler.Init2FASetup)
				r.Post("/setup-confirm", authHandler.Confirm2FASetup)
				r.Post("/setup-confirm/phone", authHandler.ConfirmPhone2FASetup)
				r.Post("/setup-confirm/email", authHandler.ConfirmEmail2FASetup)
				r.Get("/methods", authHandler.Get2FAMethods)
				r.With(codeRateLimiter.Limit).Post("/send-code", authHandler.Send2FACode)
				r.Post("/enable", authHandler.Enable2FA)
				r.With(authRateLimiter.Limit).Post("/passkey/init", passkeyHandler.Login2FAInit)
				r.With(authRateLimiter.Limit).Post("/passkey/confirm", passkeyHandler.Login2FAConfirm)
			})

			r.With(authMiddleware.OptionalAuth).Get("/logout", authHandler.Logout)
			r.With(authMiddleware.OptionalAuth).Post("/logout", authHandler.Logout)

			// 多账号槽位查询、切换与退出（基于 HttpOnly 签名 sso_accounts Cookie）
			r.With(authMiddleware.OptionalAuth).Get("/accounts", authHandler.ListAccounts)
			r.With(authRateLimiter.Limit, authMiddleware.OptionalAuth).Post("/accounts/switch", authHandler.SwitchAccount)
			r.With(authRateLimiter.Limit, authMiddleware.OptionalAuth).Post("/accounts/logout-one", authHandler.LogoutAccount)
			r.With(authRateLimiter.Limit, authMiddleware.OptionalAuth).Post("/accounts/logout-all", authHandler.LogoutAllAccounts)

			// These require authentication
			r.Group(func(r chi.Router) {
				r.Use(authMiddleware.Authenticate)
				r.Get("/me", authHandler.Me)
				r.With(authMiddleware.FirstPartyOnly).Post("/2fa/disable", authHandler.Disable2FA)
				r.With(authMiddleware.FirstPartyOnly).Post("/passkey/register/init", passkeyHandler.RegisterInit)
				r.With(authMiddleware.FirstPartyOnly).Post("/passkey/register/confirm", passkeyHandler.RegisterConfirm)
			})
		})

		// Social login routes (public)
		r.Route("/social", func(r chi.Router) {
			r.Get("/providers", socialHandler.GetProviders)
			r.Get("/temp-info", socialHandler.GetTempInfo)
			r.Get("/wechat-oa-relay", socialHandler.WeChatOARelay)
			r.With(authRateLimiter.Limit).Post("/bind-exist", socialHandler.BindExist)
			r.With(authRateLimiter.Limit).Post("/bind-exist/passkey/confirm", passkeyHandler.BindSocialConfirm)
			r.With(authRateLimiter.Limit).Post("/bind-new", socialHandler.BindNew)
			r.Route("/{provider}", func(r chi.Router) {
				r.Get("/authorize", socialHandler.Authorize)
				r.Get("/callback", socialHandler.Callback)
				r.Post("/callback", socialHandler.Callback)

				// Link account requires authentication
				r.With(authMiddleware.Authenticate).Get("/link", socialHandler.LinkAccount)
			})
		})

		// 小程序 / 原生 App 端点：全部以 Bearer Access Token 为凭证，不依赖 Cookie 与设备指纹。
		r.Route("/miniapp", func(r chi.Router) {
			// 服务端代为执行 jscode2session，小程序端无需自建后端、也不接触 AppSecret。
			r.With(authRateLimiter.Limit).Post("/login", miniappHandler.Login)

			r.Group(func(r chi.Router) {
				r.Use(authMiddleware.Authenticate)
				// 微信 getPhoneNumber 动态 code 换手机号并绑定。
				r.With(authRateLimiter.Limit).Post("/phone-bind", miniappHandler.BindPhoneNumber)
			})
		})

		// Documentation routes (public, unauthenticated for AI and developers)
		r.Route("/docs", func(r chi.Router) {
			r.Get("/ai", docsHandler.HandleAIDocs)
			r.Get("/integration", docsHandler.HandleAIDocs)
		})

		r.Route("/user", func(r chi.Router) {
			r.Use(authMiddleware.Authenticate)
			r.Get("/profile", userHandler.GetProfile)
			r.Put("/profile", userHandler.UpdateProfile)
			r.With(cookieCSRFUpload).Post("/upload-avatar", userHandler.UploadAvatar)
			r.Get("/sessions", userHandler.GetSessions)

			// 高危账户变更、隐私查询与凭证操作：仅允许第一方门户会话/JWT，拒绝第三方 OAuth 应用及 Agent 令牌
			r.Group(func(r chi.Router) {
				r.Use(authMiddleware.FirstPartyOnly)
				r.Get("/logs", userHandler.GetAuditLogs)
				r.Get("/orders/status", paygateHandler.GetOrderServiceStatus)
				r.Get("/orders", paygateHandler.ListOrders)
				r.Get("/orders/{orderNo}", paygateHandler.GetOrderDetail)
				r.Get("/agent-delegations", agentHandler.ListMyDelegations)
				r.Get("/passkeys", passkeyHandler.ListPasskeys)
				r.Get("/consents", userHandler.GetConsents)
				r.Get("/identities", userHandler.GetIdentities)
				r.Put("/profile/2fa-mode", userHandler.UpdateTwoFactorMode)
				r.Delete("/consents/{id}", userHandler.RevokeConsent)
				r.Delete("/identities/{id}", userHandler.UnlinkIdentity)
				r.Delete("/sessions/apps/{clientId}", userHandler.RevokeAppSessions)
				r.Delete("/sessions/{id}", userHandler.RevokeSession)
				r.Post("/sessions/revoke-others", userHandler.RevokeOtherSessions) // item 15
				r.Post("/bind-email", userHandler.BindEmail)
				r.With(authRateLimiter.Limit).Post("/security/verify", userHandler.VerifySecurityIdentity)
				r.Delete("/unbind-email", userHandler.UnbindEmail)
				r.Post("/bind-phone", userHandler.BindPhone)
				r.Delete("/unbind-phone", userHandler.UnbindPhone)
				r.Delete("/unbind-totp", userHandler.UnbindTOTP)
				r.Post("/password", userHandler.UpdatePassword)
				r.Post("/cancel-account", userHandler.CancelAccount)
				r.Delete("/passkeys/{id}", passkeyHandler.DeletePasskey)
				r.Post("/passkey/verify/init", passkeyHandler.VerifyInit)
				r.Post("/passkey/verify/confirm", passkeyHandler.VerifyConfirm)
			})
		})

		// OAuth 2.0 endpoints
		r.Route("/oauth", func(r chi.Router) {
			r.With(authMiddleware.OptionalAuth).Get("/authorize", oauthHandler.Authorize)
			r.Post("/token", oauthHandler.Token)
			r.Post("/token/revoke", oauthHandler.RevokeToken)
			r.Post("/introspect", oauthHandler.TokenIntrospection) // item 16
			r.With(authMiddleware.Authenticate).Get("/userinfo", oauthHandler.UserInfoEndpoint)

			// Device Authorization Grant (RFC 8628) —— 供无浏览器的 AI Agent / CLI / IoT 换取用户令牌
			r.With(authRateLimiter.Limit).Post("/device_authorization", agentHandler.DeviceAuthorize)
			r.With(lookupRateLimiter.Limit).Get("/device/verify", agentHandler.DeviceVerifyInfo)
			r.Group(func(r chi.Router) {
				r.Use(authMiddleware.Authenticate)
				r.Use(authMiddleware.FirstPartyOnly)
				r.Use(cookieCSRFJSON)
				r.Post("/device/approve", agentHandler.DeviceApprove)
				r.Post("/device/deny", agentHandler.DeviceDeny)
			})

			// Dynamic Client Registration (RFC 7591) —— 默认关闭，开启后供 MCP 客户端/自助 Agent 注册
			// 无需登录（开放注册语义），但用 authRateLimiter 限流防刷
			r.With(authRateLimiter.Limit).Post("/register", oauthHandler.RegisterClient)

			// Consent flow endpoints (OptionalAuth to support miniapp consent_token)
			r.Group(func(r chi.Router) {
				r.Use(authMiddleware.OptionalAuth)
				r.Use(cookieCSRFUpload)
				r.Get("/consent", oauthHandler.GetConsentInfo)
				r.Post("/consent/approve", oauthHandler.ApproveConsent)
				r.Post("/consent/deny", oauthHandler.DenyConsent)
			})
		})

		// Agent 委托授权（Phase C）—— Agent 代人操作前的实时人工确认
		r.Route("/agent-auth", func(r chi.Router) {
			// Agent 用 client 凭证发起委托 / 轮询领取委托令牌
			r.With(authRateLimiter.Limit).Post("/request", agentHandler.CreateDelegation)
			r.With(authRateLimiter.Limit).Post("/poll", agentHandler.PollDelegation)
			// 目标用户确认 / 拒绝（需登录）
			r.Group(func(r chi.Router) {
				r.Use(authMiddleware.Authenticate)
				r.Use(authMiddleware.FirstPartyOnly)
				r.Use(cookieCSRFJSON)
				r.With(codeRateLimiter.Limit).Post("/confirm", agentHandler.ConfirmDelegation)
				r.Post("/deny", agentHandler.DenyDelegation)
			})
		})

		// Admin routes (authenticated + admin only)
		r.Route("/admin", func(r chi.Router) {
			r.Use(authMiddleware.Authenticate)
			r.Use(authMiddleware.AdminOnly)

			r.Get("/users", adminHandler.ListUsers)
			r.Put("/users/{id}/status", adminHandler.SetUserStatus)
			r.Put("/users/{id}", adminHandler.UpdateUser)
			r.Delete("/users/{id}", adminHandler.DeleteUser)
			r.Get("/apps", adminHandler.ListApps)
			r.Post("/apps", adminHandler.CreateApp)
			r.With(cookieCSRFUpload).Post("/apps/upload-logo", adminHandler.UploadAppLogo)
			r.Put("/apps/{id}", adminHandler.UpdateApp)
			r.Delete("/apps/{id}", adminHandler.DeleteApp)
			r.Get("/apps/{id}/authorized-users", adminHandler.GetAppAuthorizedUsers)
			r.Get("/apps/{id}/miniapp-credentials", adminHandler.GetMiniAppCredentials)
			r.Put("/apps/{id}/miniapp-credentials", adminHandler.UpdateMiniAppCredentials)
			r.Get("/apps/{id}/logs", adminHandler.GetAppLogs)
			r.Delete("/consents/{id}", adminHandler.RevokeConsentByAdmin)
			r.Get("/logs", adminHandler.GetAuditLogs)
			r.Get("/stats", adminHandler.GetStats)

			// Settings endpoints
			r.With(cookieCSRFUpload).Post("/ip2region/upload", adminHandler.UploadXDB)
			r.Get("/ip2region/status", adminHandler.GetIPDBStatus)
			r.Get("/social-configs", adminHandler.GetSocialConfigs)
			r.Put("/social-configs/{provider}", adminHandler.UpdateSocialConfig)

			// Domain verification file & Mobile App Links endpoints
			r.Get("/domain-verifications", verifyHandler.ListDomainVerifications)
			r.Post("/domain-verifications", verifyHandler.SetDomainVerification)
			r.Delete("/domain-verifications/{filename}", verifyHandler.DeleteDomainVerification)
			r.Get("/app-links", verifyHandler.GetAppLinksConfig)
			r.Put("/app-links", verifyHandler.UpdateAppLinksConfig)

			// System settings
			r.Get("/system-settings", adminHandler.GetSystemSettings)
			r.Put("/system-settings", adminHandler.UpdateSystemSettings)
			r.Post("/sms/test", adminHandler.TestSMS)
			r.Post("/smtp/test", adminHandler.TestSMTP)

			// AI 运维：安全巡检报告 + 对话式助手（写操作经二段确认）
			r.Get("/ai/report", aiHandler.Report)
			r.Post("/ai/chat", aiHandler.Chat)
			r.Post("/ai/action", aiHandler.Action)

			// Admin User identity/binding management
			r.Get("/users/{id}/identities", adminHandler.GetUserIdentities)
			r.Delete("/users/{id}/identities/{identityId}", adminHandler.DeleteUserIdentity)
			r.Get("/users/{id}/passkeys", adminHandler.GetUserPasskeys)
			r.Delete("/users/{id}/passkeys/{passkeyId}", adminHandler.DeleteUserPasskey)
			r.Delete("/users/{id}/email", adminHandler.UnbindUserEmail)
			r.Delete("/users/{id}/phone", adminHandler.UnbindUserPhone)
			r.Post("/users/{id}/2fa/disable", adminHandler.ResetUser2FA)
			r.Delete("/users/{id}/totp", adminHandler.AdminUnbindTOTP)
			r.Post("/users/{id}/password-reset-code", adminHandler.GenerateUserPasswordResetCode)
			r.Get("/users/{id}/sessions", adminHandler.GetUserSessions)
			r.Delete("/users/{id}/sessions/apps/{clientId}", adminHandler.RevokeUserAppSessions)
			r.Delete("/users/{id}/sessions/{sessionId}", adminHandler.RevokeUserSession)
		})
	})

	return r
}
