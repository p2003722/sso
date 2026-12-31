package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"sso-server/internal/database"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
)

func TestAuthorize_BrowserHTMLNegotiation(t *testing.T) {
	db, cfg, _, oauthService := setupFullTestDB(t)
	ipService := service.NewIPService("", "")
	authService := service.NewAuthService(db, cfg.SessionExpiry, ipService)
	tokenService := service.NewTokenService(db, cfg)
	h := NewOAuthHandler(oauthService, tokenService, authService, db, cfg)

	req := httptest.NewRequest(http.MethodGet, "/api/oauth/authorize?client_id=not_exist&response_type=code", nil)
	req.Header.Set("Accept", "text/html,application/xhtml+xml")
	w := httptest.NewRecorder()
	h.Authorize(w, req)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("期望 400，实际 %d", w.Code)
	}
	if ct := w.Header().Get("Content-Type"); !strings.Contains(ct, "text/html") {
		t.Fatalf("浏览器请求应返回 text/html，实际 %q", ct)
	}
	if !strings.Contains(w.Body.String(), "prefers-color-scheme: dark") {
		t.Fatalf("错误页缺少暗色模式适配样式")
	}
	if !strings.Contains(w.Body.String(), "应用不存在") {
		t.Fatalf("错误页缺少中文错误说明: %s", w.Body.String())
	}
}

func TestSessionRawTokenSeparatedFromID(t *testing.T) {
	db, cfg, _, _ := setupFullTestDB(t)
	ipService := service.NewIPService("", "")
	authService := service.NewAuthService(db, cfg.SessionExpiry, ipService)
	tokenService := service.NewTokenService(db, cfg)

	user := &database.User{ID: "u_sid_test", Username: "sid_user", Email: "sid@test.com", IsActive: true}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建用户失败: %v", err)
	}
	sess, err := authService.CreateSessionWithOptions(user.ID, "127.0.0.1", "TestUA", "dev1", service.SessionCreateOptions{
		SessionType: service.SessionTypePortal,
	})
	if err != nil {
		t.Fatalf("创建会话失败: %v", err)
	}
	if sess.RawToken == "" || sess.RawToken == sess.TokenHash {
		t.Fatalf("RawToken 应与持久化哈希 TokenHash 分离")
	}
	accessToken, err := tokenService.GenerateAccessToken(user, sess.ID, "")
	if err != nil {
		t.Fatalf("签发 JWT 失败: %v", err)
	}
	claims, err := tokenService.ValidateAccessToken(accessToken)
	if err != nil {
		t.Fatalf("解析 JWT 失败: %v", err)
	}
	if claims.SessionID != sess.ID || claims.SessionID == sess.RawToken {
		t.Fatalf("JWT sid 必须等于 session.ID 且不得泄露 RawToken: sid=%q id=%q", claims.SessionID, sess.ID)
	}
}

func TestUserOrderDTO_UnmarshalsRefundingFields(t *testing.T) {
	raw := `{"order_no":"PG123","amount":100,"currency":"CNY","status":"paid","refunded_amount":0,"refunding_amount":50,"refund_status":"processing"}`
	var o service.UserOrder
	if err := json.Unmarshal([]byte(raw), &o); err != nil {
		t.Fatalf("反序列化失败: %v", err)
	}
	if o.RefundingAmount != 50 || o.RefundStatus != "processing" {
		t.Fatalf("丢失退款中字段: %+v", o)
	}
}

func TestDenyDelegation_BlocksOtherUser(t *testing.T) {
	db, cfg, _, oauthService := setupFullTestDB(t)
	_ = db.AutoMigrate(&database.AgentDelegation{})
	agentSvc := service.NewAgentService(db, cfg)
	app, _, err := oauthService.CreateApplication("AgentApp", []string{"https://a.example.com/cb"}, []string{"openid"}, true, "", "", "", false, false, "universal", false)
	if err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}
	owner := &database.User{ID: "u_owner", Username: "owner", Email: "owner@test.com", IsActive: true}
	other := &database.User{ID: "u_other", Username: "other", Email: "other@test.com", IsActive: true}
	_ = db.Create(owner).Error
	_ = db.Create(other).Error

	d, _, err := agentSvc.CreateDelegationRequest(app, owner.ID, owner.Email, "", "代付", "pay")
	if err != nil {
		t.Fatalf("创建委托失败: %v", err)
	}
	if d.ConfirmCode != "" {
		t.Fatalf("确认码不得明文落库")
	}
	if d.UserID != owner.ID {
		t.Fatalf("创建委托应直接写入目标 UserID")
	}
	if err := agentSvc.DenyDelegation(d.ID, other.ID); err == nil {
		t.Fatalf("非目标用户不应能够拒绝他人委托")
	}
	if err := agentSvc.DenyDelegation(d.ID, owner.ID); err != nil {
		t.Fatalf("目标用户应可拒绝自己 pending 委托: %v", err)
	}
}

func TestGetAppLogs_FiltersByUserID(t *testing.T) {
	db, cfg, _, oauthService := setupFullTestDB(t)
	ipService := service.NewIPService("", "")
	userService := service.NewUserService(db, ipService)
	app, _, err := oauthService.CreateApplication("LogFilterApp", []string{"https://log.example.com/cb"}, []string{"openid"}, true, "", "", "", false, false, "universal", false)
	if err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}
	meta := `{"client_id":"` + app.ClientID + `"}`
	_ = db.Create(&database.User{ID: "u1", Username: "u1", IsActive: true}).Error
	_ = db.Create(&database.User{ID: "u2", Username: "u2", IsActive: true}).Error
	_ = db.Create(&database.AuditLog{ID: "l1", UserID: "u1", Action: "oauth_authorize", Metadata: meta, CreatedAt: time.Now()}).Error
	_ = db.Create(&database.AuditLog{ID: "l2", UserID: "u2", Action: "oauth_authorize", Metadata: meta, CreatedAt: time.Now()}).Error

	h := NewAdminHandler(userService, oauthService, nil, db, cfg, ipService, service.NewTokenService(db, cfg), service.NewAuthService(db, cfg.SessionExpiry, ipService))
	r := chi.NewRouter()
	r.Get("/api/admin/apps/{id}/logs", h.GetAppLogs)

	req := httptest.NewRequest(http.MethodGet, "/api/admin/apps/"+app.ID+"/logs?user_id=u1&page_size=5", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("期望 200，实际 %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Total int `json:"total"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if resp.Total != 1 {
		t.Fatalf("按 user_id=u1 过滤期望 1 条，实际 %d", resp.Total)
	}
}
