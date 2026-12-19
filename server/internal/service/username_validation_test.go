package service

import (
	"os"
	"strings"
	"testing"
	"time"

	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestValidateUsername(t *testing.T) {
	tests := []struct {
		name     string
		username string
		wantErr  bool
	}{
		// 合法用例
		{"valid lowercase", "john_doe", false},
		{"valid uppercase", "JohnDoe", false},
		{"valid mixed and numbers", "user_12345", false},
		{"valid with underscore prefix", "_system_user", false},
		{"valid min length 3", "abc", false},
		{"valid max length 30", strings.Repeat("a", 30), false},

		// 非法用例：中文字符
		{"chinese full", "张三", true},
		{"chinese mixed", "user张三", true},

		// 非法用例：不支持短横线与特殊符号
		{"hyphen not allowed", "john-doe", true},
		{"at sign not allowed", "user@sso", true},
		{"space not allowed", "john doe", true},
		{"dot not allowed", "john.doe", true},
		{"emoji not allowed", "user🎃", true},

		// 非法用例：长度边界
		{"too short 2 chars", "ab", true},
		{"empty", "", true},
		{"too long 31 chars", strings.Repeat("a", 31), true},

		// 非法用例：保留关键字拦截（不区分大小写）
		{"reserved admin", "admin", true},
		{"reserved uppercase ADMIN", "ADMIN", true},
		{"reserved mixed Root", "Root", true},
		{"reserved oauth", "oauth", true},
		{"reserved system", "system", true},
		{"reserved login", "login", true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := ValidateUsername(tt.username)
			if (err != nil) != tt.wantErr {
				t.Errorf("ValidateUsername(%q) error = %v, wantErr %v", tt.username, err, tt.wantErr)
			}
		})
	}
}

func TestUsernameCaseInsensitive(t *testing.T) {
	dbFile := "./test_sso_username_case.db"
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("无法开启测试数据库: %v", err)
	}
	defer func() {
		sqlDB, _ := db.DB()
		if sqlDB != nil {
			sqlDB.Close()
		}
		os.Remove(dbFile)
	}()

	err = db.AutoMigrate(&database.User{}, &database.Session{}, &database.AuditLog{})
	if err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	ipService := NewIPService("", "")
	authService := NewAuthService(db, 24*time.Hour, ipService)
	userService := NewUserService(db, nil)

	// 1. 注册新用户 Sunflower
	user, err := authService.Register("sunflower@test.com", "Password123!", "Sunflower")
	if err != nil {
		t.Fatalf("注册 Sunflower 失败: %v", err)
	}
	if user.Username != "Sunflower" {
		t.Errorf("期望用户名 Sunflower，实际为 %s", user.Username)
	}

	// 2. 验证 CheckUsernameAvailable 大小写不敏感
	available, err := authService.CheckUsernameAvailable("sunflower")
	if err != nil {
		t.Fatalf("CheckUsernameAvailable 出错: %v", err)
	}
	if available {
		t.Errorf("期望 sunflower 不可用，但返回可用")
	}

	availableUpper, err := authService.CheckUsernameAvailable("SUNFLOWER")
	if err != nil {
		t.Fatalf("CheckUsernameAvailable 出错: %v", err)
	}
	if availableUpper {
		t.Errorf("期望 SUNFLOWER 不可用，但返回可用")
	}

	// 3. 再次尝试注册小写 sunflower 应该被拦截
	_, err = authService.Register("another@test.com", "Password123!", "sunflower")
	if err == nil {
		t.Errorf("期望重复注册 sunflower 报错，但成功了")
	}

	// 4. 登录测试：分别用 sunflower 和 SUNFLOWER 登录
	loginUser1, _, err := authService.Login("sunflower", "Password123!", "127.0.0.1", "test-agent", "device1")
	if err != nil {
		t.Fatalf("使用小写 sunflower 登录失败: %v", err)
	}
	if loginUser1.ID != user.ID {
		t.Errorf("登录返回用户 ID 不匹配")
	}

	loginUser2, _, err := authService.Login("SUNFLOWER", "Password123!", "127.0.0.1", "test-agent", "device2")
	if err != nil {
		t.Fatalf("使用大写 SUNFLOWER 登录失败: %v", err)
	}
	if loginUser2.ID != user.ID {
		t.Errorf("登录返回用户 ID 不匹配")
	}

	// 5. 更新资料查重测试
	user2, err := authService.Register("user2@test.com", "Password123!", "user_two")
	if err != nil {
		t.Fatalf("注册 user2 失败: %v", err)
	}

	// user2 尝试改名为 SUNFLOWER 应该被拒绝
	_, err = userService.UpdateProfile(user2.ID, "别名", "", "SUNFLOWER")
	if err == nil {
		t.Errorf("期望修改用户名为 SUNFLOWER 报错，但成功了")
	}
}
