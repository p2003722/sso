package handler

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func setupOAuthHandlerTestDB(t *testing.T) (*gorm.DB, *config.Config, *OAuthHandler, *service.OAuthService) {
	t.Helper()

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("生成 RSA 密钥失败: %v", err)
	}

	dbFile := filepath.Join(t.TempDir(), "test_oauth_handler.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("开启测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			sqlDB.Close()
		}
	})

	sqlDB, err := database.GetSQLDB(db)
	if err != nil {
		t.Fatalf("获取 sql.DB 失败: %v", err)
	}
	if _, err := database.RunMigrations(sqlDB); err != nil {
		t.Fatalf("执行数据库迁移失败: %v", err)
	}

	cfg := &config.Config{
		JWTPrivateKey: key,
		JWTPublicKey:  &key.PublicKey,
		JWTKeyID:      "oauth-test-kid",
		JWTExpiry:     15 * time.Minute,
		SessionExpiry: time.Hour,
		FrontendURL:   "https://sso.example.com",
	}

	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, cfg.SessionExpiry, ipSvc)
	tokenSvc := service.NewTokenService(db, cfg)
	oauthSvc := service.NewOAuthService(db)
	h := NewOAuthHandler(oauthSvc, tokenSvc, authSvc, db, cfg)
	return db, cfg, h, oauthSvc
}

func TestStripURLParams(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{
			name: "剥离全部 query",
			raw:  "https://client.example.com/cb?a=1&b=2",
			want: "https://client.example.com/cb",
		},
		{
			name: "剥离 fragment",
			raw:  "https://client.example.com/cb#frag",
			want: "https://client.example.com/cb",
		},
		{
			name: "query 与 fragment 同时剥离",
			raw:  "http://localhost:3000/cb?code=x&state=y#z",
			want: "http://localhost:3000/cb",
		},
		{
			name: "无参数原样",
			raw:  "https://client.example.com/cb",
			want: "https://client.example.com/cb",
		},
		{
			name: "解析失败原样返回",
			raw:  "://bad",
			want: "://bad",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := stripURLParams(c.raw); got != c.want {
				t.Errorf("stripURLParams(%q) = %q，期望 %q", c.raw, got, c.want)
			}
		})
	}
}

// TestAuthorize_InvalidRedirectURIReturnsCurrentURL 校验回调地址非法时，
// 400 响应同时携带出错目标 URL（非法回调地址本身）的去参形态。
func TestAuthorize_InvalidRedirectURIReturnsCurrentURL(t *testing.T) {
	db, cfg, _, oauthService := setupFullTestDB(t)
	ipService := service.NewIPService("", "")
	authService := service.NewAuthService(db, cfg.SessionExpiry, ipService)
	tokenService := service.NewTokenService(db, cfg)
	h := NewOAuthHandler(oauthService, tokenService, authService, db, cfg)

	app, _, err := oauthService.CreateApplication(
		"回调非法测试", []string{"https://ok.example.com/cb"}, []string{"openid"},
		false, "", "", "", false, false, "universal", false)
	if err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}

	user := &database.User{ID: "u_oauth_inv", Username: "oauth_inv_user", IsActive: true}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建用户失败: %v", err)
	}

	// redirect_uri 带 query 与 fragment：响应里应只剩 scheme://host/path
	req := httptest.NewRequest("GET",
		"/api/oauth/authorize?client_id="+app.ClientID+
			"&redirect_uri=https%3A%2F%2Fevil.example.com%2Fcb%3Fx%3D1%23frag"+
			"&response_type=code&state=abc", nil)
	req = req.WithContext(context.WithValue(req.Context(), middleware.UserContextKey, user))
	w := httptest.NewRecorder()
	h.Authorize(w, req)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("期望 400，实际 %d：%s", w.Code, w.Body.String())
	}
	var body map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应非 JSON: %v", err)
	}
	if body["error"] != "invalid redirect_uri" {
		t.Errorf("error 字段错误: %q", body["error"])
	}
	if body["current_url"] != "https://evil.example.com/cb" {
		t.Errorf("current_url = %q，期望出错目标 URL 的去参形态", body["current_url"])
	}
}

