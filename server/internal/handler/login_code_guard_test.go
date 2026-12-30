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
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func setupLoginCodeGuardTestEnv(t *testing.T) (*AuthHandler, *gorm.DB) {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "test_login_code_guard.db")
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
		&database.VerificationCode{},
		&database.SystemSetting{},
		&database.Session{},
		&database.AuditLog{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("生成测试 RS256 密钥对失败: %v", err)
	}
	cfg := &config.Config{
		JWTKeyID:      "test-login-code-kid",
		JWTExpiry:     time.Hour,
		JWTPrivateKey: privKey,
		JWTPublicKey:  &privKey.PublicKey,
	}
	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, time.Hour, ipSvc)
	tokenSvc := service.NewTokenService(db, cfg)
	emailSvc := service.NewEmailService(db, config.SMTPConfig{})
	smsSvc := service.NewSMSService(db, config.SMSConfig{})
	h := NewAuthHandler(authSvc, tokenSvc, emailSvc, smsSvc, db, cfg)
	return h, db
}

func TestLoginCodeGuard(t *testing.T) {
	h, db := setupLoginCodeGuardTestEnv(t)
	hash, _ := bcrypt.GenerateFromPassword([]byte("StrongPass@2026"), bcrypt.MinCost)

	alice := &database.User{
		ID:            uuid.New().String(),
		Username:      "alice",
		Email:         "alice@example.com",
		EmailVerified: true,
		PasswordHash:  string(hash),
		Role:          "user",
		IsActive:      true,
	}
	bob := &database.User{
		ID:            uuid.New().String(),
		Username:      "bob",
		Email:         "bob@example.com",
		EmailVerified: true,
		PasswordHash:  string(hash),
		Role:          "user",
		IsActive:      true,
	}
	if err := db.Create(alice).Error; err != nil {
		t.Fatalf("创建测试用户 alice 失败: %v", err)
	}
	if err := db.Create(bob).Error; err != nil {
		t.Fatalf("创建测试用户 bob 失败: %v", err)
	}

	postJSON := func(fn func(http.ResponseWriter, *http.Request), path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		fn(rec, req)
		return rec
	}

	// 1. sms_login + 未绑定手机号 -> 400
	rec := postJSON(h.SendCode, "/api/auth/send-code", `{"target":"+8118179870149","type":"sms_login"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("未绑定手机号发送 sms_login 期望 400，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	var errResp map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &errResp)
	if errResp["error"] != "该手机号未绑定任何账号" {
		t.Fatalf("错误文案不符合预期: %v", errResp)
	}

	// 2. email_login + 未绑定邮箱 -> 400
	rec = postJSON(h.SendCode, "/api/auth/send-code", `{"target":"nobody@example.com","type":"email_login"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("未绑定邮箱发送 email_login 期望 400，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	errResp = nil
	_ = json.Unmarshal(rec.Body.Bytes(), &errResp)
	if errResp["error"] != "该邮箱未绑定任何账号" {
		t.Fatalf("错误文案不符合预期: %v", errResp)
	}

	// 3. email_login + 他人已绑定邮箱，但 identifier 指向 alice -> 400
	rec = postJSON(h.SendCode, "/api/auth/send-code", `{"target":"bob@example.com","type":"email_login","identifier":"alice"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("跨账号发送 email_login 期望 400，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	errResp = nil
	_ = json.Unmarshal(rec.Body.Bytes(), &errResp)
	if errResp["error"] != "该邮箱与当前账号绑定的邮箱不一致" {
		t.Fatalf("错误文案不符合预期: %v", errResp)
	}

	// 4. email_login + 匹配当前账号邮箱 -> 200
	rec = postJSON(h.SendCode, "/api/auth/send-code", `{"target":"alice@example.com","type":"email_login","identifier":"alice"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("匹配账号邮箱发送 email_login 期望 200，实际 %d body=%s", rec.Code, rec.Body.String())
	}

	// 5. phone_verify + 未绑定手机号：未登录态拒绝 401，已登录用户正常发送 200（绑定流程不受影响）
	rec = postJSON(h.SendCode, "/api/auth/send-code", `{"target":"+8613800138001","type":"phone_verify"}`)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录态发送 phone_verify 期望 401，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	authReq := httptest.NewRequest(http.MethodPost, "/api/auth/send-code", bytes.NewBufferString(`{"target":"+8613800138001","type":"phone_verify"}`))
	authReq.Header.Set("Content-Type", "application/json")
	authReq = authReq.WithContext(context.WithValue(authReq.Context(), middleware.UserContextKey, alice))
	rec = httptest.NewRecorder()
	h.SendCode(rec, authReq)
	if rec.Code != http.StatusOK {
		t.Fatalf("已登录绑定新手机发送 phone_verify 期望 200，实际 %d body=%s", rec.Code, rec.Body.String())
	}

	// 6. login/code + sms_login + 未绑定手机号 -> 400 且绝不自动创建新用户
	var beforeCount int64
	db.Model(&database.User{}).Count(&beforeCount)
	rec = postJSON(h.LoginWithCode, "/api/auth/login/code", `{"target":"+8118179870149","code":"123456","type":"sms_login"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("未绑定手机号直接调用 login/code 期望 400，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	var afterCount int64
	db.Model(&database.User{}).Count(&afterCount)
	if afterCount != beforeCount {
		t.Fatalf("未绑定手机号登录请求不得创建新用户: before=%d after=%d", beforeCount, afterCount)
	}

	// 7. 已锁定账号必须补全完整目标（拒绝空 target 盲发，乱输统一报“不一致”不泄露存在性）
	rec = postJSON(h.SendCode, "/api/auth/send-code", `{"type":"email_login","identifier":"bob"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("空 target 盲发期望 400，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	rec = postJSON(h.SendCode, "/api/auth/send-code", `{"target":"wrong@gmail.com","type":"email_login","identifier":"bob"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("乱输未绑定邮箱期望 400，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	errResp = nil
	_ = json.Unmarshal(rec.Body.Bytes(), &errResp)
	if errResp["error"] != "该邮箱与当前账号绑定的邮箱不一致" {
		t.Fatalf("已锁定账号乱输邮箱应统一提示不一致而不泄露注册状态，实际: %v", errResp)
	}
	rec = postJSON(h.SendCode, "/api/auth/send-code", `{"target":"bob@example.com","type":"email_login","identifier":"bob"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("正确补全邮箱发送 email_login 期望 200，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	var latestVC database.VerificationCode
	if err := db.Where("target = ? AND type = ? AND used = ?", "bob@example.com", "email_login", false).Order("created_at DESC").First(&latestVC).Error; err != nil {
		t.Fatalf("期望为 bob@example.com 生成验证码，实际查询失败: %v", err)
	}
	rec = postJSON(h.LoginWithCode, "/api/auth/login/code", `{"target":"bob@example.com","code":"`+latestVC.Code+`","type":"email_login","identifier":"bob"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("完整补全目标与验证码登录期望 200，实际 %d body=%s", rec.Code, rec.Body.String())
	}
}

func TestMaskPartsHelpers(t *testing.T) {
	em := BuildEmailMaskParts("admin@sso.local")
	if em == nil || em.Prefix != "ad" || em.Suffix != "@sso.local" {
		t.Fatalf("长邮箱拆分异常: %+v", em)
	}
	shortEm := BuildEmailMaskParts("ab@qq.com")
	if shortEm == nil || shortEm.Prefix != "a" || shortEm.Suffix != "@qq.com" {
		t.Fatalf("2位邮箱拆分异常: %+v", shortEm)
	}
	singleEm := BuildEmailMaskParts("x@qq.com")
	if singleEm == nil || singleEm.Prefix != "" || singleEm.Suffix != "@qq.com" {
		t.Fatalf("1位邮箱拆分异常: %+v", singleEm)
	}

	pm := BuildPhoneMaskParts("18179870149")
	if pm == nil || pm.Prefix != "181" || pm.Suffix != "0149" || pm.MissingLen != 4 {
		t.Fatalf("11位手机号拆分异常: %+v", pm)
	}
	if MaskPhone("18179870149") != "181****0149" {
		t.Fatalf("11位手机号脱敏异常: %s", MaskPhone("18179870149"))
	}
	pmIntl := BuildPhoneMaskParts("+8618179870149")
	if pmIntl == nil || pmIntl.Prefix != "+86181" || pmIntl.Suffix != "0149" || pmIntl.MissingLen != 4 {
		t.Fatalf("带区号手机号拆分异常: %+v", pmIntl)
	}
}
