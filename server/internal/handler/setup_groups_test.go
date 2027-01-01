package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
	"github.com/golang-jwt/jwt/v5"
)

func TestSetupWizardFlowAndGuard(t *testing.T) {
	db, cfg, _, oauthService := setupOAuthHandlerTestDB(t)
	tmpDir := t.TempDir()
	tokenFile := filepath.Join(tmpDir, "setup_token.txt")
	const setupToken = "test_setup_token_0123456789abcdef"
	if err := os.WriteFile(tokenFile, []byte(setupToken+"\n"), 0o600); err != nil {
		t.Fatalf("写入测试 setup token 失败: %v", err)
	}

	userSvc := service.NewUserService(db, nil)
	tokenSvc := service.NewTokenService(db, cfg)
	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, cfg.SessionExpiry, ipSvc)
	adminHandler := NewAdminHandler(userSvc, oauthService, nil, db, cfg, ipSvc, tokenSvc, authSvc)
	adminHandler.ConfigureSetupWizard(setupToken, tokenFile)

	// 1. 无论是否带代理头，只要未初始化，require_token 必须恒为 true（防 Next.js rewrites 绕过）
	reqLoopback := httptest.NewRequest(http.MethodGet, "/api/setup/status", nil)
	reqLoopback.RemoteAddr = "127.0.0.1:54321"
	wLoop := httptest.NewRecorder()
	adminHandler.GetSetupStatus(wLoop, reqLoopback)
	if wLoop.Code != http.StatusOK {
		t.Fatalf("本机 GetSetupStatus 应返回 200，实际 %d", wLoop.Code)
	}
	var loopResp map[string]bool
	_ = json.Unmarshal(wLoop.Body.Bytes(), &loopResp)
	if !loopResp["needs_setup"] || !loopResp["require_token"] {
		t.Fatalf("即使本机回环直连也必须要求 setup_token，实际 %+v", loopResp)
	}

	reqStatus := httptest.NewRequest(http.MethodGet, "/api/setup/status", nil)
	reqStatus.RemoteAddr = "127.0.0.1:54321"
	reqStatus.Header.Set("X-Forwarded-For", "203.0.113.10")
	wStatus := httptest.NewRecorder()
	adminHandler.GetSetupStatus(wStatus, reqStatus)
	if wStatus.Code != http.StatusOK {
		t.Fatalf("GetSetupStatus 应返回 200，实际 %d", wStatus.Code)
	}
	var statusResp map[string]bool
	_ = json.Unmarshal(wStatus.Body.Bytes(), &statusResp)
	if !statusResp["needs_setup"] || !statusResp["require_token"] {
		t.Fatalf("空库远程访问应返回 needs_setup=true & require_token=true，实际 %+v", statusResp)
	}

	// 2. 本机回环未传 setup_token 或错误令牌都必须被 403 INVALID_SETUP_TOKEN 拒绝
	noTokBody := `{"email":"owner@example.com","password":"Str0ng!Password"}`
	reqNoTok := httptest.NewRequest(http.MethodPost, "/api/setup/init", bytes.NewBufferString(noTokBody))
	reqNoTok.RemoteAddr = "127.0.0.1:12345"
	wNoTok := httptest.NewRecorder()
	adminHandler.InitSetup(wNoTok, reqNoTok)
	if wNoTok.Code != http.StatusForbidden || !strings.Contains(wNoTok.Body.String(), "INVALID_SETUP_TOKEN") {
		t.Fatalf("本机未传令牌也应返回 403 INVALID_SETUP_TOKEN，实际 %d: %s", wNoTok.Code, wNoTok.Body.String())
	}

	badBody := `{"setup_token":"wrong","email":"owner@example.com","password":"Str0ng!Password"}`
	reqBad := httptest.NewRequest(http.MethodPost, "/api/setup/init", bytes.NewBufferString(badBody))
	reqBad.RemoteAddr = "198.51.100.5:12345"
	wBad := httptest.NewRecorder()
	adminHandler.InitSetup(wBad, reqBad)
	if wBad.Code != http.StatusForbidden || !strings.Contains(wBad.Body.String(), "INVALID_SETUP_TOKEN") {
		t.Fatalf("错误令牌应返回 403 INVALID_SETUP_TOKEN，实际 %d: %s", wBad.Code, wBad.Body.String())
	}

	// 3. 正确 setup_token 创建内置超管 admin 并热写入品牌配置
	okBody := `{
		"setup_token":"` + setupToken + `",
		"email":"owner@example.com",
		"display_name":"Site Owner",
		"password":"Str0ng!Password",
		"brand_name":"Demo SSO",
		"site_title":"Demo Portal",
		"frontend_url":"https://sso.example.com"
	}`
	reqOK := httptest.NewRequest(http.MethodPost, "/api/setup/init", bytes.NewBufferString(okBody))
	reqOK.RemoteAddr = "198.51.100.5:12345"
	wOK := httptest.NewRecorder()
	adminHandler.InitSetup(wOK, reqOK)
	if wOK.Code != http.StatusOK {
		t.Fatalf("合法初始化应返回 200，实际 %d: %s", wOK.Code, wOK.Body.String())
	}

	var admin database.User
	if err := db.Where("username = ?", "admin").First(&admin).Error; err != nil {
		t.Fatalf("应创建 username=admin 的内置超管: %v", err)
	}
	if admin.Role != "admin" || admin.Email != "owner@example.com" {
		t.Fatalf("内置超管字段不符合预期: %+v", admin)
	}
	if _, err := os.Stat(tokenFile); !os.IsNotExist(err) {
		t.Fatalf("初始化完成后应自动删除 setup_token.txt")
	}

	// 4. 二次调用必须返回 403 SETUP_COMPLETED 防重入
	reqAgain := httptest.NewRequest(http.MethodPost, "/api/setup/init", bytes.NewBufferString(okBody))
	reqAgain.RemoteAddr = "127.0.0.1:12345"
	wAgain := httptest.NewRecorder()
	adminHandler.InitSetup(wAgain, reqAgain)
	if wAgain.Code != http.StatusForbidden || !strings.Contains(wAgain.Body.String(), "SETUP_COMPLETED") {
		t.Fatalf("重复初始化应返回 403 SETUP_COMPLETED，实际 %d: %s", wAgain.Code, wAgain.Body.String())
	}
}