func TestIsCustomAppScheme(t *testing.T) {
	cases := []struct {
		raw  string
		want bool
	}{
		{"myapp://callback?code=123", true},
		{"com.example.app:/oauth2redirect", true},
		{"exp+my-app://auth", true},
		{"https://sso.example.com/cb", false},
		{"http://localhost:3000/cb", false},
		{"javascript:alert(1)", false},
		{"data:text/html,<script>", false},
		{"vbscript:msgbox(1)", false},
		{"file:///etc/passwd", false},
		{"blob:https://example.com/1", false},
		{"about:blank", false},
		{"", false},
		{"/relative/path", false},
		{"myapp://bad\nline", false},
	}

	for _, c := range cases {
		if got := isCustomAppScheme(c.raw); got != c.want {
			t.Errorf("isCustomAppScheme(%q) = %v，期望 %v", c.raw, got, c.want)
		}
	}
}

func TestConsentFormSubmit_ApproveAndDenyRedirect(t *testing.T) {
	db, cfg, h, oauthService := setupOAuthHandlerTestDB(t)
	_ = cfg

	app, _, err := oauthService.CreateApplication(
		"原生表单同意测试", []string{"https://app.example.com/callback"}, []string{"openid", "profile"},
		false, "", "", "", false, false, "universal", false)
	if err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}

	user := &database.User{ID: "u_consent_form_test", Username: "consent_form_user", IsActive: true}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建用户失败: %v", err)
	}

	issueConsentCookie := func(state string) *http.Cookie {
		db.Where("user_id = ? AND app_id = ?", user.ID, app.ID).Delete(&database.Consent{})
		req := httptest.NewRequest(http.MethodGet,
			"/api/oauth/authorize?client_id="+app.ClientID+
				"&redirect_uri="+url.QueryEscape("https://app.example.com/callback")+
				"&response_type=code&scope=openid+profile&state="+url.QueryEscape(state)+
				"&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256",
			nil,
		)
		req = req.WithContext(context.WithValue(req.Context(), middleware.UserContextKey, user))
		w := httptest.NewRecorder()
		h.Authorize(w, req)
		if w.Code != http.StatusFound {
			t.Fatalf("Authorize 期望跳转 Consent 页 (302)，实际 %d: %s", w.Code, w.Body.String())
		}
		for _, c := range w.Result().Cookies() {
			if c.Name == "oauth_auth_request" {
				return c
			}
		}
		t.Fatalf("Authorize 未写入 oauth_auth_request Cookie")
		return nil
	}

	// 1. 表单 POST 批准应直接返回 302 跳转到应用回调并附带 code & state
	cookie1 := issueConsentCookie("state-form-approve")
	form := url.Values{}
	form.Set("client_id", app.ClientID)
	form.Set("state", "state-form-approve")
	form.Add("scopes", "openid")
	form.Add("scopes", "profile")

	approveReq := httptest.NewRequest(http.MethodPost, "/api/oauth/consent/approve", strings.NewReader(form.Encode()))
	approveReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	approveReq.AddCookie(cookie1)
	approveReq = approveReq.WithContext(context.WithValue(approveReq.Context(), middleware.UserContextKey, user))

	approveW := httptest.NewRecorder()
	h.ApproveConsent(approveW, approveReq)

	if approveW.Code != http.StatusFound {
		t.Fatalf("表单批准期望返回 302，实际 %d: %s", approveW.Code, approveW.Body.String())
	}
	loc := approveW.Header().Get("Location")
	parsedLoc, err := url.Parse(loc)
	if err != nil {
		t.Fatalf("Location 解析失败 %q: %v", loc, err)
	}
	if !strings.HasPrefix(loc, "https://app.example.com/callback?") {
		t.Errorf("Location 前缀不匹配: %s", loc)
	}
	if parsedLoc.Query().Get("code") == "" {
		t.Errorf("Location 缺少 authorization code: %s", loc)
	}
	if parsedLoc.Query().Get("state") != "state-form-approve" {
		t.Errorf("Location state 错误: %s", loc)
	}

	clearedCookie := false
	for _, c := range approveW.Result().Cookies() {
		if c.Name == "oauth_auth_request" && c.MaxAge < 0 {
			clearedCookie = true
		}
	}
	if !clearedCookie {
		t.Errorf("ApproveConsent 应清除 oauth_auth_request Cookie")
	}

	// 2. JSON 请求批准保持向后兼容，返回 200 JSON
	cookieJSON := issueConsentCookie("state-json-approve")
	jsonBody := `{"client_id":"` + app.ClientID + `","scopes":["openid"],"state":"state-json-approve"}`
	jsonReq := httptest.NewRequest(http.MethodPost, "/api/oauth/consent/approve", strings.NewReader(jsonBody))
	jsonReq.Header.Set("Content-Type", "application/json")
	jsonReq.AddCookie(cookieJSON)
	jsonReq = jsonReq.WithContext(context.WithValue(jsonReq.Context(), middleware.UserContextKey, user))

	jsonW := httptest.NewRecorder()
	h.ApproveConsent(jsonW, jsonReq)
	if jsonW.Code != http.StatusOK {
		t.Fatalf("JSON 批准期望 200，实际 %d: %s", jsonW.Code, jsonW.Body.String())
	}
	var jsonResp struct {
		Data struct {
			RedirectURL string `json:"redirect_url"`
		} `json:"data"`
	}
	if err := json.Unmarshal(jsonW.Body.Bytes(), &jsonResp); err != nil || !strings.Contains(jsonResp.Data.RedirectURL, "state=state-json-approve") {
		t.Errorf("JSON 响应内容异常: %s", jsonW.Body.String())
	}

	// 3. 表单 POST 拒绝应直接返回 302 且携带 error=access_denied
	cookie2 := issueConsentCookie("state-form-deny")
	denyForm := url.Values{}
	denyForm.Set("client_id", app.ClientID)
	denyForm.Set("state", "state-form-deny")

	denyReq := httptest.NewRequest(http.MethodPost, "/api/oauth/consent/deny", strings.NewReader(denyForm.Encode()))
	denyReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	denyReq.AddCookie(cookie2)
	denyReq = denyReq.WithContext(context.WithValue(denyReq.Context(), middleware.UserContextKey, user))

	denyW := httptest.NewRecorder()
	h.DenyConsent(denyW, denyReq)

	if denyW.Code != http.StatusFound {
		t.Fatalf("表单拒绝期望返回 302，实际 %d: %s", denyW.Code, denyW.Body.String())
	}
	denyLoc, _ := url.Parse(denyW.Header().Get("Location"))
	if denyLoc.Query().Get("error") != "access_denied" || denyLoc.Query().Get("state") != "state-form-deny" {
		t.Errorf("表单拒绝跳转参数错误: %s", denyW.Header().Get("Location"))
	}

	// 4. 表单 POST 失效 Cookie 时应优雅跳回 /consent?error=... 而非返回裸 JSON
	expiredReq := httptest.NewRequest(http.MethodPost, "/api/oauth/consent/approve", strings.NewReader(form.Encode()))
	expiredReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	expiredReq = expiredReq.WithContext(context.WithValue(expiredReq.Context(), middleware.UserContextKey, user))
	expiredW := httptest.NewRecorder()
	h.ApproveConsent(expiredW, expiredReq)
	if expiredW.Code != http.StatusFound || !strings.HasPrefix(expiredW.Header().Get("Location"), "https://sso.example.com/consent?") {
		t.Errorf("表单异常应跳转回 /consent，实际 %d -> %s", expiredW.Code, expiredW.Header().Get("Location"))
	}

	// 5. 表单 POST 未登录时应跳回 /login
	unauthReq := httptest.NewRequest(http.MethodPost, "/api/oauth/consent/approve", strings.NewReader(form.Encode()))
	unauthReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	unauthW := httptest.NewRecorder()
	h.ApproveConsent(unauthW, unauthReq)
	if unauthW.Code != http.StatusFound || unauthW.Header().Get("Location") != "https://sso.example.com/login" {
		t.Errorf("未登录表单提交应跳回 /login，实际 %d -> %s", unauthW.Code, unauthW.Header().Get("Location"))
	}
}

