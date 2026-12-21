package handler

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

type superAdminProtectionEnv struct {
	db           *gorm.DB
	router       chi.Router
	adminHandler *AdminHandler
	aiHandler    *AIHandler
}

func setupSuperAdminProtectionEnv(t *testing.T) *superAdminProtectionEnv {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "test_superadmin_protection.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("开启测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			sqlDB.Close()
		}
	})

	if err := db.AutoMigrate(
		&database.User{},
		&database.UserIdentity{},
		&database.UserPasskey{},
		&database.Session{},
		&database.Consent{},
		&database.Application{},
		&database.PasswordResetToken{},
		&database.PasswordHistory{},
		&database.AuditLog{},
		&database.SystemSetting{},
	); err != nil {
		t.Fatalf("自动迁移测试表失败: %v", err)
	}

	cfg := &config.Config{}
	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, time.Hour, ipSvc)
	userSvc := service.NewUserService(db, ipSvc)

	adminHandler := NewAdminHandler(userSvc, nil, nil, db, cfg, ipSvc, nil, authSvc)
	aiHandler := NewAIHandler(nil, nil, userSvc, nil, db, cfg)

	r := chi.NewRouter()
	r.Put("/api/admin/users/{id}/status", adminHandler.SetUserStatus)
	r.Put("/api/admin/users/{id}", adminHandler.UpdateUser)
	r.Delete("/api/admin/users/{id}", adminHandler.DeleteUser)
	r.Delete("/api/admin/users/{id}/identities/{identityId}", adminHandler.DeleteUserIdentity)
	r.Delete("/api/admin/users/{id}/email", adminHandler.UnbindUserEmail)
	r.Delete("/api/admin/users/{id}/phone", adminHandler.UnbindUserPhone)
	r.Post("/api/admin/users/{id}/2fa/disable", adminHandler.ResetUser2FA)
	r.Delete("/api/admin/users/{id}/totp", adminHandler.AdminUnbindTOTP)
	r.Post("/api/admin/users/{id}/password-reset-code", adminHandler.GenerateUserPasswordResetCode)
	r.Delete("/api/admin/users/{id}/sessions/{sessionId}", adminHandler.RevokeUserSession)
	r.Delete("/api/admin/users/{id}/passkeys/{passkeyId}", adminHandler.DeleteUserPasskey)
	r.Delete("/api/admin/consents/{id}", adminHandler.RevokeConsentByAdmin)
	r.Post("/api/admin/ai/action", aiHandler.Action)

	return &superAdminProtectionEnv{
		db:           db,
		router:       r,
		adminHandler: adminHandler,
		aiHandler:    aiHandler,
	}
}

type seededUserAssets struct {
	user     *database.User
	identity *database.UserIdentity
	passkey  *database.UserPasskey
	session  *database.Session
	consent  *database.Consent
}

func seedProtectedUserAssets(t *testing.T, db *gorm.DB, appID, username, email, phone, role string) seededUserAssets {
	t.Helper()

	hash, _ := bcrypt.GenerateFromPassword([]byte("InitPass@2026"), bcrypt.MinCost)
	u := &database.User{
		ID:               uuid.New().String(),
		Username:         username,
		Email:            email,
		Phone:            phone,
		DisplayName:      "初始_" + username,
		PasswordHash:     string(hash),
		Role:             role,
		IsActive:         true,
		EmailVerified:    true,
		PhoneVerified:    true,
		TwoFactorEnabled: true,
		TwoFactorSecret:  "JBSWY3DPEHPK3PXP",
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建测试用户 %s 失败: %v", username, err)
	}

	identity := &database.UserIdentity{
		ID:             uuid.New().String(),
		UserID:         u.ID,
		Provider:       "github",
		ProviderUserID: "gh_" + username,
		ProviderName:   username,
	}
	if err := db.Create(identity).Error; err != nil {
		t.Fatalf("创建测试社交绑定失败: %v", err)
	}

	passkey := &database.UserPasskey{
		ID:             "pk_" + uuid.New().String(),
		UserID:         u.ID,
		DisplayName:    "测试通行密钥",
		CredentialData: "{}",
	}
	if err := db.Create(passkey).Error; err != nil {
		t.Fatalf("创建测试 Passkey 失败: %v", err)
	}

	session := &database.Session{
		ID:           uuid.New().String(),
		UserID:       u.ID,
		TokenHash:    "hash_" + uuid.New().String(),
		IPAddress:    "10.0.0.10",
		LastActiveIP: "10.0.0.10",
		UserAgent:    "TestAgent/1.0",
		ExpiresAt:    time.Now().Add(24 * time.Hour),
		LastActiveAt: time.Now(),
	}
	if err := db.Create(session).Error; err != nil {
		t.Fatalf("创建测试会话失败: %v", err)
	}

	consent := &database.Consent{
		ID:            uuid.New().String(),
		UserID:        u.ID,
		AppID:         appID,
		GrantedScopes: "openid profile",
	}
	if err := db.Create(consent).Error; err != nil {
		t.Fatalf("创建测试应用授权失败: %v", err)
	}

	return seededUserAssets{
		user:     u,
		identity: identity,
		passkey:  passkey,
		session:  session,
		consent:  consent,
	}
}

