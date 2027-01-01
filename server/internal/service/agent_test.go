package service

import (
	"os"
	"strings"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func setupAgentTestEnv(t *testing.T) (*AgentService, *gorm.DB) {
	t.Helper()
	dbFile := "./test_sso_agent_" + uuid.New().String()[:8] + ".db"
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("无法开启测试数据库: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			sqlDB.Close()
		}
		os.Remove(dbFile)
	})
	if err := db.AutoMigrate(
		&database.User{},
		&database.Session{},
		&database.Application{},
		&database.DeviceCode{},
		&database.AgentDelegation{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}
	cfg := &config.Config{JWTExpiry: 15 * time.Minute}
	return NewAgentService(db, cfg), db
}

func agentTestApp(db *gorm.DB, t *testing.T) *database.Application {
	t.Helper()
	app := &database.Application{
		ID: uuid.New().String(), ClientID: "agent-app-001",
		Name: "Test Agent", AllowedScopes: `["openid","profile","email"]`,
	}
	if err := db.Create(app).Error; err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}
	return app
}

func agentTestUser(db *gorm.DB, t *testing.T) *database.User {
	t.Helper()
	u := &database.User{
		ID: uuid.New().String(), Username: "agent_user",
		Email: "agent@example.com", Phone: "13800000000",
		IsActive: true,
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建用户失败: %v", err)
	}
	return u
}

// ---------- Device Flow ----------

func TestDeviceFlow_HappyPath(t *testing.T) {
	svc, db := setupAgentTestEnv(t)
	app := agentTestApp(db, t)
	user := agentTestUser(db, t)

	resp, err := svc.CreateDeviceCode(app, "openid profile", "http://localhost:3000", "")
	if err != nil {
		t.Fatalf("创建设备码失败: %v", err)
	}
	if !strings.Contains(resp.VerificationURI, "/device") {
		t.Fatalf("verification_uri 应指向 /device 页: %s", resp.VerificationURI)
	}
	if len(resp.UserCode) != 9 || resp.UserCode[4] != '-' {
		t.Fatalf("user_code 格式应为 XXXX-XXXX: %s", resp.UserCode)
	}

	// 未授权前轮询 → authorization_pending
	if _, err := svc.PollDeviceToken(resp.DeviceCode, app.ClientID); err != ErrAuthorizationPending {
		t.Fatalf("应返回 authorization_pending，实际: %v", err)
	}

	// 创建真实有效会话供设备流批准绑定（验证 PollDeviceToken 会话存活校验）
	db.Create(&database.Session{
		ID:        "sess-1",
		UserID:    user.ID,
		TokenHash: "hash-sess-1",
		ExpiresAt: time.Now().Add(time.Hour),
	})

	// 用户批准
	if err := svc.ApproveDeviceCode(resp.UserCode, user.ID, "sess-1"); err != nil {
		t.Fatalf("批准失败: %v", err)
	}

	// 轮询成功
	result, err := svc.PollDeviceToken(resp.DeviceCode, app.ClientID)
	if err != nil {
		t.Fatalf("批准后轮询应成功: %v", err)
	}
	if result.User.ID != user.ID {
		t.Fatal("返回的用户应与批准用户一致")
	}

	// 二次轮询 → 已消费，防重放
	if _, err := svc.PollDeviceToken(resp.DeviceCode, app.ClientID); err != ErrAccessDenied {
		t.Fatalf("重复领取应被拒绝，实际: %v", err)
	}
}

func TestDeviceFlow_Deny(t *testing.T) {
	svc, db := setupAgentTestEnv(t)
	app := agentTestApp(db, t)

	resp, _ := svc.CreateDeviceCode(app, "openid", "http://localhost:3000", "")
	if err := svc.DenyDeviceCode(resp.UserCode); err != nil {
		t.Fatalf("拒绝失败: %v", err)
	}
	if _, err := svc.PollDeviceToken(resp.DeviceCode, app.ClientID); err != ErrAccessDenied {
		t.Fatalf("拒绝后轮询应返回 access_denied，实际: %v", err)
	}
}

func TestDeviceFlow_Expired(t *testing.T) {
	svc, db := setupAgentTestEnv(t)
	app := agentTestApp(db, t)

	resp, _ := svc.CreateDeviceCode(app, "openid", "http://localhost:3000", "")
	// 手动置为过期
	db.Model(&database.DeviceCode{}).Where("user_code = ?", resp.UserCode).
		Update("expires_at", time.Now().Add(-time.Minute))

	if _, err := svc.PollDeviceToken(resp.DeviceCode, app.ClientID); err != ErrExpiredToken {
		t.Fatalf("过期设备码应返回 expired_token，实际: %v", err)
	}
}

