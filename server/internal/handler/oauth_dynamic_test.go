package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"sso-server/internal/database"
	"sso-server/internal/service"
)

// setupDynamicRegHandler 构建一个仅用于动态注册测试的 OAuthHandler。
// 复用 setupFullTestDB 的内存库（已迁移 Application/SystemSetting/AuditLog 表）。
func setupDynamicRegHandler(t *testing.T) (*OAuthHandler, *service.OAuthService) {
	t.Helper()
	db, cfg, _, oauthService := setupFullTestDB(t)
	ipService := service.NewIPService("", "")
	authService := service.NewAuthService(db, cfg.SessionExpiry, ipService)
	tokenService := service.NewTokenService(db, cfg)
	h := NewOAuthHandler(oauthService, tokenService, authService, db, cfg)
	return h, oauthService
}

// setDynamicRegEnabled 写入 allow_dynamic_registration 系统设置。
func setDynamicRegEnabled(t *testing.T, h *OAuthHandler, enabled bool) {
	t.Helper()
	val := "false"
	if enabled {
		val = "true"
	}
	setting := database.SystemSetting{Key: "allow_dynamic_registration", Value: val}
	if err := h.db.Save(&setting).Error; err != nil {
		t.Fatalf("写入设置失败: %v", err)
	}
}

func postRegister(h *OAuthHandler, body string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/oauth/register", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	h.RegisterClient(w, req)
	return w
}

// TestRegisterClient_DisabledByDefault 验证默认关闭时注册端点返回 403。
func TestRegisterClient_DisabledByDefault(t *testing.T) {
	h, _ := setupDynamicRegHandler(t)
	// 显式清除设置，确保测的是「未配置」语义（共享内存库可能被其他测试写入 true）
	h.db.Where("key = ?", "allow_dynamic_registration").Delete(&database.SystemSetting{})

	w := postRegister(h, `{"redirect_uris":["https://mcp.example.com/cb"],"client_name":"X"}`)

	if w.Code != http.StatusForbidden {
		t.Fatalf("默认关闭时应返回 403，实际 %d：%s", w.Code, w.Body.String())
	}
	var body map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应非 JSON: %v", err)
	}
	if body["error"] != "access_denied" {
		t.Errorf("error 字段应为 access_denied，实际 %q", body["error"])
	}
}

// TestRegisterClient_EnabledConfidential 验证开启后机密客户端注册成功、下发 secret、审计留痕。
func TestRegisterClient_EnabledConfidential(t *testing.T) {
	h, _ := setupDynamicRegHandler(t)
	setDynamicRegEnabled(t, h, true)

	w := postRegister(h, `{
		"redirect_uris":["https://mcp.example.com/callback"],
		"client_name":"My MCP Client",
		"token_endpoint_auth_method":"client_secret_post",
		"scope":"openid profile"
	}`)

	if w.Code != http.StatusCreated {
		t.Fatalf("开启后机密客户端应注册成功返回 201，实际 %d：%s", w.Code, w.Body.String())
	}
	var resp map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("响应非 JSON: %v", err)
	}
	if cid, _ := resp["client_id"].(string); cid == "" {
		t.Error("应返回 client_id")
	}
	if secret, _ := resp["client_secret"].(string); secret == "" {
		t.Error("机密客户端应返回明文 client_secret")
	}
	if resp["token_endpoint_auth_method"] != "client_secret_post" {
		t.Errorf("token_endpoint_auth_method 应回显 client_secret_post，实际 %v", resp["token_endpoint_auth_method"])
	}

	// 审计：应留下一条 dynamic_client_register 记录
	var auditCount int64
	h.db.Model(&database.AuditLog{}).Where("action = ?", "dynamic_client_register").Count(&auditCount)
	if auditCount != 1 {
		t.Errorf("应记录 1 条动态注册审计，实际 %d", auditCount)
	}
}

// TestRegisterClient_EnabledPublic 验证开启后公开客户端注册成功、不下发 secret。
func TestRegisterClient_EnabledPublic(t *testing.T) {
	h, _ := setupDynamicRegHandler(t)
	setDynamicRegEnabled(t, h, true)

	w := postRegister(h, `{
		"redirect_uris":["http://localhost:3000/callback"],
		"client_name":"Public SPA",
		"token_endpoint_auth_method":"none"
	}`)

	if w.Code != http.StatusCreated {
		t.Fatalf("公开客户端应注册成功返回 201，实际 %d：%s", w.Code, w.Body.String())
	}
	var resp map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("响应非 JSON: %v", err)
	}
	if _, hasSecret := resp["client_secret"]; hasSecret {
		t.Error("公开客户端（auth_method=none）不应下发 client_secret")
	}
}

// TestRegisterClient_InvalidMetadata 验证开启后非法入参返回 400 invalid_client_metadata。
func TestRegisterClient_InvalidMetadata(t *testing.T) {
	h, _ := setupDynamicRegHandler(t)
	setDynamicRegEnabled(t, h, true)

	cases := []struct {
		name string
		body string
	}{
		{"缺 redirect_uris", `{"client_name":"X"}`},
		{"非法 redirect_uri", `{"redirect_uris":["not-a-url"],"client_name":"X"}`},
		{"空 JSON", `{}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			w := postRegister(h, c.body)
			if w.Code != http.StatusBadRequest {
				t.Fatalf("非法入参应返回 400，实际 %d：%s", w.Code, w.Body.String())
			}
			var resp map[string]string
			if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
				t.Fatalf("响应非 JSON: %v", err)
			}
			if resp["error"] != "invalid_client_metadata" {
				t.Errorf("error 应为 invalid_client_metadata，实际 %q", resp["error"])
			}
		})
	}
}

// TestOIDCDiscovery_RegistrationEndpoint 验证 discovery 文档按开关动态暴露 registration_endpoint。
func TestOIDCDiscovery_RegistrationEndpoint(t *testing.T) {
	h, _ := setupDynamicRegHandler(t)

	// 关闭时不应暴露 registration_endpoint
	setDynamicRegEnabled(t, h, false)
	w := httptest.NewRecorder()
	h.OIDCDiscovery(w, httptest.NewRequest(http.MethodGet, "/.well-known/openid-configuration", nil))
	var disc map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &disc); err != nil {
		t.Fatalf("discovery 响应非 JSON: %v", err)
	}
	if _, exists := disc["registration_endpoint"]; exists {
		t.Error("关闭动态注册时 discovery 不应暴露 registration_endpoint")
	}

	// 开启时应暴露 registration_endpoint
	setDynamicRegEnabled(t, h, true)
	w = httptest.NewRecorder()
	h.OIDCDiscovery(w, httptest.NewRequest(http.MethodGet, "/.well-known/openid-configuration", nil))
	if err := json.Unmarshal(w.Body.Bytes(), &disc); err != nil {
		t.Fatalf("discovery 响应非 JSON: %v", err)
	}
	if ep, _ := disc["registration_endpoint"].(string); !strings.HasSuffix(ep, "/api/oauth/register") {
		t.Errorf("开启动态注册时 discovery 应暴露 /api/oauth/register，实际 %v", disc["registration_endpoint"])
	}
}
