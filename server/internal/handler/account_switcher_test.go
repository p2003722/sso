package handler

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

type cookieJar struct {
	cookies map[string]*http.Cookie
}

func newCookieJar() *cookieJar {
	return &cookieJar{cookies: make(map[string]*http.Cookie)}
}

func (j *cookieJar) apply(req *http.Request) {
	for _, c := range j.cookies {
		req.AddCookie(c)
	}
}

func (j *cookieJar) capture(resp *http.Response) {
	for _, c := range resp.Cookies() {
		if c.MaxAge < 0 {
			delete(j.cookies, c.Name)
			continue
		}
		j.cookies[c.Name] = c
	}
}

func createSwitcherTestUser(t *testing.T, env *appSessionTestEnv, username, email, role string) *database.User {
	t.Helper()
	hash, err := bcrypt.GenerateFromPassword([]byte("Passw0rd!234"), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("生成测试密码哈希失败: %v", err)
	}
	u := &database.User{
		ID:           uuid.New().String(),
		Username:     username,
		Email:        email,
		DisplayName:  "测试_" + username,
		PasswordHash: string(hash),
		Role:         role,
		IsActive:     true,
	}
	if err := env.db.Create(u).Error; err != nil {
		t.Fatalf("创建测试用户 %s 失败: %v", username, err)
	}
	return u
}

func newAccountSwitcherRouter(env *appSessionTestEnv) chi.Router {
	authMW := middleware.NewAuthMiddleware(env.authService, env.tokenService, env.db)
	r := chi.NewRouter()
	r.Post("/api/auth/login", env.authHandler.Login)
	r.With(authMW.OptionalAuth).Get("/api/auth/accounts", env.authHandler.ListAccounts)
	r.With(authMW.OptionalAuth).Post("/api/auth/accounts/switch", env.authHandler.SwitchAccount)
	r.With(authMW.OptionalAuth).Post("/api/auth/accounts/logout-one", env.authHandler.LogoutAccount)
	r.With(authMW.OptionalAuth).Post("/api/auth/accounts/logout-all", env.authHandler.LogoutAllAccounts)
	r.With(authMW.Authenticate).Get("/api/auth/me", env.authHandler.Me)
	return r
}

func doJSONWithJar(t *testing.T, r chi.Router, jar *cookieJar, method, path string, body interface{}) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("编码请求体失败: %v", err)
		}
	}
	req := httptest.NewRequest(method, "http://localhost:8080"+path, &buf)
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = "127.0.0.1:54321"
	jar.apply(req)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	jar.capture(rec.Result())
	return rec
}

