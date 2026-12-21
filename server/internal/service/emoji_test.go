package service

import (
	"path/filepath"
	"testing"
	"time"

	"sso-server/internal/database"
	"sso-server/internal/provider"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestNormalizeLegacyEmoji(t *testing.T) {
	if len(softbankPUAEmojiMap) < 450 {
		t.Fatalf("SoftBank 私有区 Emoji 映射表条目数异常偏少: %d", len(softbankPUAEmojiMap))
	}

	cases := []struct {
		name string
		in   string
		want string
	}{
		{name: "普通中英文保持不变", in: "测试用户 Alice 123", want: "测试用户 Alice 123"},
		{name: "标准Emoji保持不变", in: "你好💜🎉", want: "你好💜🎉"},
		{name: "微信紫心U+E32D转换", in: "示例昵称(\ue32d测试\ue32d)", want: "示例昵称(💜测试💜)"},
		{name: "红心U+E022转换", in: "\ue022", want: "\u2764\uFE0F"},
		{name: "玫瑰U+E032转换", in: "\ue032", want: "\U0001F339"},
		{name: "微笑U+E056转换", in: "\ue056", want: "\U0001F60A"},
		{name: "花痴U+E106转换", in: "\ue106", want: "\U0001F60D"},
		{name: "闪光U+E32E转换", in: "\ue32e", want: "\u2728"},
		{name: "笑哭U+E412转换", in: "\ue412", want: "\U0001F602"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := NormalizeLegacyEmoji(tc.in); got != tc.want {
				t.Fatalf("NormalizeLegacyEmoji(%q) 结果不符：期望 %q，实得 %q", tc.in, tc.want, got)
			}
		})
	}
}

func TestSocialLoginNormalizesLegacyEmojiNickname(t *testing.T) {
	origDir := avatarUploadDir
	avatarUploadDir = t.TempDir()
	t.Cleanup(func() { avatarUploadDir = origDir })

	dbFile := filepath.Join(t.TempDir(), "test_emoji.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("开启测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	if err := db.AutoMigrate(
		&database.User{},
		&database.UserIdentity{},
		&database.Session{},
		&database.AuditLog{},
		&database.SystemSetting{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	authSvc := NewAuthService(db, time.Hour, NewIPService("", ""))
	userSvc := NewUserService(db, NewIPService("", ""))

	user, _, err := authSvc.SocialLogin("wechat_mp", &provider.UserInfo{
		ProviderUserID: "wx_emoji_001",
		Name:           "示例(\ue32d微信昵称\ue32d)",
	}, "203.0.113.10", "test-ua", "dev-emoji")
	if err != nil {
		t.Fatalf("微信登录建号失败: %v", err)
	}
	if user.DisplayName != "示例(💜微信昵称💜)" {
		t.Fatalf("用户昵称未归一化为标准 Emoji，实得 %q", user.DisplayName)
	}

	var ident database.UserIdentity
	if err := db.Where("user_id = ? AND provider = ?", user.ID, "wechat_mp").First(&ident).Error; err != nil {
		t.Fatalf("查询身份记录失败: %v", err)
	}
	if ident.ProviderName != "示例(💜微信昵称💜)" {
		t.Fatalf("身份记录昵称未归一化为标准 Emoji，实得 %q", ident.ProviderName)
	}

	updated, err := userSvc.UpdateProfile(user.ID, "新昵称\ue32d", "", "")
	if err != nil {
		t.Fatalf("更新资料失败: %v", err)
	}
	if updated.DisplayName != "新昵称💜" {
		t.Fatalf("更新资料未归一化旧版 Emoji，实得 %q", updated.DisplayName)
	}
}