func TestDeviceFlow_UserCodeNormalization(t *testing.T) {
	svc, db := setupAgentTestEnv(t)
	app := agentTestApp(db, t)

	resp, _ := svc.CreateDeviceCode(app, "openid", "http://localhost:3000", "")
	// 输入不带连字符、小写、带空格都应能定位
	variants := []string{
		strings.ReplaceAll(resp.UserCode, "-", ""),
		strings.ToLower(resp.UserCode),
		" " + resp.UserCode + " ",
	}
	for _, v := range variants {
		if _, err := svc.LookupDeviceCodeByUserCode(v); err != nil {
			t.Fatalf("变体 %q 应能定位设备码: %v", v, err)
		}
	}
}

// ---------- Delegation Flow ----------

func TestDelegation_HappyPath(t *testing.T) {
	svc, db := setupAgentTestEnv(t)
	app := agentTestApp(db, t)
	user := agentTestUser(db, t)

	d, code, err := svc.CreateDelegationRequest(app, user.ID, user.Email, "", "代付订单 #123", "payment.execute")
	if err != nil {
		t.Fatalf("创建委托失败: %v", err)
	}
	if len(code) != 6 {
		t.Fatalf("确认码应为 6 位数字: %s", code)
	}

	// 未确认前轮询 → pending
	if _, _, err := svc.PollDelegationToken(d.ID, app.ClientID); err != ErrDelegationPending {
		t.Fatalf("应返回 delegation_pending，实际: %v", err)
	}

	// 错误确认码
	if err := svc.ConfirmDelegation(d.ID, user.ID, "000000"); err != ErrInvalidConfirmCode {
		t.Fatalf("错误确认码应被拒绝，实际: %v", err)
	}

	// 正确确认码
	if err := svc.ConfirmDelegation(d.ID, user.ID, code); err != nil {
		t.Fatalf("确认失败: %v", err)
	}

	// Agent 领取委托令牌
	result, rawToken, err := svc.PollDelegationToken(d.ID, app.ClientID)
	if err != nil {
		t.Fatalf("领取失败: %v", err)
	}
	if result.User.ID != user.ID || rawToken == "" {
		t.Fatal("应返回目标用户与一次性令牌")
	}

	// 防重复领取
	if _, _, err := svc.PollDelegationToken(d.ID, app.ClientID); err != ErrDelegationDenied {
		t.Fatalf("重复领取应被拒绝，实际: %v", err)
	}
}

func TestDelegation_ConfirmCodeBruteForceLimit(t *testing.T) {
	svc, db := setupAgentTestEnv(t)
	app := agentTestApp(db, t)
	user := agentTestUser(db, t)

	d, _, _ := svc.CreateDelegationRequest(app, user.ID, user.Email, "", "test", "")
	for i := 0; i < 5; i++ {
		_ = svc.ConfirmDelegation(d.ID, user.ID, "123456")
	}
	// 第 6 次即使码对也应被锁定（attempts >= 5）
	var d2 database.AgentDelegation
	db.First(&d2, "id = ?", d.ID)
	if err := svc.ConfirmDelegation(d.ID, user.ID, d2.ConfirmCode); err != ErrAccessDenied {
		t.Fatalf("超过尝试次数应锁定，实际: %v", err)
	}
}

func TestDelegation_DenyAndExpire(t *testing.T) {
	svc, db := setupAgentTestEnv(t)
	app := agentTestApp(db, t)
	user := agentTestUser(db, t)

	d, _, _ := svc.CreateDelegationRequest(app, user.ID, user.Email, "", "test", "")
	if err := svc.DenyDelegation(d.ID, user.ID); err != nil {
		t.Fatalf("拒绝失败: %v", err)
	}
	if _, _, err := svc.PollDelegationToken(d.ID, app.ClientID); err != ErrDelegationDenied {
		t.Fatalf("拒绝后轮询应返回 denied，实际: %v", err)
	}

	d2, _, _ := svc.CreateDelegationRequest(app, user.ID, user.Email, "", "test2", "")
	db.Model(&database.AgentDelegation{}).Where("id = ?", d2.ID).
		Update("expires_at", time.Now().Add(-time.Minute))
	if _, _, err := svc.PollDelegationToken(d2.ID, app.ClientID); err != ErrExpiredToken {
		t.Fatalf("过期委托应返回 expired_token，实际: %v", err)
	}
}

func TestAgentRecords_Cleanup(t *testing.T) {
	svc, db := setupAgentTestEnv(t)
	app := agentTestApp(db, t)

	resp, _ := svc.CreateDeviceCode(app, "openid", "http://localhost:3000", "")
	db.Model(&database.DeviceCode{}).Where("user_code = ?", resp.UserCode).
		Update("expires_at", time.Now().Add(-time.Minute))

	svc.CleanupExpiredAgentRecords()

	var dc database.DeviceCode
	db.Where("user_code = ?", resp.UserCode).First(&dc)
	if dc.Status != "expired" {
		t.Fatalf("过期设备码应被标记 expired，实际: %s", dc.Status)
	}
}
