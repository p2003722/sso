package service

import (
	"testing"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestBrandingCache_PrecedenceAndInvalidate(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("打开内存数据库失败: %v", err)
	}
	if err := db.AutoMigrate(&database.SystemSetting{}); err != nil {
		t.Fatalf("迁移表失败: %v", err)
	}

	t.Setenv("SITE_TITLE", "环境标题")
	t.Setenv("BRAND_NAME", "环境品牌")
	t.Setenv("LOGO_URL", "/env/logo.png")

	cache := NewBrandingCache()
	cfg := &config.Config{SiteName: "配置站点名"}

	got := cache.Get(db, cfg)
	if got.SiteTitle != "环境标题" || got.BrandName != "环境品牌" || got.LogoURL != "/env/logo.png" {
		t.Fatalf("环境变量兜底不符合预期: %+v", got)
	}

	// 写入 DB 覆盖后未失效前命中缓存，失效后立即生效
	if err := db.Create(&database.SystemSetting{Key: SettingSiteTitle, Value: "后台热更标题"}).Error; err != nil {
		t.Fatalf("写入覆盖失败: %v", err)
	}
	if err := db.Create(&database.SystemSetting{Key: SettingLogoURL, Value: "https://cdn.example.com/new.png"}).Error; err != nil {
		t.Fatalf("写入 Logo 覆盖失败: %v", err)
	}
	cache.Invalidate()

	got2 := cache.Get(db, cfg)
	if got2.SiteTitle != "后台热更标题" || got2.LogoURL != "https://cdn.example.com/new.png" || got2.BrandName != "环境品牌" {
		t.Fatalf("DB 覆盖叠加 env 兜底不符合预期: %+v", got2)
	}

	// 删除 DB 覆盖后立即恢复 env 兜底
	db.Where("key = ?", SettingSiteTitle).Delete(&database.SystemSetting{})
	cache.Invalidate()

	got3 := cache.Get(db, cfg)
	if got3.SiteTitle != "环境标题" {
		t.Fatalf("清除 DB 覆盖后应恢复 env 兜底，实际 %q", got3.SiteTitle)
	}
}

func TestSanitizeBrandingAssetURL(t *testing.T) {
	valid := []string{"", "/custom/logo.jpg", "https://cdn.example.com/logo.png", "http://127.0.0.1:8080/uploads/a.png"}
	for _, u := range valid {
		if _, err := SanitizeBrandingAssetURL(u); err != nil {
			t.Errorf("合法资源地址 %q 应放行，实际报错: %v", u, err)
		}
	}

	invalid := []string{"javascript:alert(1)", "data:image/svg+xml;base64,xxx", "//evil.com/a.png", "/bad path.png", `https://a.com\evil`}
	for _, u := range invalid {
		if _, err := SanitizeBrandingAssetURL(u); err == nil {
			t.Errorf("危险资源地址 %q 必须拒绝", u)
		}
	}
}
