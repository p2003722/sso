package service

import (
	"path/filepath"
	"testing"

	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupUserSearchTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	dbFile := filepath.Join(t.TempDir(), "test_user_search.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("无法开启测试数据库: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil && sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	if err := db.AutoMigrate(&database.User{}); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	users := []database.User{
		{
			ID:          "ef370a1b-2222-4333-8444-555566667777",
			Username:    "alice_demo",
			DisplayName: "示例用户甲",
			Email:       "alice@example.com",
			Phone:       "13800001111",
			Role:        "user",
			IsActive:    true,
		},
		{
			ID:          "11223344-aaaa-4bbb-8ccc-dddddddddddd",
			Username:    "bob_demo",
			DisplayName: "示例用户乙",
			Email:       "bob@example.org",
			Phone:       "13900002222",
			Role:        "user",
			IsActive:    true,
		},
	}
	for i := range users {
		if err := db.Create(&users[i]).Error; err != nil {
			t.Fatalf("创建测试用户失败: %v", err)
		}
	}
	return db
}

func TestListUsersSearch(t *testing.T) {
	db := setupUserSearchTestDB(t)
	userService := NewUserService(db, nil)

	cases := []struct {
		name      string
		keyword   string
		wantTotal int64
		wantID    string
	}{
		{
			name:      "完整UUID精确命中",
			keyword:   "ef370a1b-2222-4333-8444-555566667777",
			wantTotal: 1,
			wantID:    "ef370a1b-2222-4333-8444-555566667777",
		},
		{
			name:      "UUID前缀片段命中",
			keyword:   "ef370",
			wantTotal: 1,
			wantID:    "ef370a1b-2222-4333-8444-555566667777",
		},
		{
			name:      "大写带空格UUID片段忽略大小写命中",
			keyword:   " EF370A1B ",
			wantTotal: 1,
			wantID:    "ef370a1b-2222-4333-8444-555566667777",
		},
		{
			name:      "手机号片段命中",
			keyword:   "0002222",
			wantTotal: 1,
			wantID:    "11223344-aaaa-4bbb-8ccc-dddddddddddd",
		},
		{
			name:      "用户名命中",
			keyword:   "ALICE_DEMO",
			wantTotal: 1,
			wantID:    "ef370a1b-2222-4333-8444-555566667777",
		},
		{
			name:      "邮箱命中",
			keyword:   "bob@example.org",
			wantTotal: 1,
			wantID:    "11223344-aaaa-4bbb-8ccc-dddddddddddd",
		},
		{
			name:      "昵称命中",
			keyword:   "用户甲",
			wantTotal: 1,
			wantID:    "ef370a1b-2222-4333-8444-555566667777",
		},
		{
			name:      "不存在的关键字返回空",
			keyword:   "not-found-keyword-xyz",
			wantTotal: 0,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			users, total, err := userService.ListUsers(tc.keyword, 1, 20)
			if err != nil {
				t.Fatalf("ListUsers(%q) 返回错误: %v", tc.keyword, err)
			}
			if total != tc.wantTotal {
				t.Fatalf("ListUsers(%q) 总数不符：期望 %d，实际 %d", tc.keyword, tc.wantTotal, total)
			}
			if tc.wantID != "" && (len(users) != 1 || users[0].ID != tc.wantID) {
				t.Fatalf("ListUsers(%q) 命中用户不符：期望 %s，实际 %+v", tc.keyword, tc.wantID, users)
			}
		})
	}
}

func TestAIOpsQueryUsersSearchByUUIDAndPhone(t *testing.T) {
	db := setupUserSearchTestDB(t)
	aiopsService := NewAIOpsService(db, nil)

	byUUID := aiopsService.QueryUsers(" EF370 ", 20)
	if len(byUUID) != 1 || byUUID[0]["id"] != "ef370a1b-2222-4333-8444-555566667777" {
		t.Fatalf("QueryUsers 按 UUID 片段搜索失败，实际返回: %+v", byUUID)
	}

	byPhone := aiopsService.QueryUsers("1390000", 20)
	if len(byPhone) != 1 || byPhone[0]["id"] != "11223344-aaaa-4bbb-8ccc-dddddddddddd" {
		t.Fatalf("QueryUsers 按手机号片段搜索失败，实际返回: %+v", byPhone)
	}
}