func TestOIDCGroupsAndRolesClaims(t *testing.T) {
	db, cfg, oauthHandler, oauthService := setupOAuthHandlerTestDB(t)
	tokenSvc := service.NewTokenService(db, cfg)
	userSvc := service.NewUserService(db, nil)
	adminHandler := NewAdminHandler(userSvc, oauthService, nil, db, cfg, nil, tokenSvc, nil)

	user := &database.User{
		ID:            "user-groups-1",
		Username:      "alice",
		DisplayName:   "Alice",
		Email:         "alice@example.com",
		EmailVerified: true,
		Role:          "user",
		IsActive:      true,
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	// 通过管理端 UpdateUser 设置用户组（测试中文逗号去重归一化，携带管理员操作者上下文）
	actor := &database.User{ID: "actor-admin", Username: "admin", Email: "admin@sso.local", Role: "admin", IsActive: true}
	r := chi.NewRouter()
	r.Put("/api/admin/users/{id}", adminHandler.UpdateUser)
	reqUpd := httptest.NewRequest(http.MethodPut, "/api/admin/users/"+user.ID, bytes.NewBufferString(`{"groups":"admins，ops, admins, family"}`))
	reqUpd = reqUpd.WithContext(context.WithValue(reqUpd.Context(), middleware.UserContextKey, actor))
	wUpd := httptest.NewRecorder()
	r.ServeHTTP(wUpd, reqUpd)
	if wUpd.Code != http.StatusOK {
		t.Fatalf("更新用户组应返回 200，实际 %d: %s", wUpd.Code, wUpd.Body.String())
	}

	var refreshed database.User
	db.First(&refreshed, "id = ?", user.ID)
	if refreshed.Groups != "admins,ops,family" {
		t.Fatalf("归一化用户组不符合预期，实际 %q", refreshed.Groups)
	}

	// ID Token 包含 role/roles/groups
	idTok, err := tokenSvc.GenerateIDToken(&refreshed, "test-client", "sid-1", "nonce-1")
	if err != nil {
		t.Fatalf("签发 ID Token 失败: %v", err)
	}
	parsed, _, err := jwt.NewParser().ParseUnverified(idTok, jwt.MapClaims{})
	if err != nil {
		t.Fatalf("解析 ID Token 失败: %v", err)
	}
	claims := parsed.Claims.(jwt.MapClaims)
	groupsClaim, ok := claims["groups"].([]interface{})
	if !ok || len(groupsClaim) != 3 || groupsClaim[0] != "admins" || groupsClaim[1] != "ops" || groupsClaim[2] != "family" {
		t.Fatalf("ID Token groups 声明异常: %#v", claims["groups"])
	}
	rolesClaim, ok := claims["roles"].([]interface{})
	if !ok || len(rolesClaim) != 1 || rolesClaim[0] != "user" {
		t.Fatalf("ID Token roles 声明异常: %#v", claims["roles"])
	}

	// UserInfo 端点返回 groups 与 roles
	reqUI := httptest.NewRequest(http.MethodGet, "/api/oauth/userinfo", nil)
	reqUI = reqUI.WithContext(context.WithValue(reqUI.Context(), middleware.UserContextKey, &refreshed))
	wUI := httptest.NewRecorder()
	oauthHandler.UserInfoEndpoint(wUI, reqUI)
	if wUI.Code != http.StatusOK || !strings.Contains(wUI.Body.String(), `"groups":["admins","ops","family"]`) {
		t.Fatalf("UserInfo 应包含 groups，实际 %d: %s", wUI.Code, wUI.Body.String())
	}

	// Discovery 声明 groups scope 与 claims
	wDisc := httptest.NewRecorder()
	oauthHandler.OIDCDiscovery(wDisc, httptest.NewRequest(http.MethodGet, "/.well-known/openid-configuration", nil))
	if !strings.Contains(wDisc.Body.String(), `"groups"`) || !strings.Contains(wDisc.Body.String(), `"roles"`) {
		t.Fatalf("OIDC Discovery 应包含 groups 与 roles: %s", wDisc.Body.String())
	}

	// Metrics 端点在直连回环地址输出标准 Prometheus 指标，但带代理转发头且无 Token 时必须 403
	mc := NewMetricsCollector(db)
	reqM := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	reqM.RemoteAddr = "127.0.0.1:43210"
	wM := httptest.NewRecorder()
	mc.ServeHTTP(wM, reqM)
	if wM.Code != http.StatusOK || !strings.Contains(wM.Body.String(), "sso_up 1") || !strings.Contains(wM.Body.String(), "sso_users_total 1") {
		t.Fatalf("/metrics 输出不符合预期 %d: %s", wM.Code, wM.Body.String())
	}

	reqMProxy := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	reqMProxy.RemoteAddr = "127.0.0.1:43210"
	reqMProxy.Header.Set("X-Forwarded-For", "203.0.113.9")
	wMProxy := httptest.NewRecorder()
	mc.ServeHTTP(wMProxy, reqMProxy)
	if wMProxy.Code != http.StatusForbidden {
		t.Fatalf("未配置 METRICS_TOKEN 时携带 X-Forwarded-For 访问 /metrics 必须返回 403，实际 %d", wMProxy.Code)
	}
}

func TestOAuthAuthRequestCookieIntegrityAndScopeGuard(t *testing.T) {
	db, _, oauthHandler, oauthService := setupOAuthHandlerTestDB(t)
	app, _, err := oauthService.CreateApplication(
		"Cookie 安全测试应用",
		[]string{"https://app.example.com/callback"},
		[]string{"openid", "profile"},
		true, "", "", "https://app.example.com", false, false, "universal", false,
	)
	if err != nil {
		t.Fatalf("创建测试应用失败: %v", err)
	}
	user := &database.User{
		ID:            "user-cookie-1",
		Username:      "bob",
		DisplayName:   "Bob",
		Email:         "bob@example.com",
		EmailVerified: true,
		Role:          "user",
		IsActive:      true,
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	// 1. 手造未签名明文 JSON Cookie 必须被拦截
	rawJSON := `{"client_id":"` + app.ClientID + `","redirect_uri":"https://evil.example.com/cb","scope":"openid","state":"s1"}`
	reqPlain := httptest.NewRequest(http.MethodPost, "/api/oauth/consent/approve",
		bytes.NewBufferString(`{"client_id":"`+app.ClientID+`","state":"s1","scopes":["openid"]}`))
	reqPlain.Header.Set("Content-Type", "application/json")
	reqPlain.AddCookie(&http.Cookie{Name: "oauth_auth_request", Value: rawJSON})
	reqPlain = reqPlain.WithContext(context.WithValue(reqPlain.Context(), middleware.UserContextKey, user))
	wPlain := httptest.NewRecorder()
	oauthHandler.ApproveConsent(wPlain, reqPlain)
	if wPlain.Code != http.StatusBadRequest {
		t.Fatalf("未签名明文 oauth_auth_request Cookie 应返回 400，实际 %d: %s", wPlain.Code, wPlain.Body.String())
	}

	// 2. 签名被篡改的 Cookie 必须被拦截
	validCookie, err := oauthHandler.encodeOAuthAuthRequestCookie(oauthAuthRequest{
		ClientID:    app.ClientID,
		RedirectURI: "https://app.example.com/callback",
		Scope:       "openid",
		State:       "s2",
	})
	if err != nil {
		t.Fatalf("编码签名 Cookie 失败: %v", err)
	}
	tampered := validCookie[:len(validCookie)-1] + "0"
	if tampered == validCookie {
		tampered = validCookie[:len(validCookie)-1] + "1"
	}
	reqTampered := httptest.NewRequest(http.MethodPost, "/api/oauth/consent/approve",
		bytes.NewBufferString(`{"client_id":"`+app.ClientID+`","state":"s2","scopes":["openid"]}`))
	reqTampered.Header.Set("Content-Type", "application/json")
	reqTampered.AddCookie(&http.Cookie{Name: "oauth_auth_request", Value: tampered})
	reqTampered = reqTampered.WithContext(context.WithValue(reqTampered.Context(), middleware.UserContextKey, user))
	wTampered := httptest.NewRecorder()
	oauthHandler.ApproveConsent(wTampered, reqTampered)
	if wTampered.Code != http.StatusBadRequest {
		t.Fatalf("签名被篡改的 Cookie 应返回 400，实际 %d: %s", wTampered.Code, wTampered.Body.String())
	}

	// 3. 合法签名 Cookie 但在 ApproveConsent 中越权申请未授权的 email/groups scope 必须被拦截
	reqScope := httptest.NewRequest(http.MethodPost, "/api/oauth/consent/approve",
		bytes.NewBufferString(`{"client_id":"`+app.ClientID+`","state":"s2","scopes":["openid","email"]}`))
	reqScope.Header.Set("Content-Type", "application/json")
	reqScope.AddCookie(&http.Cookie{Name: "oauth_auth_request", Value: validCookie})
	reqScope = reqScope.WithContext(context.WithValue(reqScope.Context(), middleware.UserContextKey, user))
	wScope := httptest.NewRecorder()
	oauthHandler.ApproveConsent(wScope, reqScope)
	if wScope.Code != http.StatusBadRequest || !strings.Contains(wScope.Body.String(), "超出应用允许范围") {
		t.Fatalf("越权 scope 申请应返回 400，实际 %d: %s", wScope.Code, wScope.Body.String())
	}

	// 4. 合法签名 Cookie + 未注册回调 URI 在 ApproveConsent 中应被二次拦截
	badRedirCookie, _ := oauthHandler.encodeOAuthAuthRequestCookie(oauthAuthRequest{
		ClientID:    app.ClientID,
		RedirectURI: "https://evil.example.com/callback",
		Scope:       "openid",
		State:       "s3",
	})
	reqRedir := httptest.NewRequest(http.MethodPost, "/api/oauth/consent/approve",
		bytes.NewBufferString(`{"client_id":"`+app.ClientID+`","state":"s3","scopes":["openid"]}`))
	reqRedir.Header.Set("Content-Type", "application/json")
	reqRedir.AddCookie(&http.Cookie{Name: "oauth_auth_request", Value: badRedirCookie})
	reqRedir = reqRedir.WithContext(context.WithValue(reqRedir.Context(), middleware.UserContextKey, user))
	wRedir := httptest.NewRecorder()
	oauthHandler.ApproveConsent(wRedir, reqRedir)
	if wRedir.Code != http.StatusBadRequest || !strings.Contains(wRedir.Body.String(), "重定向 URI") {
		t.Fatalf("非法回调 URI 应被二次拦截返回 400，实际 %d: %s", wRedir.Code, wRedir.Body.String())
	}
}

func TestOIDCIssuerCustomUsernameAndScopeMinimization(t *testing.T) {
	db, cfg, oauthHandler, oauthService := setupOAuthHandlerTestDB(t)
	tokenSvc := service.NewTokenService(db, cfg)

	if err := db.Save(&database.SystemSetting{Key: "frontend_url", Value: "https://sso.demo.example"}).Error; err != nil {
		t.Fatalf("保存 frontend_url 失败: %v", err)
	}

	app, _, err := oauthService.CreateApplication(
		"Gitea 测试",
		[]string{"https://git.demo.example/callback"},
		[]string{"openid", "profile", "email"},
		true, "", "", "https://git.demo.example", false, false, "universal", false,
	)
	if err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}
	if _, err := oauthService.UpdateApplicationOIDCOptions(app.ID, true); err != nil {
		t.Fatalf("开启 prefer_custom_username 失败: %v", err)
	}

	user := &database.User{
		ID:            "uuid-user-oidc-1",
		Username:      "charlie",
		DisplayName:   "Charlie",
		Email:         "charlie@demo.example",
		EmailVerified: true,
		Phone:         "13800001111",
		Role:          "user",
		Groups:        "devs",
		IsActive:      true,
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建用户失败: %v", err)
	}

	// 1. Access Token 的 iss 必须与 OIDC Discovery issuer 一致
	at, err := tokenSvc.GenerateAccessTokenWithScope(user, "sid-oidc", app.ClientID, "openid")
	if err != nil {
		t.Fatalf("签发 Access Token 失败: %v", err)
	}
	parsedAT, _, err := jwt.NewParser().ParseUnverified(at, jwt.MapClaims{})
	if err != nil {
		t.Fatalf("解析 Access Token 失败: %v", err)
	}
	if iss := parsedAT.Claims.(jwt.MapClaims)["iss"]; iss != "https://sso.demo.example" {
		t.Fatalf("Access Token iss 应与 Discovery 一致为 https://sso.demo.example，实际 %v", iss)
	}

	// 2. ID Token 在 prefer_custom_username=true 且 scope="openid" 时：preferred_username 返回可读名，且裁剪 email/name/groups
	idTok, err := tokenSvc.GenerateIDTokenWithScope(user, app.ClientID, "sid-oidc", "n1", "openid")
	if err != nil {
		t.Fatalf("签发 ID Token 失败: %v", err)
	}
	parsedID, _, err := jwt.NewParser().ParseUnverified(idTok, jwt.MapClaims{})
	if err != nil {
		t.Fatalf("解析 ID Token 失败: %v", err)
	}
	ic := parsedID.Claims.(jwt.MapClaims)
	if ic["sub"] != user.ID || ic["preferred_username"] != "charlie" {
		t.Fatalf("sub 应保持 UUID 且 preferred_username 返回 charlie，实际 sub=%v pref=%v", ic["sub"], ic["preferred_username"])
	}
	if _, hasEmail := ic["email"]; hasEmail {
		t.Fatalf("scope=openid 不应泄露 email 声明: %#v", ic)
	}
	if _, hasGroups := ic["groups"]; hasGroups {
		t.Fatalf("scope=openid 不应泄露 groups 声明: %#v", ic)
	}

	// 3. UserInfo 在 prefer_custom_username=true 且 scope="openid" 时同样返回 charlie 并裁剪敏感字段
	reqUI := httptest.NewRequest(http.MethodGet, "/api/oauth/userinfo", nil)
	ctx := context.WithValue(reqUI.Context(), middleware.UserContextKey, user)
	ctx = context.WithValue(ctx, middleware.AuthMetaContextKey, middleware.AuthMeta{
		IsThirdPartyToken: true,
		Audience:          app.ClientID,
		Scope:             "openid",
	})
	wUI := httptest.NewRecorder()
	oauthHandler.UserInfoEndpoint(wUI, reqUI.WithContext(ctx))
	if wUI.Code != http.StatusOK {
		t.Fatalf("UserInfo 应返回 200，实际 %d", wUI.Code)
	}
	body := wUI.Body.String()
	if !strings.Contains(body, `"preferred_username":"charlie"`) || strings.Contains(body, "charlie@demo.example") || strings.Contains(body, "13800001111") {
		t.Fatalf("UserInfo 映射或最小授权裁剪不符合预期: %s", body)
	}

	// 4. RefreshToken 刷新后必须严格保留原始 scope（openid），严禁放大回空 scope 全权令牌
	rawRT, err := tokenSvc.GenerateRefreshTokenWithSessionAndScope(user, app.ID, "", "openid")
	if err != nil {
		t.Fatalf("生成带 scope 的 refresh_token 失败: %v", err)
	}
	if _, _, _, err := tokenSvc.RefreshAccessTokenWithScope(rawRT, "openid email"); err != service.ErrInvalidScope {
		t.Fatalf("刷新时请求放大 scope 应返回 ErrInvalidScope，实际 %v", err)
	}
	newAT, _, effScope, err := tokenSvc.RefreshAccessTokenWithScope(rawRT, "")
	if err != nil || effScope != "openid" {
		t.Fatalf("刷新令牌应保留 openid scope，实际 scope=%q err=%v", effScope, err)
	}
	parsedNewAT, _, err := jwt.NewParser().ParseUnverified(newAT, jwt.MapClaims{})
	if err != nil || parsedNewAT.Claims.(jwt.MapClaims)["scope"] != "openid" {
		t.Fatalf("刷新后的 Access Token 必须保持 scope=openid: err=%v", err)
	}
}