func seedTestApp(t *testing.T, db *gorm.DB) *database.Application {
	t.Helper()
	app := &database.Application{
		ID:            uuid.New().String(),
		Name:          "测试应用",
		ClientID:      "client_" + uuid.New().String(),
		RedirectURIs:  `["https://example.invalid/callback"]`,
		AllowedScopes: "openid profile email",
	}
	if err := db.Create(app).Error; err != nil {
		t.Fatalf("创建测试应用失败: %v", err)
	}
	return app
}

func doAuthedRequest(r http.Handler, actor *database.User, method, target, body string) *httptest.ResponseRecorder {
	var reader *bytes.Buffer
	if body != "" {
		reader = bytes.NewBufferString(body)
	} else {
		reader = bytes.NewBuffer(nil)
	}
	req := httptest.NewRequest(method, target, reader)
	if actor != nil {
		req = req.WithContext(context.WithValue(req.Context(), middleware.UserContextKey, actor))
	}
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec
}

// TestSuperAdminProtection_SubAdminBlockedOnAllEndpoints 验证普通管理员对超级管理员全部 13 个写端点均返回 403 且数据零变更。
func TestSuperAdminProtection_SubAdminBlockedOnAllEndpoints(t *testing.T) {
	env := setupSuperAdminProtectionEnv(t)
	app := seedTestApp(t, env.db)

	superAssets := seedProtectedUserAssets(t, env.db, app.ID, "admin", "admin@sso.local", "13800000001", "admin")
	subAssets := seedProtectedUserAssets(t, env.db, app.ID, "subadmin", "subadmin@example.invalid", "13800000002", "admin")

	cases := []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"禁用超管状态", http.MethodPut, "/api/admin/users/" + superAssets.user.ID + "/status", `{"is_active":false}`},
		{"启用超管状态", http.MethodPut, "/api/admin/users/" + superAssets.user.ID + "/status", `{"is_active":true}`},
		{"修改超管昵称", http.MethodPut, "/api/admin/users/" + superAssets.user.ID, `{"display_name":"越权昵称"}`},
		{"删除超管账号", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID, ""},
		{"解绑超管社交账号", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID + "/identities/" + superAssets.identity.ID, ""},
		{"解绑超管邮箱", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID + "/email", ""},
		{"解绑超管手机号", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID + "/phone", ""},
		{"关闭超管2FA", http.MethodPost, "/api/admin/users/" + superAssets.user.ID + "/2fa/disable", ""},
		{"解绑超管TOTP", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID + "/totp", ""},
		{"生成超管密码重置码", http.MethodPost, "/api/admin/users/" + superAssets.user.ID + "/password-reset-code", `{"expires_in_minutes":30}`},
		{"强退超管会话", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID + "/sessions/" + superAssets.session.ID, ""},
		{"解绑超管Passkey", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID + "/passkeys/" + superAssets.passkey.ID, ""},
		{"撤销超管应用授权", http.MethodDelete, "/api/admin/consents/" + superAssets.consent.ID, ""},
		{"AI禁用超管", http.MethodPost, "/api/admin/ai/action", `{"action":"disable_user","user_id":"` + superAssets.user.ID + `","username":"admin"}`},
		{"AI启用超管", http.MethodPost, "/api/admin/ai/action", `{"action":"enable_user","user_id":"` + superAssets.user.ID + `","username":"admin"}`},
		{"AI强退超管会话", http.MethodPost, "/api/admin/ai/action", `{"action":"revoke_user_sessions","user_id":"` + superAssets.user.ID + `","username":"admin"}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := doAuthedRequest(env.router, subAssets.user, tc.method, tc.path, tc.body)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("[%s] 期望返回 403，实际 %d: %s", tc.name, rec.Code, rec.Body.String())
			}
		})
	}

	// 验证超级管理员所有数据与关联凭据完好无损
	var reloaded database.User
	if err := env.db.First(&reloaded, "id = ?", superAssets.user.ID).Error; err != nil {
		t.Fatalf("重新查询超级管理员失败: %v", err)
	}
	if !reloaded.IsActive || reloaded.DisplayName != "初始_admin" || reloaded.Email != "admin@sso.local" ||
		reloaded.Phone != "13800000001" || !reloaded.TwoFactorEnabled || reloaded.TwoFactorSecret == "" {
		t.Fatalf("超级管理员用户字段遭到篡改: %+v", reloaded)
	}

	var count int64
	env.db.Model(&database.UserIdentity{}).Where("id = ?", superAssets.identity.ID).Count(&count)
	if count != 1 {
		t.Fatalf("超级管理员社交绑定不应被删除，实剩 %d 条", count)
	}
	env.db.Model(&database.UserPasskey{}).Where("id = ?", superAssets.passkey.ID).Count(&count)
	if count != 1 {
		t.Fatalf("超级管理员 Passkey 不应被删除，实剩 %d 条", count)
	}
	env.db.Model(&database.Session{}).Where("id = ?", superAssets.session.ID).Count(&count)
	if count != 1 {
		t.Fatalf("超级管理员会话不应被删除，实剩 %d 条", count)
	}
	env.db.Model(&database.Consent{}).Where("id = ?", superAssets.consent.ID).Count(&count)
	if count != 1 {
		t.Fatalf("超级管理员应用授权不应被删除，实剩 %d 条", count)
	}
}

// TestSuperAdminProtection_CrossUserSessionRevokeBlocked 验证无法借普通用户路径强退超级管理员会话。
func TestSuperAdminProtection_CrossUserSessionRevokeBlocked(t *testing.T) {
	env := setupSuperAdminProtectionEnv(t)
	app := seedTestApp(t, env.db)

	superAssets := seedProtectedUserAssets(t, env.db, app.ID, "admin", "admin@sso.local", "13800000001", "admin")
	subAssets := seedProtectedUserAssets(t, env.db, app.ID, "subadmin", "subadmin@example.invalid", "13800000002", "admin")
	memberAssets := seedProtectedUserAssets(t, env.db, app.ID, "member01", "member01@example.invalid", "13800000003", "user")

	rec := doAuthedRequest(
		env.router,
		subAssets.user,
		http.MethodDelete,
		"/api/admin/users/"+memberAssets.user.ID+"/sessions/"+superAssets.session.ID,
		"",
	)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("跨用户强退超管会话应返回 404，实为 %d: %s", rec.Code, rec.Body.String())
	}

	var count int64
	env.db.Model(&database.Session{}).Where("id = ?", superAssets.session.ID).Count(&count)
	if count != 1 {
		t.Fatalf("跨用户请求不应删除超级管理员会话，实剩 %d 条", count)
	}
}

// TestSuperAdminProtection_SubAdminCanManageNormalUser 验证普通管理员对普通用户的合法管理操作不受影响。
func TestSuperAdminProtection_SubAdminCanManageNormalUser(t *testing.T) {
	env := setupSuperAdminProtectionEnv(t)
	app := seedTestApp(t, env.db)

	subAssets := seedProtectedUserAssets(t, env.db, app.ID, "subadmin", "subadmin@example.invalid", "13800000002", "admin")
	memberAssets := seedProtectedUserAssets(t, env.db, app.ID, "member01", "member01@example.invalid", "13800000003", "user")
	aiSession := &database.Session{
		ID:           uuid.New().String(),
		UserID:       memberAssets.user.ID,
		TokenHash:    "hash_" + uuid.New().String(),
		IPAddress:    "10.0.0.11",
		LastActiveIP: "10.0.0.11",
		UserAgent:    "TestAgent/2.0",
		ExpiresAt:    time.Now().Add(24 * time.Hour),
		LastActiveAt: time.Now(),
	}
	if err := env.db.Create(aiSession).Error; err != nil {
		t.Fatalf("创建第二个测试会话失败: %v", err)
	}

	cases := []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"修改普通用户昵称", http.MethodPut, "/api/admin/users/" + memberAssets.user.ID, `{"display_name":"已修改昵称"}`},
		{"禁用普通用户", http.MethodPut, "/api/admin/users/" + memberAssets.user.ID + "/status", `{"is_active":false}`},
		{"启用普通用户", http.MethodPut, "/api/admin/users/" + memberAssets.user.ID + "/status", `{"is_active":true}`},
		{"解绑普通用户Passkey", http.MethodDelete, "/api/admin/users/" + memberAssets.user.ID + "/passkeys/" + memberAssets.passkey.ID, ""},
		{"解绑普通用户社交账号", http.MethodDelete, "/api/admin/users/" + memberAssets.user.ID + "/identities/" + memberAssets.identity.ID, ""},
		{"解绑普通用户TOTP", http.MethodDelete, "/api/admin/users/" + memberAssets.user.ID + "/totp", ""},
		{"重置普通用户2FA", http.MethodPost, "/api/admin/users/" + memberAssets.user.ID + "/2fa/disable", ""},
		{"解绑普通用户邮箱", http.MethodDelete, "/api/admin/users/" + memberAssets.user.ID + "/email", ""},
		{"解绑普通用户手机号", http.MethodDelete, "/api/admin/users/" + memberAssets.user.ID + "/phone", ""},
		{"强退普通用户会话", http.MethodDelete, "/api/admin/users/" + memberAssets.user.ID + "/sessions/" + memberAssets.session.ID, ""},
		{"撤销普通用户应用授权", http.MethodDelete, "/api/admin/consents/" + memberAssets.consent.ID, ""},
		{"AI强退普通用户剩余会话", http.MethodPost, "/api/admin/ai/action", `{"action":"revoke_user_sessions","user_id":"` + memberAssets.user.ID + `","username":"member01"}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := doAuthedRequest(env.router, subAssets.user, tc.method, tc.path, tc.body)
			if rec.Code != http.StatusOK {
				t.Fatalf("[%s] 期望返回 200，实际 %d: %s", tc.name, rec.Code, rec.Body.String())
			}
		})
	}
}