func TestAuthorize_AndroidCustomSchemeHandoff(t *testing.T) {
	db, _, h, oauthService := setupOAuthHandlerTestDB(t)

	app, _, err := oauthService.CreateApplication(
		"Test<App>", []string{"myapp://auth/callback", "https://app.example.com/cb"}, []string{"openid"},
		false, "", "", "", false, false, "universal", false)
	if err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}

	user := &database.User{ID: "u_android_handoff", Username: "android_handoff_user", IsActive: true}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建用户失败: %v", err)
	}
	if err := oauthService.SaveConsent(user.ID, app.ID, "openid"); err != nil {
		t.Fatalf("保存预授权失败: %v", err)
	}

	androidUA := "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
	iosUA := "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"

	// A. Android UA + from_login=1 + 自定义 Scheme => 渲染安全唤起中转页 (200 HTML)
	reqA := httptest.NewRequest(http.MethodGet,
		"/api/oauth/authorize?client_id="+app.ClientID+
			"&redirect_uri="+url.QueryEscape("myapp://auth/callback")+
			"&response_type=code&scope=openid&state=s1&from_login=1", nil)
	reqA.Header.Set("User-Agent", androidUA)
	reqA = reqA.WithContext(context.WithValue(reqA.Context(), middleware.UserContextKey, user))
	wA := httptest.NewRecorder()
	h.Authorize(wA, reqA)

	if wA.Code != http.StatusOK {
		t.Fatalf("Android + from_login + 自定义Scheme 期望 200 HTML，实际 %d", wA.Code)
	}
	bodyA := wA.Body.String()
	if !strings.Contains(wA.Header().Get("Content-Type"), "text/html") {
		t.Errorf("Content-Type 应为 text/html，实际 %s", wA.Header().Get("Content-Type"))
	}
	if !strings.Contains(wA.Header().Get("Cache-Control"), "no-store") ||
		wA.Header().Get("X-Frame-Options") != "DENY" ||
		wA.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Errorf("缺少关键安全响应头: %+v", wA.Header())
	}
	if strings.Contains(bodyA, "ZgotmplZ") {
		t.Errorf("模板渲染出现 #ZgotmplZ，说明自定义 Scheme href 未通过 template.URL 放行")
	}
	if !strings.Contains(bodyA, `href="myapp://auth/callback?`) {
		t.Errorf("中转页未包含真实的自定义 Scheme 兜底链接: %s", bodyA)
	}
	if !strings.Contains(bodyA, "立即返回") {
		t.Errorf("中转页缺少手动返回按钮文案")
	}
	if strings.Contains(bodyA, "<App>") {
		t.Errorf("应用名未进行 HTML 转义，存在 XSS 风险")
	}

	// B. Android UA 但无 from_login=1 与 handoff=1 => 保持原生 302
	reqB := httptest.NewRequest(http.MethodGet,
		"/api/oauth/authorize?client_id="+app.ClientID+
			"&redirect_uri="+url.QueryEscape("myapp://auth/callback")+
			"&response_type=code&scope=openid&state=s2", nil)
	reqB.Header.Set("User-Agent", androidUA)
	reqB = reqB.WithContext(context.WithValue(reqB.Context(), middleware.UserContextKey, user))
	wB := httptest.NewRecorder()
	h.Authorize(wB, reqB)
	if wB.Code != http.StatusFound || !strings.HasPrefix(wB.Header().Get("Location"), "myapp://auth/callback?") {
		t.Errorf("非 from_login 请求应直接返回 302，实际 %d -> %s", wB.Code, wB.Header().Get("Location"))
	}

	// C. Android UA + from_login=1 + HTTPS App Links => 保持原生 302
	reqC := httptest.NewRequest(http.MethodGet,
		"/api/oauth/authorize?client_id="+app.ClientID+
			"&redirect_uri="+url.QueryEscape("https://app.example.com/cb")+
			"&response_type=code&scope=openid&state=s3&from_login=1", nil)
	reqC.Header.Set("User-Agent", androidUA)
	reqC = reqC.WithContext(context.WithValue(reqC.Context(), middleware.UserContextKey, user))
	wC := httptest.NewRecorder()
	h.Authorize(wC, reqC)
	if wC.Code != http.StatusFound || !strings.HasPrefix(wC.Header().Get("Location"), "https://app.example.com/cb?") {
		t.Errorf("HTTPS App Links 回调应保持 302，实际 %d -> %s", wC.Code, wC.Header().Get("Location"))
	}

	// D. iOS UA + from_login=1 + 自定义 Scheme => 保持原生 302
	reqD := httptest.NewRequest(http.MethodGet,
		"/api/oauth/authorize?client_id="+app.ClientID+
			"&redirect_uri="+url.QueryEscape("myapp://auth/callback")+
			"&response_type=code&scope=openid&state=s4&from_login=1", nil)
	reqD.Header.Set("User-Agent", iosUA)
	reqD = reqD.WithContext(context.WithValue(reqD.Context(), middleware.UserContextKey, user))
	wD := httptest.NewRecorder()
	h.Authorize(wD, reqD)
	if wD.Code != http.StatusFound || !strings.HasPrefix(wD.Header().Get("Location"), "myapp://auth/callback?") {
		t.Errorf("iOS ASWebAuthenticationSession 回调应保持 302，实际 %d -> %s", wD.Code, wD.Header().Get("Location"))
	}

	// E. 桌面 UA + 显式 handoff=1 + 自定义 Scheme => 渲染中转页
	reqE := httptest.NewRequest(http.MethodGet,
		"/api/oauth/authorize?client_id="+app.ClientID+
			"&redirect_uri="+url.QueryEscape("myapp://auth/callback")+
			"&response_type=code&scope=openid&state=s5&handoff=1", nil)
	reqE.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
	reqE = reqE.WithContext(context.WithValue(reqE.Context(), middleware.UserContextKey, user))
	wE := httptest.NewRecorder()
	h.Authorize(wE, reqE)
	if wE.Code != http.StatusOK || !strings.Contains(wE.Body.String(), `href="myapp://auth/callback?`) {
		t.Errorf("显式 handoff=1 应渲染中转页，实际 %d", wE.Code)
	}
}

