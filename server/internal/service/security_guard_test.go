package service

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"github.com/pquerna/otp/totp"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func setupSecurityGuardTestEnv(t *testing.T) (*AuthService, *gorm.DB) {
	t.Helper()
	dbFile := filepath.Join(t.TempDir(), "test_security_guard.db")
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
		&database.UserPasskey{},
		&database.Session{},
		&database.SessionIPHistory{},
		&database.AuditLog{},
		&database.SystemSetting{},
		&database.Application{},
		&database.AgentDelegation{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	ipSvc := NewIPService("", "")
	authSvc := NewAuthService(db, time.Hour, ipSvc)
	return authSvc, db
}

func TestConstantTimeDummyBcryptAndTimingFloor(t *testing.T) {
	authSvc, db := setupSecurityGuardTestEnv(t)
	authSvc.SetTimingFloorForTest(DefaultAuthTimingFloor)

	hash, err := bcrypt.GenerateFromPassword([]byte("ValidPass@2026"), bcrypt.DefaultCost+2)
	if err != nil {
		t.Fatalf("生成测试密码哈希失败: %v", err)
	}
	u := &database.User{
		ID:           uuid.New().String(),
		Username:     "timing_user",
		Email:        "timing@example.com",
		PasswordHash: string(hash),
		Role:         "user",
		IsActive:     true,
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	// 模拟 Handler 入口挂载 EnforceAuthTiming，验证存在账号输错密码与不存在账号均稳定 >= 400ms。
	runWithFloor := func(loginKey, ip string) (time.Duration, error) {
		started := time.Now()
		_, _, err := authSvc.Login(loginKey, "WrongPass@2026", ip, "UnitTestUA", "dev-timing")
		authSvc.EnforceAuthTiming(context.Background(), started)
		return time.Since(started), err
	}

	existingDur, existingErr := runWithFloor("timing_user", "127.0.0.1")
	if !errors.Is(existingErr, ErrInvalidPassword) {
		t.Fatalf("存在账号输错密码期望 ErrInvalidPassword，实际 %v", existingErr)
	}
	missingDur, missingErr := runWithFloor("no_such_user_999", "127.0.0.2")
	if !errors.Is(missingErr, ErrUserNotFound) {
		t.Fatalf("不存在账号登录期望 ErrUserNotFound，实际 %v", missingErr)
	}

	if existingDur < DefaultAuthTimingFloor {
		t.Fatalf("存在账号响应耗时低于基线 400ms: %v", existingDur)
	}
	if missingDur < DefaultAuthTimingFloor {
		t.Fatalf("不存在账号响应耗时低于基线 400ms（时间侧信道未对齐）: %v", missingDur)
	}
}

func TestTOTPReplayProtectionAndTempTokenCircuitBreaker(t *testing.T) {
	authSvc, db := setupSecurityGuardTestEnv(t)
	key, err := totp.Generate(totp.GenerateOpts{
		Issuer:      "SSO-Test",
		AccountName: "replay@example.com",
	})
	if err != nil {
		t.Fatalf("生成 TOTP 密钥失败: %v", err)
	}
	validCode, err := totp.GenerateCode(key.Secret(), time.Now())
	if err != nil {
		t.Fatalf("生成动态验证码失败: %v", err)
	}
	hash, _ := bcrypt.GenerateFromPassword([]byte("StrongPass@2026"), bcrypt.MinCost)

	u := &database.User{
		ID:               uuid.New().String(),
		Username:         "totp_guard_user",
		Email:            "replay@example.com",
		PasswordHash:     string(hash),
		Role:             "user",
		IsActive:         true,
		TwoFactorEnabled: true,
		TwoFactorMode:    "strict",
		TwoFactorSecret:  key.Secret(),
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建 TOTP 用户失败: %v", err)
	}

	deviceID := "dev-totp-guard"
	// 1. 首次使用当前有效动态码应通过。
	_, _, loginErr1 := authSvc.Login("totp_guard_user", "StrongPass@2026", "127.0.0.1", "UA", deviceID)
	var tfErr1 *TwoFactorError
	if !errors.As(loginErr1, &tfErr1) {
		t.Fatalf("首次登录期望触发 TwoFactorError，实际 %v", loginErr1)
	}
	if _, _, err := authSvc.VerifyTwoFactorCode(u.ID, "totp", validCode, tfErr1.TempToken, "127.0.0.1", "UA", deviceID); err != nil {
		t.Fatalf("首次提交有效 TOTP 动态码应通过，实际失败: %v", err)
	}

	// 2. 同一时间窗内二次重放相同动态码必须被拦截并返回 ErrTOTPCodeReplayed。
	_, _, loginErr2 := authSvc.Login("totp_guard_user", "StrongPass@2026", "127.0.0.1", "UA", deviceID)
	var tfErr2 *TwoFactorError
	if !errors.As(loginErr2, &tfErr2) {
		t.Fatalf("第二次登录期望触发 TwoFactorError，实际 %v", loginErr2)
	}
	_, _, replayErr := authSvc.VerifyTwoFactorCode(u.ID, "totp", validCode, tfErr2.TempToken, "127.0.0.1", "UA", deviceID)
	if !errors.Is(replayErr, ErrTOTPCodeReplayed) {
		t.Fatalf("同一时间步重放 TOTP 码期望 ErrTOTPCodeReplayed，实际 %v", replayErr)
	}

	// 3. 连续输错 5 次后临时令牌必须自动熔断作废；第 6 次即便使用新有效码也应拒绝。
	_, _, loginErr3 := authSvc.Login("totp_guard_user", "StrongPass@2026", "127.0.0.1", "UA", deviceID)
	var tfErr3 *TwoFactorError
	if !errors.As(loginErr3, &tfErr3) {
		t.Fatalf("第三次登录期望触发 TwoFactorError，实际 %v", loginErr3)
	}
	for i := 1; i <= 4; i++ {
		_, _, ferr := authSvc.VerifyTwoFactorCode(u.ID, "totp", "000000", tfErr3.TempToken, "127.0.0.1", "UA", deviceID)
		if ferr == nil || errors.Is(ferr, ErrTwoFactorMaxAttempts) {
			t.Fatalf("第 %d 次错码不应提前熔断，实际 err=%v", i, ferr)
		}
	}
	_, _, fifthErr := authSvc.VerifyTwoFactorCode(u.ID, "totp", "000000", tfErr3.TempToken, "127.0.0.1", "UA", deviceID)
	if !errors.Is(fifthErr, ErrTwoFactorMaxAttempts) {
		t.Fatalf("第 5 次错码期望触发 ErrTwoFactorMaxAttempts，实际 %v", fifthErr)
	}
	var refreshed database.User
	if err := db.First(&refreshed, "id = ?", u.ID).Error; err != nil {
		t.Fatalf("读取用户失败: %v", err)
	}
	if refreshed.TwoFactorTempToken != "" || refreshed.TwoFactorTempTokenExpiresAt != nil {
		t.Fatal("连续 5 次输错后必须清空数据库中的 TwoFactorTempToken")
	}
	nextStepCode, _ := totp.GenerateCode(key.Secret(), time.Now().Add(30*time.Second))
	if _, _, afterErr := authSvc.VerifyTwoFactorCode(u.ID, "totp", nextStepCode, tfErr3.TempToken, "127.0.0.1", "UA", deviceID); afterErr == nil {
		t.Fatal("已熔断作废的临时令牌第 6 次请求必须被拒绝")
	}
}

func TestStrictAdaptiveRiskStepUpNewDeviceAndTrustedDevice(t *testing.T) {
	authSvc, db := setupSecurityGuardTestEnv(t)
	hash, _ := bcrypt.GenerateFromPassword([]byte("StrongPass@2026"), bcrypt.MinCost)

	// 场景 A：仅绑定已验证邮箱且 TwoFactorEnabled=false 的账号。
	emailUser := &database.User{
		ID:               uuid.New().String(),
		Username:         "adaptive_email_user",
		Email:            "adaptive@example.com",
		EmailVerified:    true,
		PasswordHash:     string(hash),
		Role:             "user",
		IsActive:         true,
		TwoFactorEnabled: false,
	}
	if err := db.Create(emailUser).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	// 1. 首台设备冷启动（无任何历史会话与登录审计）：放行并建立授信基线。
	if _, sess1, err := authSvc.Login("adaptive_email_user", "StrongPass@2026", "127.0.0.1", "UA-1", "dev-first"); err != nil || sess1 == nil {
		t.Fatalf("冷启动首登期望直接通过，实际 err=%v", err)
	}

	// 2. 即使同为回环地址 127.0.0.1，换用未知新 device_id 也必须触发 Step-up 2FA。
	_, _, stepUpErr := authSvc.Login("adaptive_email_user", "StrongPass@2026", "127.0.0.1", "UA-2", "dev-new-incognito")
	var tfErr *TwoFactorError
	if !errors.As(stepUpErr, &tfErr) {
		t.Fatalf("严格模式下新设备登录期望触发 TwoFactorError，实际 %v", stepUpErr)
	}
	if tfErr.Type != "verify" || tfErr.Reason != "new_untrusted_device" {
		t.Fatalf("Step-up 原因不符，期望 verify/new_untrusted_device，实际 %s/%s", tfErr.Type, tfErr.Reason)
	}

	// 3. 新设备完成邮箱 2FA 后建立会话，应自动晋升为授信设备。
	vc := &database.VerificationCode{
		ID:        uuid.New().String(),
		Target:    emailUser.Email,
		Code:      "654321",
		Type:      "2fa_email",
		Used:      false,
		ExpiresAt: time.Now().Add(5 * time.Minute),
	}
	if err := db.AutoMigrate(&database.VerificationCode{}); err != nil {
		t.Fatalf("迁移 VerificationCode 失败: %v", err)
	}
	if err := db.Create(vc).Error; err != nil {
		t.Fatalf("创建邮箱验证码失败: %v", err)
	}
	if _, sess2, err := authSvc.VerifyTwoFactorCode(emailUser.ID, "email", "654321", tfErr.TempToken, "127.0.0.1", "UA-2", "dev-new-incognito"); err != nil || sess2 == nil {
		t.Fatalf("新设备完成邮箱 Step-up 2FA 期望成功，实际 err=%v", err)
	}

	// 4. 同一设备再次登录应免二次挑战直接通过。
	if _, sess3, err := authSvc.Login("adaptive_email_user", "StrongPass@2026", "127.0.0.1", "UA-2", "dev-new-incognito"); err != nil || sess3 == nil {
		t.Fatalf("已完成验证的授信设备再次登录应免二次挑战，实际 err=%v", err)
	}

	// 场景 B：仅绑定 Passkey 且未开启 2FA 的账号，在新设备登录同样必须触发 Step-up。
	passkeyUser := &database.User{
		ID:               uuid.New().String(),
		Username:         "adaptive_pk_user",
		PasswordHash:     string(hash),
		Role:             "user",
		IsActive:         true,
		TwoFactorEnabled: false,
	}
	if err := db.Create(passkeyUser).Error; err != nil {
		t.Fatalf("创建 Passkey 测试用户失败: %v", err)
	}
	if err := db.Create(&database.UserPasskey{
		ID:             "cred_" + uuid.New().String(),
		UserID:         passkeyUser.ID,
		DisplayName:    "安全密钥",
		CredentialData: "{}",
	}).Error; err != nil {
		t.Fatalf("绑定 Passkey 失败: %v", err)
	}
	// 先写入另一台设备的历史会话作为基线。
	if err := db.Create(&database.Session{
		ID:           uuid.New().String(),
		UserID:       passkeyUser.ID,
		SessionType:  SessionTypePortal,
		TokenHash:    "pk_baseline_hash",
		DeviceID:     "dev-pk-home",
		ExpiresAt:    time.Now().Add(time.Hour),
		LastActiveAt: time.Now(),
	}).Error; err != nil {
		t.Fatalf("写入 Passkey 基线会话失败: %v", err)
	}
	_, _, pkErr := authSvc.Login("adaptive_pk_user", "StrongPass@2026", "127.0.0.1", "UA-New", "dev-pk-stranger")
	var pkTFErr *TwoFactorError
	if !errors.As(pkErr, &pkTFErr) || pkTFErr.Reason != "new_untrusted_device" {
		t.Fatalf("仅绑定 Passkey 用户在新设备登录期望触发 new_untrusted_device，实际 %v", pkErr)
	}
}

func TestCredentialStuffingIPBlockAndAIOpsDetection(t *testing.T) {
	authSvc, db := setupSecurityGuardTestEnv(t)
	attackerIP := "203.0.113.88"

	// 1. 单 IP 连续对 5 个不同账号尝试失败，应在第 5 个账号触发 IP 临时熔断。
	for i := 1; i <= 4; i++ {
		_, _, err := authSvc.Login(fmt.Sprintf("ghost_%d", i), "badpass", attackerIP, "Scanner/1.0", "dev-scan")
		if errors.Is(err, ErrIPTemporarilyBlocked) {
			t.Fatalf("第 %d 个不同账号失败不应提前封禁 IP", i)
		}
	}
	_, _, fifthErr := authSvc.Login("ghost_5", "badpass", attackerIP, "Scanner/1.0", "dev-scan")
	if !errors.Is(fifthErr, ErrUserNotFound) && !errors.Is(fifthErr, ErrIPTemporarilyBlocked) {
		t.Fatalf("第 5 次尝试返回了意外错误: %v", fifthErr)
	}
	if !authSvc.IsIPBlocked(attackerIP) {
		t.Fatal("单 IP 跨 5 个不同账号失败后必须进入熔断封禁状态")
	}
	_, _, blockedErr := authSvc.Login("ghost_6", "badpass", attackerIP, "Scanner/1.0", "dev-scan")
	if !errors.Is(blockedErr, ErrIPTemporarilyBlocked) {
		t.Fatalf("封禁期内再次登录期望返回 ErrIPTemporarilyBlocked，实际 %v", blockedErr)
	}

	// 2. 写入 12 条 login_failed 审计日志后，AIOpsService 必须产出 credential_stuffing_ip 告警。
	for i := 0; i < 12; i++ {
		if err := db.Create(&database.AuditLog{
			ID:        uuid.New().String(),
			UserID:    "",
			Action:    "login_failed",
			IPAddress: attackerIP,
			CreatedAt: time.Now(),
		}).Error; err != nil {
			t.Fatalf("写入失败审计日志失败: %v", err)
		}
	}
	aiops := NewAIOpsService(db, &config.Config{JWTExpiry: 15 * time.Minute})
	report := aiops.Analyze(24)
	found := false
	for _, f := range report.Findings {
		if f.Rule == "credential_stuffing_ip" {
			found = true
			if f.Severity != "medium" {
				t.Fatalf("12 次失败期望告警级别为 medium，实际 %s", f.Severity)
			}
		}
	}
	if !found {
		t.Fatal("AIOpsService 巡检报告未检测到 credential_stuffing_ip 规则告警")
	}
}
