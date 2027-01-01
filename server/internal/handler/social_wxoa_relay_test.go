package handler

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestWeChatOARelay(t *testing.T) {
	dbFile := filepath.Join(t.TempDir(), "wxoa_relay_test.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("打开测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	if err := db.AutoMigrate(&database.SystemSetting{}, &database.Application{}); err != nil {
		t.Fatalf("迁移测试表失败: %v", err)
	}

	db.Create(&database.SystemSetting{Key: service.SettingPayGateBaseURL, Value: "https://pay.example.com"})
	db.Create(&database.Application{
		ID:           "app-1",
		Name:         "测试应用",
		ClientID:     "client-1",
		RedirectURIs: `["https://app.example.com/callback"]`,
		HomepageURL:  "https://portal.example.com",
	})

	h := NewSocialHandler(nil, nil, nil, db, &config.Config{
		AppEnv:      "production",
		FrontendURL: "https://sso.example.com",
	})

	// 1. 合法 PayGate 回调目标：302 保留原参数并合并 code / state
	u1 := "/api/social/wechat-oa-relay?target=" + url.QueryEscape("https://pay.example.com/c/tok123?oa_oauth=1") + "&code=wx_code_99&state=oa"
	rec1 := httptest.NewRecorder()
	h.WeChatOARelay(rec1, httptest.NewRequest(http.MethodGet, u1, nil))
	if rec1.Code != http.StatusFound {
		t.Fatalf("PayGate 合法目标期望 302，实际 %d body=%s", rec1.Code, rec1.Body.String())
	}
	loc1, err := url.Parse(rec1.Header().Get("Location"))
	if err != nil {
		t.Fatalf("Location 解析失败: %v", err)
	}
	if loc1.Scheme != "https" || loc1.Host != "pay.example.com" || loc1.Path != "/c/tok123" {
		t.Fatalf("回跳地址不正确: %s", loc1.String())
	}
	if loc1.Query().Get("oa_oauth") != "1" || loc1.Query().Get("code") != "wx_code_99" || loc1.Query().Get("state") != "oa" {
		t.Fatalf("回跳查询参数缺失: %s", loc1.RawQuery)
	}
	if rec1.Header().Get("Cache-Control") != "no-store" || rec1.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("缺少安全响应头: cache=%q ref=%q", rec1.Header().Get("Cache-Control"), rec1.Header().Get("Referrer-Policy"))
	}

	// 2. 合法已登记应用域名放行
	u2 := "/api/social/wechat-oa-relay?target=" + url.QueryEscape("https://app.example.com/pay/done") + "&code=c2"
	rec2 := httptest.NewRecorder()
	h.WeChatOARelay(rec2, httptest.NewRequest(http.MethodGet, u2, nil))
	if rec2.Code != http.StatusFound {
		t.Fatalf("已登记应用域名期望 302，实际 %d body=%s", rec2.Code, rec2.Body.String())
	}

	// 3. 各类非法/未授权目标一律 400 拒绝
	badTargets := []string{
		"",
		"https://evil.com/steal",
		"https://pay.example.com.evil.com/c/tok123",
		"javascript:alert(1)",
		"http://pay.example.com/c/tok123",
		"https://user:pass@pay.example.com/c/tok123",
	}
	for _, target := range badTargets {
		req := httptest.NewRequest(http.MethodGet, "/api/social/wechat-oa-relay?target="+url.QueryEscape(target)+"&code=abc", nil)
		rec := httptest.NewRecorder()
		h.WeChatOARelay(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("恶意或非法目标 %q 期望 400，实际 %d loc=%q", target, rec.Code, rec.Header().Get("Location"))
		}
	}
}
