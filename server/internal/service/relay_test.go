package service

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func setupRelayServiceTestEnv(t *testing.T) (*AuthService, *gorm.DB) {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "test_login_relay.db")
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
	ver, err := database.RunMigrations(sqlDB)
	if err != nil {
		t.Fatalf("执行数据库迁移失败: %v", err)
	}
	if ver < 23 {
		t.Fatalf("期望迁移版本至少为 23（含 000023_add_login_relays），实为 %d", ver)
	}

	return NewAuthService(db, time.Hour, NewIPService("", "")), db
}

func seedRelayTestUser(t *testing.T, db *gorm.DB, username string, enable2FA bool) *database.User {
	t.Helper()
	u := &database.User{
		ID:               uuid.New().String(),
		Username:         username,
		Email:            username + "@sso.local",
		DisplayName:      username,
		Role:             "user",
		IsActive:         true,
		TwoFactorEnabled: enable2FA,
		TwoFactorMode:    "strict",
		TwoFactorSecret:  "JBSWY3DPEHPK3PXP",
	}
	if !enable2FA {
		u.TwoFactorSecret = ""
	}
	if err := db.Create(u).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}
	return u
}

// TestLoginRelay_CreateProviderResolutionAndHashing 验证微信 JSAPI 解析与 poll_token 仅哈希落库。
func TestLoginRelay_CreateProviderResolutionAndHashing(t *testing.T) {
	authSvc, db := setupRelayServiceTestEnv(t)

	// 启用 wechat 与 wechat_mp 后，请求 wechat 应自动优先采用 wechat_mp（支持微信内 JSAPI 免扫码）
	db.Create(&database.SocialConfig{Provider: "wechat", IsActive: true})
	db.Create(&database.SocialConfig{Provider: "wechat_mp", IsActive: true})

	relay, pollToken, err := authSvc.CreateLoginRelay("wechat", "203.0.113.10", "Chrome/126.0")
	if err != nil {
		t.Fatalf("创建跨端登录链接失败: %v", err)
	}
	if relay.Provider != "wechat_mp" {
		t.Fatalf("wechat_mp 启用时应优先解析为 wechat_mp，实为 %s", relay.Provider)
	}
	if pollToken == "" || strings.Contains(relay.PollTokenHash, pollToken) {
		t.Fatalf("poll_token 不应明文存储在数据库中")
	}

	// 未启用渠道拦截
	if _, _, err := authSvc.CreateLoginRelay("github", "203.0.113.10", "Chrome"); err == nil {
		t.Fatal("未启用的第三方渠道不应允许生成授权单")
	}

	// 通用模式 any 允许创建
	anyRelay, _, err := authSvc.CreateLoginRelay("any", "203.0.113.11", "Edge")
	if err != nil || anyRelay.Provider != "any" {
		t.Fatalf("通用模式 any 应允许创建，err=%v", err)
	}
}

