package database

import (
	"testing"
	"time"

	"gorm.io/gorm"
)

func TestRuntimeCacheIsolationAndInvalidation(t *testing.T) {
	dbA, err := New(":memory:")
	if err != nil {
		t.Fatalf("创建内存库 A 失败: %v", err)
	}
	dbB, err := New(":memory:")
	if err != nil {
		t.Fatalf("创建内存库 B 失败: %v", err)
	}
	for _, db := range []*gorm.DB{dbA, dbB} {
		sqlDB, err := GetSQLDB(db)
		if err != nil {
			t.Fatalf("获取 sqlDB 失败: %v", err)
		}
		if _, err := RunMigrations(sqlDB); err != nil {
			t.Fatalf("执行迁移失败: %v", err)
		}
	}

	// 1. 负缓存与多 DB 隔离
	if got := GetSetting(dbA, "frontend_url", "fallback-a"); got != "fallback-a" {
		t.Fatalf("库 A 空值应返回 fallback，实际 %q", got)
	}
	if err := dbA.Save(&SystemSetting{Key: "frontend_url", Value: "https://a.example.com", UpdatedAt: time.Now()}).Error; err != nil {
		t.Fatalf("写入库 A 设置失败: %v", err)
	}
	if got := GetSetting(dbA, "frontend_url", "fallback-a"); got != "https://a.example.com" {
		t.Fatalf("AfterSave Hook 应立即失效缓存，实际 %q", got)
	}
	if got := GetSetting(dbB, "frontend_url", "fallback-b"); got != "fallback-b" {
		t.Fatalf("库 B 不应被库 A 缓存串扰，实际 %q", got)
	}

	// 2. Application CORS 缓存与自动失效
	app := &Application{
		ID:            "app-cors-1",
		Name:          "Test App",
		ClientID:      "cid-cors-1",
		RedirectURIs:  `["https://app.example.com/cb"]`,
		AllowedScopes: `["openid"]`,
		HomepageURL:   "https://app.example.com/home",
		IsDynamic:     false,
	}
	if err := dbA.Create(app).Error; err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}
	origins := GetCachedAppCORSOrigins(dbA)
	if len(origins) != 1 || origins[0] != "https://app.example.com" {
		t.Fatalf("期望返回去重后的 CORS 来源，实际 %#v", origins)
	}
	if err := dbA.Model(app).Update("homepage_url", "https://next.example.com").Error; err != nil {
		t.Fatalf("更新应用首页失败: %v", err)
	}
	origins = GetCachedAppCORSOrigins(dbA)
	if len(origins) != 1 || origins[0] != "https://next.example.com" {
		t.Fatalf("更新应用后 CORS 缓存应立即失效，实际 %#v", origins)
	}
	if len(GetCachedAppCORSOrigins(dbB)) != 0 {
		t.Fatalf("库 B CORS 列表应为空")
	}
}
