package service

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/crypto"
	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupTurnstileTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	dbFile := filepath.Join(t.TempDir(), "turnstile_test.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("打开测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	if err := db.AutoMigrate(&database.SystemSetting{}, &database.User{}, &database.AuditLog{}); err != nil {
		t.Fatalf("迁移测试表失败: %v", err)
	}
	return db
}

func TestTurnstileVerify_ProductionHostnameAndAction(t *testing.T) {
	var respJSON string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			t.Errorf("解析 siteverify 表单失败: %v", err)
		}
		if r.PostForm.Get("secret") != "real-prod-secret" {
			t.Errorf("secret 解密不符: %q", r.PostForm.Get("secret"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(respJSON))
	}))
	defer srv.Close()

	db := setupTurnstileTestDB(t)
	encKey := crypto.DeriveKey("turnstile-test-key-2026")
	// isDev=false 模拟生产环境（绝不允许 localhost 自动混入白名单）
	ts := NewTurnstileService(db, config.TurnstileConfig{}, "https://sso.example.com", false)
	ts.SetEncryptionKey(encKey)
	ts.verifyURL = srv.URL

	db.Create(&database.SystemSetting{Key: SettingTurnstileMode, Value: TurnstileModeSmart})
	db.Create(&database.SystemSetting{Key: SettingTurnstileSiteKey, Value: "0x4REAL_SITE_KEY"})
	db.Create(&database.SystemSetting{Key: SettingTurnstileSecretKey, Value: EncryptSecretWithKey(encKey, "real-prod-secret")})
	db.Create(&database.SystemSetting{Key: SettingTurnstileAppearance, Value: TurnstileAppearanceInteractionOnly})

	// 1. 合法 action + hostname 应通过
	respJSON = `{"success":true,"action":"register","hostname":"sso.example.com"}`
	if err := ts.Verify(context.Background(), "tok-valid", "register", "1.2.3.4"); err != nil {
		t.Fatalf("合法 Turnstile 响应期望通过，实际报错: %v", err)
	}

	// 2. action 不匹配应拒绝
	respJSON = `{"success":true,"action":"login","hostname":"sso.example.com"}`
	if err := ts.Verify(context.Background(), "tok-bad-action", "register", "1.2.3.4"); err == nil {
		t.Fatal("action 不匹配应被拒绝")
	}

	// 3. 生产环境返回 localhost 必须拒绝
	respJSON = `{"success":true,"action":"register","hostname":"localhost"}`
	if err := ts.Verify(context.Background(), "tok-localhost", "register", "1.2.3.4"); err == nil {
		t.Fatal("生产环境不应允许 localhost 主机名通过校验")
	}

	// 4. 空 token 必须拒绝
	if err := ts.Verify(context.Background(), "", "register", "1.2.3.4"); err == nil {
		t.Fatal("空 token 应被拒绝")
	}
}

func TestTurnstileVerify_DummySecretExemptsHostnameAndAction(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"success":true,"action":"","hostname":"example.com"}`))
	}))
	defer srv.Close()

	db := setupTurnstileTestDB(t)
	ts := NewTurnstileService(db, config.TurnstileConfig{}, "http://localhost:3100", true)
	ts.verifyURL = srv.URL

	db.Create(&database.SystemSetting{Key: SettingTurnstileMode, Value: TurnstileModeSmart})
	db.Create(&database.SystemSetting{Key: SettingTurnstileSiteKey, Value: "1x00000000000000000000AA"})
	db.Create(&database.SystemSetting{Key: SettingTurnstileSecretKey, Value: "1x0000000000000000000000000000000AA"})

	if err := ts.Verify(context.Background(), "XXXX.DUMMY.TOKEN.XXXX", "send_code", "127.0.0.1"); err != nil {
		t.Fatalf("官方测试密钥应豁免 example.com 与空 action，实际报错: %v", err)
	}
}

func TestTurnstileIsRequiredForLogin_SmartMode(t *testing.T) {
	db := setupTurnstileTestDB(t)
	ts := NewTurnstileService(db, config.TurnstileConfig{}, "http://localhost:3100", true)

	// 未开启时始终返回 false
	if ts.IsRequiredForLogin("alice", "10.0.0.1") {
		t.Fatal("off 模式不应要求验证")
	}

	db.Create(&database.SystemSetting{Key: SettingTurnstileMode, Value: TurnstileModeSmart})
	db.Create(&database.SystemSetting{Key: SettingTurnstileSiteKey, Value: "1x00000000000000000000AA"})
	db.Create(&database.SystemSetting{Key: SettingTurnstileSecretKey, Value: "1x0000000000000000000000000000000AA"})

	user := database.User{ID: "u1", Username: "alice", Email: "alice@example.com", FailedLoginAttempts: 1, IsActive: true}
	db.Create(&user)

	// 失败 1 次未达阈值
	if ts.IsRequiredForLogin("alice", "10.0.0.1") {
		t.Fatal("失败 1 次不应触发 smart 登录验证")
	}

	// 账号失败达到 2 次触发
	db.Model(&user).Update("failed_login_attempts", 2)
	if !ts.IsRequiredForLogin("alice", "10.0.0.1") {
		t.Fatal("账号连续失败 2 次应触发 smart 登录验证")
	}

	// 其他正常账号从已连续失败 2 次的 IP 登录也应触发
	db.Create(&database.AuditLog{ID: "a1", Action: "login_failed", IPAddress: "10.0.0.9", CreatedAt: time.Now()})
	db.Create(&database.AuditLog{ID: "a2", Action: "login_failed", IPAddress: "10.0.0.9", CreatedAt: time.Now()})
	if !ts.IsRequiredForLogin("bob", "10.0.0.9") {
		t.Fatal("同 IP 15 分钟内连续失败 2 次应触发 smart 登录验证")
	}

	// always 模式始终返回 true
	db.Model(&database.SystemSetting{}).Where("key = ?", SettingTurnstileMode).Update("value", TurnstileModeAlways)
	if !ts.IsRequiredForLogin("cleanuser", "10.0.0.2") {
		t.Fatal("always 模式应始终要求登录验证")
	}
}
