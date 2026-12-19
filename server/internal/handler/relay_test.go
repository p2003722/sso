package handler

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func setupHandlerRelayTestEnv(t *testing.T) (*AuthHandler, *gorm.DB, *chi.Mux) {
	t.Helper()

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("生成 RSA 密钥失败: %v", err)
	}

	dbFile := filepath.Join(t.TempDir(), "test_handler_relay.db")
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
		JWTKeyID:      "relay-test-kid",
		JWTExpiry:     15 * time.Minute,
		SessionExpiry: time.Hour,
		FrontendURL:   "http://localhost:3000",
	}

	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, cfg.SessionExpiry, ipSvc)
	tokenSvc := service.NewTokenService(db, cfg)
	authHandler := NewAuthHandler(authSvc, tokenSvc, nil, nil, db, cfg)

	r := chi.NewRouter()
	r.Post("/api/auth/relay/create", authHandler.CreateLoginRelay)
	r.Post("/api/auth/relay/poll", authHandler.PollLoginRelay)
	r.Post("/api/auth/relay/consume", authHandler.ConsumeLoginRelay)
	r.Get("/api/auth/relay/{id}", authHandler.GetLoginRelay)
	r.Post("/api/auth/relay/{id}/prepare", authHandler.PrepareLoginRelay)
	r.Post("/api/auth/relay/{id}/approve", authHandler.ApproveLoginRelay)
	r.Post("/api/auth/relay/{id}/deny", authHandler.DenyLoginRelay)

	return authHandler, db, r
}