func TestAccountSwitcherFullFlow(t *testing.T) {
	env := setupAppSessionTestEnv(t)
	r := newAccountSwitcherRouter(env)
	jar := newCookieJar()

	alice := createSwitcherTestUser(t, env, "alice_sw", "alice_sw@example.com", "user")
	bob := createSwitcherTestUser(t, env, "bob_sw", "bob_sw@example.com", "admin")

	// 1. 连续登录两个账号，后者成为活跃账号且列表包含两个槽位
	if rec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/login", map[string]string{
		"email":    alice.Username,
		"password": "Passw0rd!234",
	}); rec.Code != http.StatusOK {
		t.Fatalf("登录 Alice 失败: %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/login", map[string]string{
		"email":    bob.Username,
		"password": "Passw0rd!234",
	}); rec.Code != http.StatusOK {
		t.Fatalf("登录 Bob 失败: %d %s", rec.Code, rec.Body.String())
	}

	listRec := doJSONWithJar(t, r, jar, http.MethodGet, "/api/auth/accounts", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("获取账号槽位列表失败: %d %s", listRec.Code, listRec.Body.String())
	}
	var listResp struct {
		ActiveUserID string           `json:"active_user_id"`
		MaxAccounts  int              `json:"max_accounts"`
		Accounts     []AccountSlotDTO `json:"accounts"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("解析账号列表响应失败: %v", err)
	}
	if listResp.ActiveUserID != bob.ID {
		t.Fatalf("期望当前活跃账号为 Bob(%s)，实际为 %s", bob.ID, listResp.ActiveUserID)
	}
	if len(listResp.Accounts) != 2 || !listResp.Accounts[0].IsActive || listResp.Accounts[0].UserID != bob.ID {
		t.Fatalf("期望返回 2 个槽位且活跃账号排在首位，实际: %+v", listResp.Accounts)
	}

	// 2. 切换回 Alice 后，/api/auth/me 立即返回 Alice
	switchRec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/accounts/switch", map[string]string{
		"user_id": alice.ID,
	})
	if switchRec.Code != http.StatusOK {
		t.Fatalf("切换至 Alice 失败: %d %s", switchRec.Code, switchRec.Body.String())
	}
	meRec := doJSONWithJar(t, r, jar, http.MethodGet, "/api/auth/me", nil)
	if meRec.Code != http.StatusOK {
		t.Fatalf("切换后查询 /me 失败: %d %s", meRec.Code, meRec.Body.String())
	}
	var meUser database.User
	if err := json.Unmarshal(meRec.Body.Bytes(), &meUser); err != nil {
		t.Fatalf("解析 /me 响应失败: %v", err)
	}
	if meUser.ID != alice.ID {
		t.Fatalf("期望 /me 返回 Alice(%s)，实际为 %s", alice.ID, meUser.ID)
	}

	// 3. 退出当前活跃账号 Alice 时，自动切至剩余账号 Bob
	logoutActiveRec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/accounts/logout-one", map[string]string{
		"user_id": alice.ID,
	})
	if logoutActiveRec.Code != http.StatusOK {
		t.Fatalf("退出活跃账号 Alice 失败: %d %s", logoutActiveRec.Code, logoutActiveRec.Body.String())
	}
	var logoutResp struct {
		SwitchedToUserID string           `json:"switched_to_user_id"`
		ActiveUserID     string           `json:"active_user_id"`
		Accounts         []AccountSlotDTO `json:"accounts"`
	}
	if err := json.Unmarshal(logoutActiveRec.Body.Bytes(), &logoutResp); err != nil {
		t.Fatalf("解析退出单个账号响应失败: %v", err)
	}
	if logoutResp.SwitchedToUserID != bob.ID || logoutResp.ActiveUserID != bob.ID {
		t.Fatalf("期望退出活跃账号后自动切至 Bob(%s)，实际: %+v", bob.ID, logoutResp)
	}

	// 再次登录 Alice 后测试退出非活跃账号 Bob 时保持 Alice 不变
	if rec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/login", map[string]string{
		"email":    alice.Username,
		"password": "Passw0rd!234",
	}); rec.Code != http.StatusOK {
		t.Fatalf("重新登录 Alice 失败: %d %s", rec.Code, rec.Body.String())
	}
	logoutOtherRec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/accounts/logout-one", map[string]string{
		"user_id": bob.ID,
	})
	if logoutOtherRec.Code != http.StatusOK {
		t.Fatalf("退出非活跃账号 Bob 失败: %d %s", logoutOtherRec.Code, logoutOtherRec.Body.String())
	}
	meAfterOther := doJSONWithJar(t, r, jar, http.MethodGet, "/api/auth/me", nil)
	var meUser2 database.User
	_ = json.Unmarshal(meAfterOther.Body.Bytes(), &meUser2)
	if meUser2.ID != alice.ID {
		t.Fatalf("退出非活跃账号不应影响当前活跃账号 Alice，实际为 %s", meUser2.ID)
	}

	// 4. 退出所有账号清空 Cookie 并吊销会话
	if rec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/login", map[string]string{
		"email":    bob.Username,
		"password": "Passw0rd!234",
	}); rec.Code != http.StatusOK {
		t.Fatalf("再次登录 Bob 失败: %d %s", rec.Code, rec.Body.String())
	}
	logoutAllRec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/accounts/logout-all", nil)
	if logoutAllRec.Code != http.StatusOK {
		t.Fatalf("退出所有账号失败: %d %s", logoutAllRec.Code, logoutAllRec.Body.String())
	}
	if _, ok := jar.cookies["sso_session"]; ok {
		t.Fatalf("退出所有账号后应清除 sso_session Cookie")
	}
	if _, ok := jar.cookies[accountSlotsCookieName]; ok {
		t.Fatalf("退出所有账号后应清除 sso_accounts Cookie")
	}
}

func TestAccountSwitcherExpiryDedupeAndCap(t *testing.T) {
	env := setupAppSessionTestEnv(t)
	r := newAccountSwitcherRouter(env)
	jar := newCookieJar()

	// 依次创建并登录 6 个不同用户，验证最多保留 5 个槽位
	var users []*database.User
	for i := 1; i <= 6; i++ {
		u := createSwitcherTestUser(t, env, fmt.Sprintf("cap_user_%d", i), fmt.Sprintf("cap%d@example.com", i), "user")
		users = append(users, u)
		if rec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/login", map[string]string{
			"email":    u.Username,
			"password": "Passw0rd!234",
		}); rec.Code != http.StatusOK {
			t.Fatalf("登录用户 %d 失败: %d %s", i, rec.Code, rec.Body.String())
		}
	}

	// 重复登录第 6 个用户，验证去重且不挤掉其他槽位
	if rec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/login", map[string]string{
		"email":    users[5].Username,
		"password": "Passw0rd!234",
	}); rec.Code != http.StatusOK {
		t.Fatalf("重复登录第 6 个用户失败: %d %s", rec.Code, rec.Body.String())
	}

	listRec := doJSONWithJar(t, r, jar, http.MethodGet, "/api/auth/accounts", nil)
	var listResp struct {
		Accounts []AccountSlotDTO `json:"accounts"`
	}
	_ = json.Unmarshal(listRec.Body.Bytes(), &listResp)
	if len(listResp.Accounts) != maxBrowserAccountSlots {
		t.Fatalf("期望最多保留 %d 个槽位，实际为 %d", maxBrowserAccountSlots, len(listResp.Accounts))
	}

	// 将第 5 个用户的会话强制置为过期，验证切换返回 401 且列表自动剔除
	if err := env.db.Model(&database.Session{}).
		Where("user_id = ?", users[4].ID).
		Update("expires_at", time.Now().Add(-1*time.Hour)).Error; err != nil {
		t.Fatalf("置过期测试会话失败: %v", err)
	}
	expiredSwitchRec := doJSONWithJar(t, r, jar, http.MethodPost, "/api/auth/accounts/switch", map[string]string{
		"user_id": users[4].ID,
	})
	if expiredSwitchRec.Code != http.StatusUnauthorized {
		t.Fatalf("期望切换已过期槽位返回 401，实际为 %d", expiredSwitchRec.Code)
	}

	listAfterExpire := doJSONWithJar(t, r, jar, http.MethodGet, "/api/auth/accounts", nil)
	var listResp2 struct {
		Accounts []AccountSlotDTO `json:"accounts"`
	}
	_ = json.Unmarshal(listAfterExpire.Body.Bytes(), &listResp2)
	for _, acc := range listResp2.Accounts {
		if acc.UserID == users[4].ID {
			t.Fatalf("已过期账号 %s 应被自动从槽位列表中剔除", users[4].ID)
		}
	}
}

func TestAccountSwitcherIsolatesAppSession(t *testing.T) {
	env := setupAppSessionTestEnv(t)
	jar := newCookieJar()

	u := createSwitcherTestUser(t, env, "app_iso_user", "app_iso@example.com", "user")
	app := &database.Application{
		ID:                    uuid.New().String(),
		Name:                  "独立会话应用",
		ClientID:              "client-iso-switch",
		ClientSecretHash:      "secret-iso-switch",
		RedirectURIs:          `["http://localhost:9000/cb"]`,
		AllowedScopes:         "openid profile",
		SessionMode:           service.SessionTypeApp,
		MaxAppSessionsPerUser: 2,
		AppSessionTTLHours:    24,
	}
	if err := env.db.Create(app).Error; err != nil {
		t.Fatalf("创建独立应用失败: %v", err)
	}

	appSess, err := env.authService.CreateSessionWithOptions(u.ID, "127.0.0.1", "test-ua", "", service.SessionCreateOptions{
		SessionType: service.SessionTypeApp,
		ClientID:    app.ClientID,
	})
	if err != nil {
		t.Fatalf("创建独立应用会话失败: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "http://localhost:8080/dummy", nil)
	rec := httptest.NewRecorder()
	setFlowSessionCookie(rec, req, env.db, env.cfg, appSess, env.cfg.SessionExpiry)
	jar.capture(rec.Result())

	if _, ok := jar.cookies[accountSlotsCookieName]; ok {
		t.Fatalf("独立应用会话绝不应写入 %s Cookie", accountSlotsCookieName)
	}
	if _, ok := jar.cookies["sso_session"]; ok {
		t.Fatalf("独立应用会话绝不应写入 sso_session Cookie")
	}
}
