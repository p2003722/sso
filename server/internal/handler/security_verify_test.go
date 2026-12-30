package handler

import (
	"bytes"
	"context"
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
	"github.com/pquerna/otp/totp"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func setupSecurityVerifyTestEnv(t *testing.T) (*UserHandler, *service.AuthService, *gorm.DB) {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "test_security_verify.db")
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
		&database.AuditLog{},
		&database.SystemSetting{},
		&database.PasswordHistory{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	ipSvc := service.NewIPService("", "")
	authSvc := service.NewAuthService(db, time.Hour, ipSvc)
	userSvc := service.NewUserService(db, ipSvc)
	cfg := &config.Config{FrontendURL: "http://localhost:3100"}
	userH := NewUserHandler(userSvc, nil, nil, nil, authSvc, ipSvc, nil, db, cfg)
	return userH, authSvc, db
}

func TestVerifySecurityIdentityAndTokenReuse(t *testing.T) {
	userH, authSvc, db := setupSecurityVerifyTestEnv(t)

	const plainPass = "StrongPass@2026"
	hash, err := bcrypt.GenerateFromPassword([]byte(plainPass), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("生成密码哈希失败: %v", err)
	}

	totpKey, err := totp.Generate(totp.GenerateOpts{
		Issuer:      "SSO-Test",
		AccountName: "verify_user@example.com",
	})
	if err != nil {
		t.Fatalf("生成 TOTP 密钥失败: %v", err)
	}

	u := &database.User{
		ID:               uuid.New().String(),
		Username:         "verify_user",
		Email:            "verify_user@example.com",
		EmailVerified:    false,
		PasswordHash:     string(hash),
		TwoFactorSecret:  totpKey.Secret(),
		TwoFactorEnabled: true,
		Role:             "user",
		IsActive:         true,
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	callVerify := func(body map[string]string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/user/security/verify", bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		for _, c := range cookies {
			req.AddCookie(c)
		}
		ctx := context.WithValue(req.Context(), middleware.UserContextKey, u)
		rec := httptest.NewRecorder()
		userH.VerifySecurityIdentity(rec, req.WithContext(ctx))
		return rec
	}

	// 1. 错误密码 -> 400
	validCode, err := totp.GenerateCode(totpKey.Secret(), time.Now())
	if err != nil {
		t.Fatalf("生成 TOTP 动态码失败: %v", err)
	}
	recWrong := callVerify(map[string]string{
		"password": "WrongPassword1!",
		"method":   "totp",
		"code":     validCode,
	})
	if recWrong.Code != http.StatusBadRequest {
		t.Fatalf("错误密码期望 400，实际 %d body=%s", recWrong.Code, recWrong.Body.String())
	}

	// 2. 缺失 2FA 验证码 -> 400
	recMissing2FA := callVerify(map[string]string{
		"password": plainPass,
	})
	if recMissing2FA.Code != http.StatusBadRequest {
		t.Fatalf("缺失 2FA 验证码期望 400，实际 %d body=%s", recMissing2FA.Code, recMissing2FA.Body.String())
	}

	// 3. 正确密码 + TOTP -> 200 并签发 device_id Cookie 与 verify_token
	recOK := callVerify(map[string]string{
		"password": plainPass,
		"method":   "totp",
		"code":     validCode,
	})
	if recOK.Code != http.StatusOK {
		t.Fatalf("合法身份校验期望 200，实际 %d body=%s", recOK.Code, recOK.Body.String())
	}
	var okResp struct {
		VerifyToken string `json:"verify_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.Unmarshal(recOK.Body.Bytes(), &okResp); err != nil {
		t.Fatalf("解析预核验响应失败: %v", err)
	}
	if okResp.VerifyToken == "" || okResp.ExpiresIn != 300 {
		t.Fatalf("期望非空 verify_token 且 expires_in=300，实际 %+v", okResp)
	}

	var deviceCookie *http.Cookie
	for _, c := range recOK.Result().Cookies() {
		if c.Name == "device_id" {
			deviceCookie = c
			break
		}
	}
	if deviceCookie == nil {
		t.Fatalf("期望响应设置 device_id Cookie")
	}
	deviceID, validDev := authSvc.VerifyDeviceID(deviceCookie.Value)
	if !validDev || deviceID == "" {
		t.Fatalf("期望有效的签名 device_id Cookie")
	}

	// 4. 同一设备连续两次校验 verify_token -> 均通过（支持短窗口复用）
	if err := authSvc.VerifySecurityAction(u.ID, "", "", "", okResp.VerifyToken, deviceID); err != nil {
		t.Fatalf("首次使用 verify_token 应通过，实际错误: %v", err)
	}
	if err := authSvc.VerifySecurityAction(u.ID, "", "", "", okResp.VerifyToken, deviceID); err != nil {
		t.Fatalf("短窗口内复用 verify_token 应通过，实际错误: %v", err)
	}

	// 5. 更换不同 device_id 重放 -> 拒绝
	if err := authSvc.VerifySecurityAction(u.ID, "", "", "", okResp.VerifyToken, uuid.New().String()); err == nil {
		t.Fatalf("不同 device_id 重放 verify_token 必须被拒绝")
	}

	// 6. 过期令牌 -> 拒绝
	expired := time.Now().Add(-time.Minute)
	if err := db.Model(&database.User{}).Where("id = ?", u.ID).Update("security_verify_token_expires_at", &expired).Error; err != nil {
		t.Fatalf("模拟过期时间失败: %v", err)
	}
	if err := authSvc.VerifySecurityAction(u.ID, "", "", "", okResp.VerifyToken, deviceID); err == nil {
		t.Fatalf("过期 verify_token 必须被拒绝")
	}

	// 7. 重新签发后改密 -> 旧令牌立即失效
	freshToken, err := authSvc.GenerateSecurityVerifyToken(u.ID, deviceID)
	if err != nil {
		t.Fatalf("重新签发 verify_token 失败: %v", err)
	}
	pwBody, _ := json.Marshal(map[string]string{
		"old_password": plainPass,
		"new_password": "NewStrongPass@2026!",
	})
	pwReq := httptest.NewRequest(http.MethodPost, "/api/user/password", bytes.NewReader(pwBody))
	pwReq.Header.Set("Content-Type", "application/json")
	pwCtx := context.WithValue(pwReq.Context(), middleware.UserContextKey, u)
	pwRec := httptest.NewRecorder()
	userH.UpdatePassword(pwRec, pwReq.WithContext(pwCtx))
	if pwRec.Code != http.StatusOK {
		t.Fatalf("修改密码期望 200，实际 %d body=%s", pwRec.Code, pwRec.Body.String())
	}
	if err := authSvc.VerifySecurityAction(u.ID, "", "", "", freshToken, deviceID); err == nil {
		t.Fatalf("改密后旧 verify_token 必须立即失效")
	}
}

func TestVerifySecurityIdentityPasswordOnly(t *testing.T) {
	userH, authSvc, db := setupSecurityVerifyTestEnv(t)

	const plainPass = "OnlyPass@2026"
	hash, _ := bcrypt.GenerateFromPassword([]byte(plainPass), bcrypt.MinCost)
	u := &database.User{
		ID:           uuid.New().String(),
		Username:     "pw_only_user",
		Email:        "pwonly@example.com",
		PasswordHash: string(hash),
		Role:         "user",
		IsActive:     true,
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	raw, _ := json.Marshal(map[string]string{"password": plainPass})
	req := httptest.NewRequest(http.MethodPost, "/api/user/security/verify", bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	ctx := context.WithValue(req.Context(), middleware.UserContextKey, u)
	rec := httptest.NewRecorder()
	userH.VerifySecurityIdentity(rec, req.WithContext(ctx))
	if rec.Code != http.StatusOK {
		t.Fatalf("仅密码用户预核验期望 200，实际 %d body=%s", rec.Code, rec.Body.String())
	}

	var resp struct {
		VerifyToken string `json:"verify_token"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if resp.VerifyToken == "" {
		t.Fatalf("期望返回非空 verify_token")
	}

	var deviceID string
	for _, c := range rec.Result().Cookies() {
		if c.Name == "device_id" {
			deviceID, _ = authSvc.VerifyDeviceID(c.Value)
		}
	}
	if err := authSvc.ClearSecurityVerifyToken(u.ID); err != nil {
		t.Fatalf("清除 verify_token 失败: %v", err)
	}
	if err := authSvc.VerifySecurityAction(u.ID, "", "", "", resp.VerifyToken, deviceID); err == nil {
		t.Fatalf("清除后 verify_token 必须失效")
	}
}