// TestLoginRelay_HTTPFlowAndCooldownEnforcement 验证完整 HTTP 创建、已登录端准备、425 冷静期拦截、二次确认、拒绝与领取。
func TestLoginRelay_HTTPFlowAndCooldownEnforcement(t *testing.T) {
	_, db, r := setupHandlerRelayTestEnv(t)

	db.Create(&database.SocialConfig{Provider: "wechat_mp", IsActive: true})
	user := &database.User{
		ID:          uuid.New().String(),
		Username:    "wx_jsapi_user",
		DisplayName: "微信测试号",
		Role:        "user",
		IsActive:    true,
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	// 1. 发起端创建微信授权链接（应自动解析为 wechat_mp）
	reqCreate := httptest.NewRequest(http.MethodPost, "/api/auth/relay/create", bytes.NewBufferString(`{"provider":"wechat"}`))
	reqCreate.RemoteAddr = "203.0.113.88:54321"
	reqCreate.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0")
	recCreate := httptest.NewRecorder()
	r.ServeHTTP(recCreate, reqCreate)
	if recCreate.Code != http.StatusOK {
		t.Fatalf("创建授权链接失败: %d %s", recCreate.Code, recCreate.Body.String())
	}

	var createResp struct {
		RelayID   string `json:"relay_id"`
		PollToken string `json:"poll_token"`
		RelayPath string `json:"relay_path"`
		Provider  string `json:"provider"`
	}
	if err := json.Unmarshal(recCreate.Body.Bytes(), &createResp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if createResp.Provider != "wechat_mp" || createResp.RelayPath != "/auth/relay?id="+createResp.RelayID {
		t.Fatalf("创建响应不符合预期: %+v", createResp)
	}

	// 2. 目标端（已登录同一浏览器会话）调用 prepare 进入 3 秒冷静期
	reqPrep := httptest.NewRequest(http.MethodPost, "/api/auth/relay/"+createResp.RelayID+"/prepare", nil)
	reqPrep = reqPrep.WithContext(context.WithValue(reqPrep.Context(), middleware.UserContextKey, user))
	recPrep := httptest.NewRecorder()
	r.ServeHTTP(recPrep, reqPrep)
	if recPrep.Code != http.StatusOK {
		t.Fatalf("prepare 失败: %d %s", recPrep.Code, recPrep.Body.String())
	}

	var confirmCookie *http.Cookie
	for _, c := range recPrep.Result().Cookies() {
		if c.Name == relayConfirmCookieName {
			confirmCookie = c
			break
		}
	}
	if confirmCookie == nil || confirmCookie.Value == "" {
		t.Fatalf("prepare 应签发 HttpOnly relay_confirm_token Cookie")
	}

	// 验证目标端 GET 详情中 IP 已脱敏且冷静期剩余毫秒数大于 0
	reqGet := httptest.NewRequest(http.MethodGet, "/api/auth/relay/"+createResp.RelayID, nil)
	reqGet.AddCookie(confirmCookie)
	recGet := httptest.NewRecorder()
	r.ServeHTTP(recGet, reqGet)
	var getResp map[string]interface{}
	_ = json.Unmarshal(recGet.Body.Bytes(), &getResp)
	if getResp["requester_ip"] != "203.0.*.*" {
		t.Fatalf("详情页应脱敏展示来源 IP，实为 %v", getResp["requester_ip"])
	}
	if rem, ok := getResp["cooldown_remaining_ms"].(float64); !ok || rem <= 0 {
		t.Fatalf("刚刚进入待确认态时冷静期剩余时间应 > 0，实为 %v", getResp["cooldown_remaining_ms"])
	}

	// 3. 冷静期内直接 POST approve -> 必须返回 425 Too Early
	reqEarlyApprove := httptest.NewRequest(http.MethodPost, "/api/auth/relay/"+createResp.RelayID+"/approve", nil)
	reqEarlyApprove.AddCookie(confirmCookie)
	recEarlyApprove := httptest.NewRecorder()
	r.ServeHTTP(recEarlyApprove, reqEarlyApprove)
	if recEarlyApprove.Code != http.StatusTooEarly {
		t.Fatalf("冷静期内确认应返回 425 Too Early，实为 %d: %s", recEarlyApprove.Code, recEarlyApprove.Body.String())
	}

	// 4. 伪造确认 Cookie 访问详情不应判定为 can_confirm，且提交应返回 403
	reqFakeGet := httptest.NewRequest(http.MethodGet, "/api/auth/relay/"+createResp.RelayID, nil)
	reqFakeGet.AddCookie(&http.Cookie{Name: relayConfirmCookieName, Value: "forged-token"})
	recFakeGet := httptest.NewRecorder()
	r.ServeHTTP(recFakeGet, reqFakeGet)
	var fakeGetResp map[string]interface{}
	_ = json.Unmarshal(recFakeGet.Body.Bytes(), &fakeGetResp)
	if fakeGetResp["can_confirm"] != false {
		t.Fatalf("伪造 Cookie 不应返回 can_confirm=true")
	}

	reqFakeApprove := httptest.NewRequest(http.MethodPost, "/api/auth/relay/"+createResp.RelayID+"/approve", nil)
	reqFakeApprove.AddCookie(&http.Cookie{Name: relayConfirmCookieName, Value: "forged-token"})
	recFakeApprove := httptest.NewRecorder()
	r.ServeHTTP(recFakeApprove, reqFakeApprove)
	if recFakeApprove.Code != http.StatusForbidden {
		t.Fatalf("伪造确认凭证应返回 403，实为 %d", recFakeApprove.Code)
	}

	// 5. 模拟冷静期结束，携带有效 confirmCookie 确认授权成功
	past := time.Now().Add(-time.Second)
	db.Model(&database.LoginRelay{}).Where("id = ?", createResp.RelayID).Update("confirm_ready_at", &past)

	reqApprove := httptest.NewRequest(http.MethodPost, "/api/auth/relay/"+createResp.RelayID+"/approve", nil)
	reqApprove.AddCookie(confirmCookie)
	recApprove := httptest.NewRecorder()
	r.ServeHTTP(recApprove, reqApprove)
	if recApprove.Code != http.StatusOK {
		t.Fatalf("满冷静期后确认应返回 200，实为 %d: %s", recApprove.Code, recApprove.Body.String())
	}

	// 6. 发起端轮询见到 approved -> 领取 sso_session Cookie
	reqPoll := httptest.NewRequest(http.MethodPost, "/api/auth/relay/poll", bytes.NewBufferString(`{"poll_token":"`+createResp.PollToken+`"}`))
	recPoll := httptest.NewRecorder()
	r.ServeHTTP(recPoll, reqPoll)
	if !strings.Contains(recPoll.Body.String(), `"status":"approved"`) {
		t.Fatalf("轮询应见到 approved 状态，实为 %s", recPoll.Body.String())
	}

	reqConsume := httptest.NewRequest(http.MethodPost, "/api/auth/relay/consume", bytes.NewBufferString(`{"poll_token":"`+createResp.PollToken+`"}`))
	recConsume := httptest.NewRecorder()
	r.ServeHTTP(recConsume, reqConsume)
	if recConsume.Code != http.StatusOK {
		t.Fatalf("领取会话应返回 200，实为 %d: %s", recConsume.Code, recConsume.Body.String())
	}

	var sessionCookie *http.Cookie
	for _, c := range recConsume.Result().Cookies() {
		if c.Name == "sso_session" && c.Value != "" {
			sessionCookie = c
			break
		}
	}
	if sessionCookie == nil {
		t.Fatalf("领取成功后应下发 sso_session Cookie")
	}

	// 验证审计日志记录了批准与登录事件
	var auditCount int64
	db.Model(&database.AuditLog{}).Where("user_id = ? AND action IN ?", user.ID, []string{"relay_login_approve", "relay_login"}).Count(&auditCount)
	if auditCount != 2 {
		t.Fatalf("期望写入 2 条审计日志，实为 %d", auditCount)
	}
}