// TestLoginRelay_CooldownAndSecurityGuards 验证服务端 3 秒冷静期硬拦截、防越权、拒绝、一次性消费与过期控制。
func TestLoginRelay_CooldownAndSecurityGuards(t *testing.T) {
	authSvc, db := setupRelayServiceTestEnv(t)
	user := seedRelayTestUser(t, db, "relay_user", false)

	relay, pollToken, err := authSvc.CreateLoginRelay("any", "198.51.100.2", "Mozilla/5.0")
	if err != nil {
		t.Fatalf("创建跨端授权单失败: %v", err)
	}

	// 目标端完成身份认证，进入 awaiting_confirm 与 3 秒冷静期
	attached, confirmToken, err := authSvc.AttachRelayIdentity(relay.ID, user.ID, "wechat_mp")
	if err != nil {
		t.Fatalf("绑定身份进入待确认态失败: %v", err)
	}
	if attached.Status != "awaiting_confirm" || attached.ConfirmReadyAt == nil {
		t.Fatalf("状态或冷静时间异常: %+v", attached)
	}
	if time.Until(*attached.ConfirmReadyAt) < 2*time.Second {
		t.Fatalf("冷静期应设置为约 3 秒后，实为 %v", attached.ConfirmReadyAt)
	}

	// 冷静期未满直接确认：必须被服务端拦截！
	if _, err := authSvc.ApproveLoginRelay(relay.ID, confirmToken, ""); err == nil {
		t.Fatal("3 秒冷静期内应拦截确认操作")
	} else {
		var coolErr *RelayCooldownError
		if !errors.As(err, &coolErr) {
			t.Fatalf("冷静期拦截应返回 RelayCooldownError，实为 %T (%v)", err, err)
		}
	}

	// 模拟已满 3 秒，但传入错误 confirmToken 且无用户登录：必须被拒绝（防越权）
	pastReady := time.Now().Add(-time.Second)
	if err := db.Model(&database.LoginRelay{}).Where("id = ?", relay.ID).Update("confirm_ready_at", &pastReady).Error; err != nil {
		t.Fatalf("更新时间失败: %v", err)
	}
	if authSvc.CanConfirmLoginRelay(attached, "wrong-token", "") {
		t.Fatal("伪造凭证不应通过 CanConfirmLoginRelay 核验")
	}
	if _, err := authSvc.ApproveLoginRelay(relay.ID, "wrong-token", ""); !errors.Is(err, ErrRelayConfirmUnauthorized) {
		t.Fatalf("伪造确认凭证应返回 ErrRelayConfirmUnauthorized，实为 %v", err)
	}

	// 正确确认凭证 + 已过冷静期 -> 成功批准
	approved, err := authSvc.ApproveLoginRelay(relay.ID, confirmToken, "")
	if err != nil {
		t.Fatalf("满冷静期后确认授权失败: %v", err)
	}
	if approved.Status != "approved" {
		t.Fatalf("确认后状态应为 approved，实为 %s", approved.Status)
	}

	// 原浏览器持 pollToken 消费一次 -> 签发新会话
	gotUser, sess, _, err := authSvc.ConsumeLoginRelay(pollToken, "198.51.100.2", "Mozilla/5.0", "dev-1")
	if err != nil {
		t.Fatalf("消费已批准授权单失败: %v", err)
	}
	if gotUser.ID != user.ID || sess == nil || sess.TokenHash == "" {
		t.Fatalf("未正确签发用户会话: user=%+v, sess=%+v", gotUser, sess)
	}

	// 一次性防重放：第二次消费必须失败
	if _, _, _, err := authSvc.ConsumeLoginRelay(pollToken, "198.51.100.2", "Mozilla/5.0", "dev-1"); err == nil {
		t.Fatal("已消费的跨端登录单不应允许重复领取")
	}

	// 拒绝流程测试：pending 状态可直接拒绝
	relayDeny, pollDeny, err := authSvc.CreateLoginRelay("any", "198.51.100.3", "Edge")
	if err != nil {
		t.Fatalf("创建第二个授权单失败: %v", err)
	}
	denied, err := authSvc.DenyLoginRelay(relayDeny.ID, "", "")
	if err != nil || denied.Status != "denied" {
		t.Fatalf("pending 状态应允许拒绝作废，err=%v", err)
	}
	if _, _, _, err := authSvc.ConsumeLoginRelay(pollDeny, "198.51.100.3", "Edge", "dev-2"); err == nil {
		t.Fatal("已拒绝的授权单不应被消费")
	}
}

// TestLoginRelay_TwoFactorPreservedAndExpiry 验证 2FA 策略保留及过期拒绝。
func TestLoginRelay_TwoFactorPreservedAndExpiry(t *testing.T) {
	authSvc, db := setupRelayServiceTestEnv(t)
	user2fa := seedRelayTestUser(t, db, "strict_2fa_user", true)

	relay, pollToken, err := authSvc.CreateLoginRelay("any", "203.0.113.5", "Chrome")
	if err != nil {
		t.Fatalf("创建授权单失败: %v", err)
	}
	_, confirmToken, err := authSvc.AttachRelayIdentity(relay.ID, user2fa.ID, "github")
	if err != nil {
		t.Fatalf("绑定身份失败: %v", err)
	}
	pastReady := time.Now().Add(-time.Second)
	db.Model(&database.LoginRelay{}).Where("id = ?", relay.ID).Update("confirm_ready_at", &pastReady)

	if _, err := authSvc.ApproveLoginRelay(relay.ID, confirmToken, ""); err != nil {
		t.Fatalf("确认授权失败: %v", err)
	}

	_, sess, _, err := authSvc.ConsumeLoginRelay(pollToken, "203.0.113.5", "Chrome", "dev-a")
	var tfErr *TwoFactorError
	if !errors.As(err, &tfErr) {
		t.Fatalf("开启 strict 2FA 的用户领取登录态时应返回 TwoFactorError，实为 err=%v, sess=%+v", err, sess)
	}
	if tfErr.Type != "verify" || tfErr.TempToken == "" {
		t.Fatalf("2FA 错误字段异常: %+v", tfErr)
	}

	// 过期场景校验
	relayExp, _, _ := authSvc.CreateLoginRelay("any", "203.0.113.6", "Safari")
	pastExp := time.Now().Add(-time.Minute)
	db.Model(&database.LoginRelay{}).Where("id = ?", relayExp.ID).Update("expires_at", &pastExp)
	if _, _, err := authSvc.AttachRelayIdentity(relayExp.ID, user2fa.ID, "session"); !errors.Is(err, ErrRelayExpired) {
		t.Fatalf("过期授权单不应允许绑定身份，实为 %v", err)
	}
}
