package service

import (
	"crypto/rand"
	"crypto/rsa"
	"os"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// setupAudienceTestEnv 初始化一个隔离的 TokenService 测试环境（内存 RSA 密钥 + 临时 SQLite）。
func setupAudienceTestEnv(t *testing.T) (*TokenService, *gorm.DB) {
	t.Helper()

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("生成 RSA 密钥失败: %v", err)
	}

	dbFile := "./test_sso_token_audience.db"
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
		&database.Application{},
		&database.RefreshToken{},
		&database.SystemSetting{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	cfg := &config.Config{
		JWTPrivateKey: key,
		JWTPublicKey:  &key.PublicKey,
		JWTKeyID:      "test-kid",
		JWTExpiry:     15 * time.Minute,
	}
	return NewTokenService(db, cfg), db
}

// TestAccessTokenAudience 验证 access_token 的 aud 受众绑定与校验行为。
func TestAccessTokenAudience(t *testing.T) {
	ts, _ := setupAudienceTestEnv(t)
	user := &database.User{
		ID:       uuid.New().String(),
		Username: "aud_user",
		Email:    "aud@sso.local",
	}

	t.Run("应用签发的令牌携带 aud", func(t *testing.T) {
		tok, err := ts.GenerateAccessToken(user, "", "app-client-1")
		if err != nil {
			t.Fatalf("签发失败: %v", err)
		}
		claims, err := ts.ValidateAccessToken(tok)
		if err != nil {
			t.Fatalf("宽松验签应通过: %v", err)
		}
		aud, err := claims.GetAudience()
		if err != nil || len(aud) != 1 || aud[0] != "app-client-1" {
			t.Fatalf("aud 应为 [app-client-1]，实际 %v (err=%v)", aud, err)
		}
	})

	t.Run("受众校验：同应用通过，跨应用拒绝", func(t *testing.T) {
		tok, err := ts.GenerateAccessToken(user, "", "app-client-1")
		if err != nil {
			t.Fatalf("签发失败: %v", err)
		}
		if _, err := ts.ValidateAccessToken(tok, "app-client-1"); err != nil {
			t.Fatalf("同受众校验应通过: %v", err)
		}
		if _, err := ts.ValidateAccessToken(tok, "app-client-2"); err == nil {
			t.Fatal("跨受众校验应失败（应用 A 的票不能刷应用 B）")
		}
	})

	t.Run("无 aud 令牌：宽松验签通过，严格验签拒绝", func(t *testing.T) {
		tok, err := ts.GenerateAccessToken(user, "", "")
		if err != nil {
			t.Fatalf("签发失败: %v", err)
		}
		claims, err := ts.ValidateAccessToken(tok)
		if err != nil {
			t.Fatalf("内部宽松验签应通过: %v", err)
		}
		if aud, _ := claims.GetAudience(); len(aud) != 0 {
			t.Fatalf("不应携带 aud，实际 %v", aud)
		}
		if _, err := ts.ValidateAccessToken(tok, "app-client-1"); err == nil {
			t.Fatal("缺失 aud 的令牌不应通过严格受众校验")
		}
	})
}

// TestRefreshPreservesAudience 验证 refresh_token 轮换后新 access_token 保持同一 aud 绑定。
func TestRefreshPreservesAudience(t *testing.T) {
	ts, db := setupAudienceTestEnv(t)

	user := &database.User{
		ID:       uuid.New().String(),
		Username: "refresh_aud_user",
		Email:    "refresh_aud@sso.local",
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建用户失败: %v", err)
	}
	app := &database.Application{
		ID:       uuid.New().String(),
		Name:     "受众测试应用",
		ClientID: "aud-refresh-client",
	}
	if err := db.Create(app).Error; err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}

	t.Run("刷新后 aud 与签发应用一致", func(t *testing.T) {
		rt, err := ts.GenerateRefreshToken(user, app.ID)
		if err != nil {
			t.Fatalf("生成 refresh_token 失败: %v", err)
		}
		at, _, err := ts.RefreshAccessToken(rt)
		if err != nil {
			t.Fatalf("刷新失败: %v", err)
		}
		if _, err := ts.ValidateAccessToken(at, "aud-refresh-client"); err != nil {
			t.Fatalf("刷新后的令牌应保持 aud 绑定: %v", err)
		}
		if _, err := ts.ValidateAccessToken(at, "other-client"); err == nil {
			t.Fatal("刷新后的令牌不应通过其他应用的受众校验")
		}
	})

	t.Run("AppID 查不到应用时回退为无受众且不阻断刷新", func(t *testing.T) {
		rt, err := ts.GenerateRefreshToken(user, "missing-app-id")
		if err != nil {
			t.Fatalf("生成 refresh_token 失败: %v", err)
		}
		at, _, err := ts.RefreshAccessToken(rt)
		if err != nil {
			t.Fatalf("AppID 悬空不应阻断刷新: %v", err)
		}
		claims, err := ts.ValidateAccessToken(at)
		if err != nil {
			t.Fatalf("宽松验签应通过: %v", err)
		}
		if aud, _ := claims.GetAudience(); len(aud) != 0 {
			t.Fatalf("应回退为无受众，实际 %v", aud)
		}
	})
}
