package handler

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

func newOAuthSelectTestRouter(env *appSessionTestEnv) chi.Router {
	authMW := middleware.NewAuthMiddleware(env.authService, env.tokenService, env.db)
	r := chi.NewRouter()
	r.Post("/api/auth/login", env.authHandler.Login)
	r.With(authMW.OptionalAuth).Get("/api/oauth/authorize", env.oauthHandler.Authorize)
	r.With(authMW.OptionalAuth).Get("/api/oauth/consent", env.oauthHandler.GetConsentInfo)
	return r
}

func TestOAuthAuthorizeAccountSelectionAndPrompt(t *testing.T) {
	env := setupAppSessionTestEnv(t)
	r := newOAuthSelectTestRouter(env)
	jar := newCookieJar()

	alice := createSwitcherTestUser(t, env, "alice_sel", "alice_sel@example.com", "user")
	bob := createSwitcherTestUser(t, env, "bob_sel", "bob_sel@example.com", "user")

	app := &database.Application{
		ID:               uuid.New().String(),
		Name:             "example.com",
		ClientID:         "client-select-test",
		ClientSecretHash: "secret-hash",
		RedirectURIs:     `["http://localhost:8090/auth/callback"]`,
		AllowedScopes:    `["openid","profile","email"]`,
		HomepageURL:      "https://example.com",
		SessionMode:      service.SessionTypePortal,
	}
	if err := env.db.Create(app).Error; err != nil {
		t.Fatalf("创建测试应用失败: %v", err)
	}

	// 预先为 Alice 与 Bob 授予完整权限，验证多账号与 prompt 控制是否覆盖静默签发
	if err := env.oauthService.SaveConsent(alice.ID, app.ID, "openid profile email"); err != nil {
		t.Fatalf("保存 Alice 授权记录失败: %v", err)
	}
	if err := env.oauthService.SaveConsent(bob.ID, app.ID, "openid profile email"); err != nil {
		t.Fatalf("保存 Bob 授权记录失败: %v", err)
	}

	// 1. 单账号（Alice）且已授权过，无 prompt -> 静默签发授权码回到回调地址
	if rec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/login", map[string]string{
		"email":    alice.Username,
		"password": "Passw0rd!234",
	}); rec.Code != http.StatusOK {
		t.Fatalf("登录 Alice 失败: %d %s", rec.Code, rec.Body.String())
	}

	baseAuthPath := "/api/oauth/authorize?client_id=client-select-test&redirect_uri=" +
		url.QueryEscape("http://localhost:8090/auth/callback") +
		"&response_type=code&scope=" + url.QueryEscape("openid profile email") + "&state=st1"

	silentRec := doJSONWithJar(t, r, jar, http.MethodGet, baseAuthPath, nil)
	if silentRec.Code != http.StatusFound {
		t.Fatalf("期望单账号静默授权返回 302，实际为 %d", silentRec.Code)
	}
	silentLoc := silentRec.Header().Get("Location")
	if !strings.HasPrefix(silentLoc, "http://localhost:8090/auth/callback") || !strings.Contains(silentLoc, "code=") {
		t.Fatalf("期望单账号静默签发 code，实际重定向地址为 %s", silentLoc)
	}

	// 2. 单账号携带 prompt=select_account -> 跳转到 /consent 并带 step=select_account
	selectRec := doJSONWithJar(t, r, jar, http.MethodGet, baseAuthPath+"&prompt=select_account", nil)
	if selectRec.Code != http.StatusFound {
		t.Fatalf("期望 prompt=select_account 返回 302，实际为 %d", selectRec.Code)
	}
	selectLoc := selectRec.Header().Get("Location")
	if !strings.Contains(selectLoc, "/consent?") || !strings.Contains(selectLoc, "step=select_account") {
		t.Fatalf("期望跳转 /consent?...&step=select_account，实际为 %s", selectLoc)
	}

	// 3. 单账号携带 prompt=consent -> 跳转到 /consent（不静默签发 code）
	consentRec := doJSONWithJar(t, r, jar, http.MethodGet, baseAuthPath+"&prompt=consent", nil)
	if consentRec.Code != http.StatusFound {
		t.Fatalf("期望 prompt=consent 返回 302，实际为 %d", consentRec.Code)
	}
	consentLoc := consentRec.Header().Get("Location")
	if !strings.Contains(consentLoc, "/consent?") || strings.Contains(consentLoc, "code=") {
		t.Fatalf("期望 prompt=consent 跳转 /consent 确认页，实际为 %s", consentLoc)
	}

	// 4. 登录第二个账号（Bob）形成双账号槽位 -> 即使无 prompt 且已授权，也应先进入选号屏
	if rec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/login", map[string]string{
		"email":    bob.Username,
		"password": "Passw0rd!234",
	}); rec.Code != http.StatusOK {
		t.Fatalf("登录 Bob 失败: %d %s", rec.Code, rec.Body.String())
	}
	multiRec := doJSONWithJar(t, r, jar, http.MethodGet, baseAuthPath, nil)
	if multiRec.Code != http.StatusFound {
		t.Fatalf("期望双账号授权返回 302，实际为 %d", multiRec.Code)
	}
	multiLoc := multiRec.Header().Get("Location")
	if !strings.Contains(multiLoc, "/consent?") || !strings.Contains(multiLoc, "step=select_account") {
		t.Fatalf("期望双账号自动进入选号屏（step=select_account），实际为 %s", multiLoc)
	}

	// 5. GetConsentInfo 应包含 preferred_username、app_homepage_url、app_domain 和 already_consented
	infoRec := doJSONWithJar(t, r, jar, http.MethodGet, "/api/oauth/consent?client_id=client-select-test", nil)
	if infoRec.Code != http.StatusOK {
		t.Fatalf("获取授权信息失败: %d %s", infoRec.Code, infoRec.Body.String())
	}
	var infoResp struct {
		Data struct {
			AppHomepageURL   string `json:"app_homepage_url"`
			AppDomain        string `json:"app_domain"`
			AlreadyConsented bool   `json:"already_consented"`
			User             struct {
				PreferredUsername string `json:"preferred_username"`
			} `json:"user"`
		} `json:"data"`
	}
	if err := json.Unmarshal(infoRec.Body.Bytes(), &infoResp); err != nil {
		t.Fatalf("解析授权信息响应失败: %v", err)
	}
	if infoResp.Data.User.PreferredUsername != bob.Username {
		t.Fatalf("期望 preferred_username=%s，实际为 %s", bob.Username, infoResp.Data.User.PreferredUsername)
	}
	if infoResp.Data.AppHomepageURL != "https://example.com" || infoResp.Data.AppDomain != "example.com" {
		t.Fatalf("期望 app_homepage_url 与 app_domain 为 example.com，实际为 %+v", infoResp.Data)
	}
	if !infoResp.Data.AlreadyConsented {
		t.Fatalf("期望 already_consented=true，实际为 false")
	}

	// 6. 双账号槽位下携带 from_login=1 且活跃账号（Bob）已授权 -> 跳过选号屏，直接静默签发 code
	fromLoginSilentRec := doJSONWithJar(t, r, jar, http.MethodGet, baseAuthPath+"&from_login=1", nil)
	if fromLoginSilentRec.Code != http.StatusFound {
		t.Fatalf("期望 from_login=1 且已授权返回 302，实际为 %d", fromLoginSilentRec.Code)
	}
	fromLoginSilentLoc := fromLoginSilentRec.Header().Get("Location")
	if !strings.HasPrefix(fromLoginSilentLoc, "http://localhost:8090/auth/callback") || !strings.Contains(fromLoginSilentLoc, "code=") {
		t.Fatalf("期望刚登录已授权账号跳过选号直接签发 code，实际重定向为 %s", fromLoginSilentLoc)
	}

	// 7. 登录第三个未授权新账号（Charlie）并携带 from_login=1 -> 跳过选号屏，直接进入授权确认页（不含 step=select_account）
	charlie := createSwitcherTestUser(t, env, "charlie_sel", "charlie_sel@example.com", "user")
	if rec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/login", map[string]string{
		"email":    charlie.Username,
		"password": "Passw0rd!234",
	}); rec.Code != http.StatusOK {
		t.Fatalf("登录 Charlie 失败: %d %s", rec.Code, rec.Body.String())
	}
	fromLoginConsentRec := doJSONWithJar(t, r, jar, http.MethodGet, baseAuthPath+"&from_login=1&step=select_account", nil)
	if fromLoginConsentRec.Code != http.StatusFound {
		t.Fatalf("期望刚登录未授权新账号返回 302，实际为 %d", fromLoginConsentRec.Code)
	}
	fromLoginConsentLoc := fromLoginConsentRec.Header().Get("Location")
	if !strings.Contains(fromLoginConsentLoc, "/consent?") || strings.Contains(fromLoginConsentLoc, "step=select_account") {
		t.Fatalf("期望刚登录未授权新账号直达授权确认页且不含 step=select_account，实际为 %s", fromLoginConsentLoc)
	}
}