func computeS256Challenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func TestOAuthDiscovery_RFC8414AndS256Only(t *testing.T) {
	db, cfg, h, oauthService := setupOAuthHandlerTestDB(t)

	checkMeta := func(path string) map[string]interface{} {
		w := httptest.NewRecorder()
		h.OIDCDiscovery(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != http.StatusOK {
			t.Fatalf("%s 期望 200，实际 %d", path, w.Code)
		}
		var meta map[string]interface{}
		if err := json.Unmarshal(w.Body.Bytes(), &meta); err != nil {
			t.Fatalf("%s 响应非合法 JSON: %v", path, err)
		}
		return meta
	}

	oidcMeta := checkMeta("/.well-known/openid-configuration")
	oauthMeta := checkMeta("/.well-known/oauth-authorization-server")

	oidcJSON, _ := json.Marshal(oidcMeta)
	oauthJSON, _ := json.Marshal(oauthMeta)
	if string(oidcJSON) != string(oauthJSON) {
		t.Fatalf("OIDC Discovery 与 RFC 8414 元数据内容不一致:\nOIDC=%s\nOAUTH=%s", oidcJSON, oauthJSON)
	}

	methods, ok := oauthMeta["code_challenge_methods_supported"].([]interface{})
	if !ok || len(methods) != 1 || methods[0] != "S256" {
		t.Fatalf("默认 code_challenge_methods_supported 期望仅含 [S256]，实际 %v", oauthMeta["code_challenge_methods_supported"])
	}

	for _, field := range []string{"revocation_endpoint_auth_methods_supported", "introspection_endpoint_auth_methods_supported"} {
		vals, ok := oauthMeta[field].([]interface{})
		if !ok || len(vals) != 2 || vals[0] != "client_secret_post" || vals[1] != "client_secret_basic" {
			t.Fatalf("%s 字段不符合预期: %v", field, oauthMeta[field])
		}
	}

	// 验证管理员系统设置默认返回 s256_only，并可切换为 allow_plain、拒绝非法值
	adminHandler := NewAdminHandler(nil, oauthService, nil, db, cfg, nil, nil, nil)
	wGet := httptest.NewRecorder()
	adminHandler.GetSystemSettings(wGet, httptest.NewRequest(http.MethodGet, "/api/admin/system-settings", nil))
	if wGet.Code != http.StatusOK {
		t.Fatalf("GetSystemSettings 期望 200，实际 %d: %s", wGet.Code, wGet.Body.String())
	}
	var settings map[string]string
	if err := json.Unmarshal(wGet.Body.Bytes(), &settings); err != nil {
		t.Fatalf("GetSystemSettings 响应非 JSON: %v", err)
	}
	if settings[service.SettingPKCEMethodPolicy] != service.PKCEPolicyS256Only {
		t.Fatalf("默认 pkce_method_policy 期望 %q，实际 %q", service.PKCEPolicyS256Only, settings[service.SettingPKCEMethodPolicy])
	}

	wBad := httptest.NewRecorder()
	badReq := httptest.NewRequest(http.MethodPut, "/api/admin/system-settings", strings.NewReader(`{"pkce_method_policy":"invalid_mode"}`))
	badReq.Header.Set("Content-Type", "application/json")
	adminHandler.UpdateSystemSettings(wBad, badReq)
	if wBad.Code != http.StatusBadRequest {
		t.Fatalf("非法 pkce_method_policy 期望返回 400，实际 %d: %s", wBad.Code, wBad.Body.String())
	}

	wAllow := httptest.NewRecorder()
	allowReq := httptest.NewRequest(http.MethodPut, "/api/admin/system-settings", strings.NewReader(`{"pkce_method_policy":"allow_plain"}`))
	allowReq.Header.Set("Content-Type", "application/json")
	adminHandler.UpdateSystemSettings(wAllow, allowReq)
	if wAllow.Code != http.StatusOK {
		t.Fatalf("切换 allow_plain 期望返回 200，实际 %d: %s", wAllow.Code, wAllow.Body.String())
	}
	for _, p := range []string{"/.well-known/openid-configuration", "/.well-known/oauth-authorization-server"} {
		meta := checkMeta(p)
		ms, ok := meta["code_challenge_methods_supported"].([]interface{})
		if !ok || len(ms) != 2 || ms[0] != "S256" || ms[1] != "plain" {
			t.Fatalf("%s 兼容 plain 模式下期望 [S256 plain]，实际 %v", p, meta["code_challenge_methods_supported"])
		}
	}

	// 切回 s256_only 后 Discovery 立即收敛为仅 ["S256"]
	wStrict := httptest.NewRecorder()
	strictReq := httptest.NewRequest(http.MethodPut, "/api/admin/system-settings", strings.NewReader(`{"pkce_method_policy":"s256_only"}`))
	strictReq.Header.Set("Content-Type", "application/json")
	adminHandler.UpdateSystemSettings(wStrict, strictReq)
	if wStrict.Code != http.StatusOK {
		t.Fatalf("切回 s256_only 期望返回 200，实际 %d: %s", wStrict.Code, wStrict.Body.String())
	}
	strictMeta := checkMeta("/.well-known/oauth-authorization-server")
	ms, ok := strictMeta["code_challenge_methods_supported"].([]interface{})
	if !ok || len(ms) != 1 || ms[0] != "S256" {
		t.Fatalf("切回 s256_only 后期望仅含 [S256]，实际 %v", strictMeta["code_challenge_methods_supported"])
	}
}

func TestPKCE_S256OnlyAndDowngradeProtection(t *testing.T) {
	db, _, h, oauthService := setupOAuthHandlerTestDB(t)

	cb := "https://client-a.example.com/callback"
	appA, secretA, err := oauthService.CreateApplication(
		"PKCE 测试应用 A", []string{cb}, []string{"openid", "profile", "email"},
		true, "", "", "", false, false, "universal", false)
	if err != nil {
		t.Fatalf("创建应用 A 失败: %v", err)
	}
	appB, secretB, err := oauthService.CreateApplication(
		"PKCE 测试应用 B", []string{"https://client-b.example.com/callback"}, []string{"openid"},
		true, "", "", "", false, false, "universal", false)
	if err != nil {
		t.Fatalf("创建应用 B 失败: %v", err)
	}

	user := &database.User{ID: "u_pkce_test", Username: "pkce_user", DisplayName: "PKCE 测试用户", IsActive: true}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}
	if err := oauthService.SaveConsent(user.ID, appA.ID, "openid profile email"); err != nil {
		t.Fatalf("预置授权记录失败: %v", err)
	}

	authorizeWith := func(extra url.Values) *httptest.ResponseRecorder {
		q := url.Values{}
		q.Set("client_id", appA.ClientID)
		q.Set("redirect_uri", cb)
		q.Set("response_type", "code")
		q.Set("scope", "openid profile email")
		q.Set("state", "pkce-state")
		for k, vs := range extra {
			for _, v := range vs {
				q.Add(k, v)
			}
		}
		req := httptest.NewRequest(http.MethodGet, "/api/oauth/authorize?"+q.Encode(), nil)
		req = req.WithContext(context.WithValue(req.Context(), middleware.UserContextKey, user))
		w := httptest.NewRecorder()
		h.Authorize(w, req)
		return w
	}

	exchangeToken := func(clientID, clientSecret, code, verifier string) *httptest.ResponseRecorder {
		form := url.Values{}
		form.Set("grant_type", "authorization_code")
		form.Set("client_id", clientID)
		form.Set("client_secret", clientSecret)
		form.Set("code", code)
		form.Set("redirect_uri", cb)
		if verifier != "" {
			form.Set("code_verifier", verifier)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/oauth/token", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		h.Token(w, req)
		return w
	}

	validVerifier := "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
	validChallenge := computeS256Challenge(validVerifier)

	// 1. 拒绝 plain、缺 method、缺 challenge 及非法格式 challenge
	invalidCases := []struct {
		name  string
		extra url.Values
	}{
		{"拒绝 plain 方法", url.Values{"code_challenge": {validChallenge}, "code_challenge_method": {"plain"}}},
		{"拒绝缺少 code_challenge_method", url.Values{"code_challenge": {validChallenge}}},
		{"拒绝仅传 method 缺 challenge", url.Values{"code_challenge_method": {"S256"}}},
		{"拒绝过短或非法格式 challenge", url.Values{"code_challenge": {"short!"}, "code_challenge_method": {"S256"}}},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			w := authorizeWith(tc.extra)
			if w.Code != http.StatusFound {
				t.Fatalf("期望 302 重定向带回错误，实际 %d: %s", w.Code, w.Body.String())
			}
			loc, err := url.Parse(w.Header().Get("Location"))
			if err != nil {
				t.Fatalf("重定向 Location 解析失败: %v", err)
			}
			if loc.Query().Get("error") != "invalid_request" {
				t.Errorf("期望 error=invalid_request，实际 %s", w.Header().Get("Location"))
			}
		})
	}

	// 2. 合法 S256 授权码：错误 verifier 失败、其他客户端 B 冒用失败、正确 verifier 成功
	wAuth := authorizeWith(url.Values{"code_challenge": {validChallenge}, "code_challenge_method": {"S256"}})
	locAuth, err := url.Parse(wAuth.Header().Get("Location"))
	if err != nil {
		t.Fatalf("授权重定向解析失败: %v", err)
	}
	s256Code := locAuth.Query().Get("code")
	if s256Code == "" {
		t.Fatalf("未返回授权码: %s", wAuth.Header().Get("Location"))
	}

	if wBad := exchangeToken(appA.ClientID, secretA, s256Code, "wrong-verifier-value-0123456789abcdefghijklmnopqrstuvwxyz"); wBad.Code != http.StatusBadRequest {
		t.Fatalf("错误 code_verifier 期望返回 400，实际 %d: %s", wBad.Code, wBad.Body.String())
	}
	if wOtherClient := exchangeToken(appB.ClientID, secretB, s256Code, validVerifier); wOtherClient.Code != http.StatusBadRequest {
		t.Fatalf("其他客户端冒用授权码期望返回 400，实际 %d: %s", wOtherClient.Code, wOtherClient.Body.String())
	}
	wOK := exchangeToken(appA.ClientID, secretA, s256Code, validVerifier)
	if wOK.Code != http.StatusOK {
		t.Fatalf("合法 S256 换码期望返回 200，实际 %d: %s", wOK.Code, wOK.Body.String())
	}
	var tokenResp map[string]interface{}
	if err := json.Unmarshal(wOK.Body.Bytes(), &tokenResp); err != nil {
		t.Fatalf("令牌响应非 JSON: %v", err)
	}
	if tokenResp["access_token"] == "" || tokenResp["id_token"] == "" {
		t.Fatalf("令牌响应缺少 access_token 或 id_token: %v", tokenResp)
	}

	// 3. PKCE 降级防护：授权时未传 PKCE，换码时却提交 code_verifier 必须拒绝
	wLegacyAuth1 := authorizeWith(url.Values{})
	locLegacy1, _ := url.Parse(wLegacyAuth1.Header().Get("Location"))
	legacyCode1 := locLegacy1.Query().Get("code")
	if wDowngrade := exchangeToken(appA.ClientID, secretA, legacyCode1, validVerifier); wDowngrade.Code != http.StatusBadRequest {
		t.Fatalf("未启用 PKCE 却提交 code_verifier 期望返回 400，实际 %d: %s", wDowngrade.Code, wDowngrade.Body.String())
	}

	// 4. 向后兼容：存量未传 PKCE 的机密客户端仍可正常换取令牌
	wLegacyAuth2 := authorizeWith(url.Values{})
	locLegacy2, _ := url.Parse(wLegacyAuth2.Header().Get("Location"))
	legacyCode2 := locLegacy2.Query().Get("code")
	if wLegacyOK := exchangeToken(appA.ClientID, secretA, legacyCode2, ""); wLegacyOK.Code != http.StatusOK {
		t.Fatalf("存量机密客户端不传 PKCE 期望兼容返回 200，实际 %d: %s", wLegacyOK.Code, wLegacyOK.Body.String())
	}

	// 5. 管理员切换为 allow_plain 兼容模式：支持 plain 及省略 method，仍拒绝 MD5 与降级攻击
	if err := db.Save(&database.SystemSetting{Key: service.SettingPKCEMethodPolicy, Value: service.PKCEPolicyAllowPlain, UpdatedAt: time.Now()}).Error; err != nil {
		t.Fatalf("切换 pkce_method_policy=allow_plain 失败: %v", err)
	}

	// 5a. 显式 plain
	plainVerifier := "plain-verifier-value-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-._~"
	wPlainAuth := authorizeWith(url.Values{"code_challenge": {plainVerifier}, "code_challenge_method": {"plain"}})
	locPlain, _ := url.Parse(wPlainAuth.Header().Get("Location"))
	plainCode := locPlain.Query().Get("code")
	if plainCode == "" {
		t.Fatalf("兼容模式下显式 plain 期望签发授权码，实际 %s", wPlainAuth.Header().Get("Location"))
	}
	if wPlainBad := exchangeToken(appA.ClientID, secretA, plainCode, "wrong-plain-verifier-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"); wPlainBad.Code != http.StatusBadRequest {
		t.Fatalf("兼容模式下错误 plain verifier 期望返回 400，实际 %d: %s", wPlainBad.Code, wPlainBad.Body.String())
	}
	if wPlainOK := exchangeToken(appA.ClientID, secretA, plainCode, plainVerifier); wPlainOK.Code != http.StatusOK {
		t.Fatalf("兼容模式下正确 plain verifier 期望返回 200，实际 %d: %s", wPlainOK.Code, wPlainOK.Body.String())
	}

	// 5b. 省略 code_challenge_method 默认按 plain 处理
	wOmitAuth := authorizeWith(url.Values{"code_challenge": {plainVerifier}})
	locOmit, _ := url.Parse(wOmitAuth.Header().Get("Location"))
	omitCode := locOmit.Query().Get("code")
	if omitCode == "" {
		t.Fatalf("兼容模式下省略 method 期望签发授权码，实际 %s", wOmitAuth.Header().Get("Location"))
	}
	if wOmitOK := exchangeToken(appA.ClientID, secretA, omitCode, plainVerifier); wOmitOK.Code != http.StatusOK {
		t.Fatalf("兼容模式下省略 method 正确 verifier 期望返回 200，实际 %d: %s", wOmitOK.Code, wOmitOK.Body.String())
	}

	// 5c. 兼容模式下依然拒绝未知算法与 S256
	wMD5 := authorizeWith(url.Values{"code_challenge": {validChallenge}, "code_challenge_method": {"MD5"}})
	locMD5, _ := url.Parse(wMD5.Header().Get("Location"))
	if locMD5.Query().Get("error") != "invalid_request" {
		t.Fatalf("兼容模式下 MD5 应返回 invalid_request，实际 %s", wMD5.Header().Get("Location"))
	}
	wS256Compat := authorizeWith(url.Values{"code_challenge": {validChallenge}, "code_challenge_method": {"S256"}})
	locS256Compat, _ := url.Parse(wS256Compat.Header().Get("Location"))
	if wOK := exchangeToken(appA.ClientID, secretA, locS256Compat.Query().Get("code"), validVerifier); wOK.Code != http.StatusOK {
		t.Fatalf("兼容模式下 S256 仍应返回 200，实际 %d: %s", wOK.Code, wOK.Body.String())
	}

	// 5d. 兼容模式下仍保留 PKCE 降级防护
	wLegacyCompat := authorizeWith(url.Values{})
	locLegacyCompat, _ := url.Parse(wLegacyCompat.Header().Get("Location"))
	if wDowngrade := exchangeToken(appA.ClientID, secretA, locLegacyCompat.Query().Get("code"), plainVerifier); wDowngrade.Code != http.StatusBadRequest {
		t.Fatalf("兼容模式下未启用 PKCE 却提交 code_verifier 应返回 400，实际 %d: %s", wDowngrade.Code, wDowngrade.Body.String())
	}

	// 6. 切回 s256_only 后立即再次拒绝 plain
	if err := db.Save(&database.SystemSetting{Key: service.SettingPKCEMethodPolicy, Value: service.PKCEPolicyS256Only, UpdatedAt: time.Now()}).Error; err != nil {
		t.Fatalf("切回 pkce_method_policy=s256_only 失败: %v", err)
	}
	wPlainBlocked := authorizeWith(url.Values{"code_challenge": {plainVerifier}, "code_challenge_method": {"plain"}})
	locPlainBlocked, _ := url.Parse(wPlainBlocked.Header().Get("Location"))
	if locPlainBlocked.Query().Get("error") != "invalid_request" {
		t.Fatalf("切回 s256_only 后 plain 应再次被拒，实际 %s", wPlainBlocked.Header().Get("Location"))
	}
}