// TestSuperAdminProtection_SuperAdminSelfBoundaries 验证超级管理员自身合法操作放行且关键防自锁保护生效。
func TestSuperAdminProtection_SuperAdminSelfBoundaries(t *testing.T) {
	env := setupSuperAdminProtectionEnv(t)
	app := seedTestApp(t, env.db)

	superAssets := seedProtectedUserAssets(t, env.db, app.ID, "admin", "admin@sso.local", "13800000001", "admin")

	// 禁止操作：禁用/删除自身、解绑核心邮箱与手机号、AI 禁用自身
	forbiddenCases := []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"禁用超管自身", http.MethodPut, "/api/admin/users/" + superAssets.user.ID + "/status", `{"is_active":false}`},
		{"删除超管自身", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID, ""},
		{"解绑超管邮箱", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID + "/email", ""},
		{"解绑超管手机号", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID + "/phone", ""},
		{"AI禁用超管自身", http.MethodPost, "/api/admin/ai/action", `{"action":"disable_user","user_id":"` + superAssets.user.ID + `","username":"admin"}`},
	}

	for _, tc := range forbiddenCases {
		t.Run(tc.name, func(t *testing.T) {
			rec := doAuthedRequest(env.router, superAssets.user, tc.method, tc.path, tc.body)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("[%s] 期望返回 400，实际 %d: %s", tc.name, rec.Code, rec.Body.String())
			}
		})
	}

	// 允许操作：超管修改自身昵称、解绑 Passkey/TOTP、关闭 2FA、生成重置码、强退会话
	allowedCases := []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"超管修改自身昵称", http.MethodPut, "/api/admin/users/" + superAssets.user.ID, `{"display_name":"超管新昵称"}`},
		{"超管解绑自身Passkey", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID + "/passkeys/" + superAssets.passkey.ID, ""},
		{"超管解绑自身TOTP", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID + "/totp", ""},
		{"超管关闭自身2FA", http.MethodPost, "/api/admin/users/" + superAssets.user.ID + "/2fa/disable", ""},
		{"超管生成自身重置码", http.MethodPost, "/api/admin/users/" + superAssets.user.ID + "/password-reset-code", `{"expires_in_minutes":30}`},
		{"超管强退自身会话", http.MethodDelete, "/api/admin/users/" + superAssets.user.ID + "/sessions/" + superAssets.session.ID, ""},
	}

	for _, tc := range allowedCases {
		t.Run(tc.name, func(t *testing.T) {
			rec := doAuthedRequest(env.router, superAssets.user, tc.method, tc.path, tc.body)
			if rec.Code != http.StatusOK {
				t.Fatalf("[%s] 期望返回 200，实际 %d: %s", tc.name, rec.Code, rec.Body.String())
			}
		})
	}

	// AI 建议动作过滤校验
	if env.aiHandler.canProposeAction(superAssets.user, SuggestedAction{Action: "disable_user", UserID: superAssets.user.ID}) {
		t.Fatalf("AI 不应向超管建议 disable_user 自身")
	}
	subAssets := seedProtectedUserAssets(t, env.db, app.ID, "subadmin", "subadmin@example.invalid", "13800000002", "admin")
	if env.aiHandler.canProposeAction(subAssets.user, SuggestedAction{Action: "revoke_user_sessions", UserID: superAssets.user.ID}) {
		t.Fatalf("AI 不应向普通管理员建议操作超级管理员")
	}
}
