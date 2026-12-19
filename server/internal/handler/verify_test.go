package handler

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"github.com/go-chi/chi/v5"
	"gorm.io/gorm"
)

func setupTestDB(t *testing.T) *gorm.DB {
	db, err := gorm.Open(sqlite.Open("file::memory:?cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatalf("failed to connect database: %v", err)
	}
	if err := db.AutoMigrate(&database.SystemSetting{}); err != nil {
		t.Fatalf("failed to migrate system_settings: %v", err)
	}
	return db
}

func TestVerifyHandler_DynamicSettings(t *testing.T) {
	db := setupTestDB(t)
	handler := NewVerifyHandler(db)

	// Insert test verification record
	filename := "MP_verify_abcdef123456.txt"
	expectedContent := "abcdef123456"
	db.Create(&database.SystemSetting{
		Key:   "wechat_verify_" + filename,
		Value: expectedContent,
	})

	r := chi.NewRouter()
	r.Get("/{filename:[a-zA-Z0-9_-]+\\.txt}", handler.HandleVerifyFile)

	req := httptest.NewRequest(http.MethodGet, "/"+filename, nil)
	w := httptest.NewRecorder()

	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d", w.Code)
	}

	contentType := w.Header().Get("Content-Type")
	if contentType != "text/plain; charset=utf-8" {
		t.Errorf("expected Content-Type text/plain; charset=utf-8, got %s", contentType)
	}

	if w.Body.String() != expectedContent {
		t.Errorf("expected body %q, got %q", expectedContent, w.Body.String())
	}
}

func TestVerifyHandler_NotFound(t *testing.T) {
	db := setupTestDB(t)
	handler := NewVerifyHandler(db)

	r := chi.NewRouter()
	r.Get("/{filename:[a-zA-Z0-9_-]+\\.txt}", handler.HandleVerifyFile)

	req := httptest.NewRequest(http.MethodGet, "/MP_verify_nonexistent.txt", nil)
	w := httptest.NewRecorder()

	r.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected status 404, got %d", w.Code)
	}
}

func TestVerifyHandler_AppLinksConfigAndServing(t *testing.T) {
	dbFile := filepath.Join(t.TempDir(), "verify_applinks.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("failed to connect database: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			sqlDB.Close()
		}
	})
	if err := db.AutoMigrate(&database.SystemSetting{}); err != nil {
		t.Fatalf("failed to migrate system_settings: %v", err)
	}

	handler := NewVerifyHandler(db)
	r := chi.NewRouter()
	r.Get("/.well-known/assetlinks.json", handler.HandleAssetLinks)
	r.Get("/.well-known/apple-app-site-association", handler.HandleAppleAppSiteAssociation)
	r.Get("/apple-app-site-association", handler.HandleAppleAppSiteAssociation)
	r.Get("/api/admin/app-links", handler.GetAppLinksConfig)
	r.Put("/api/admin/app-links", handler.UpdateAppLinksConfig)

	// 1. 未配置时公开端点均返回 404
	for _, p := range []string{"/.well-known/assetlinks.json", "/.well-known/apple-app-site-association", "/apple-app-site-association"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusNotFound {
			t.Fatalf("未配置时 %s 应返回 404，实际 %d", p, w.Code)
		}
	}

	// 2. 格式校验：assetlinks 必须是 JSON 数组，AASA 必须是 JSON 对象
	invalidCases := []struct {
		name string
		body string
	}{
		{"assetlinks 非数组对象", `{"assetlinks_json":"{\"a\":1}","apple_app_site_association":""}`},
		{"assetlinks 为 null", `{"assetlinks_json":"null","apple_app_site_association":""}`},
		{"aasa 为数组", `{"assetlinks_json":"","apple_app_site_association":"[]"}`},
		{"aasa 为 null", `{"assetlinks_json":"","apple_app_site_association":"null"}`},
		{"非法 JSON", `{"assetlinks_json":"[bad","apple_app_site_association":""}`},
	}
	for _, c := range invalidCases {
		req := httptest.NewRequest(http.MethodPut, "/api/admin/app-links", strings.NewReader(c.body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s 期望返回 400，实际 %d: %s", c.name, w.Code, w.Body.String())
		}
	}

	// 3. 保存合法配置并验证公开端点与读取接口
	assetLinksVal := `[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"com.example.demo","sha256_cert_fingerprints":["AA:BB"]}}]`
	aasaVal := `{"applinks":{"details":[{"appIDs":["TEAM.com.example.demo"],"components":[{"/":"/app/*"}]}]}}`

	putBody := `{"assetlinks_json":"[{\"relation\":[\"delegate_permission/common.handle_all_urls\"],\"target\":{\"namespace\":\"android_app\",\"package_name\":\"com.example.demo\",\"sha256_cert_fingerprints\":[\"AA:BB\"]}}]","apple_app_site_association":"{\"applinks\":{\"details\":[{\"appIDs\":[\"TEAM.com.example.demo\"],\"components\":[{\"/\":\"/app/*\"}]}]}}"}`
	putReq := httptest.NewRequest(http.MethodPut, "/api/admin/app-links", strings.NewReader(putBody))
	putReq.Header.Set("Content-Type", "application/json")
	putW := httptest.NewRecorder()
	r.ServeHTTP(putW, putReq)
	if putW.Code != http.StatusOK {
		t.Fatalf("保存合法 AppLinks 期望 200，实际 %d: %s", putW.Code, putW.Body.String())
	}

	// 验证 /.well-known/assetlinks.json
	alReq := httptest.NewRequest(http.MethodGet, "/.well-known/assetlinks.json", nil)
	alW := httptest.NewRecorder()
	r.ServeHTTP(alW, alReq)
	if alW.Code != http.StatusOK || !strings.Contains(alW.Header().Get("Content-Type"), "application/json") || alW.Body.String() != assetLinksVal {
		t.Errorf("assetlinks.json 响应异常: status=%d ct=%s body=%s", alW.Code, alW.Header().Get("Content-Type"), alW.Body.String())
	}

	// 验证 AASA 两个路径
	for _, p := range []string{"/.well-known/apple-app-site-association", "/apple-app-site-association"} {
		aasaReq := httptest.NewRequest(http.MethodGet, p, nil)
		aasaW := httptest.NewRecorder()
		r.ServeHTTP(aasaW, aasaReq)
		if aasaW.Code != http.StatusOK || !strings.Contains(aasaW.Header().Get("Content-Type"), "application/json") || aasaW.Body.String() != aasaVal {
			t.Errorf("%s 响应异常: status=%d body=%s", p, aasaW.Code, aasaW.Body.String())
		}
	}

	// 4. 传入空串停用后恢复 404
	clearReq := httptest.NewRequest(http.MethodPut, "/api/admin/app-links", strings.NewReader(`{"assetlinks_json":"","apple_app_site_association":""}`))
	clearReq.Header.Set("Content-Type", "application/json")
	clearW := httptest.NewRecorder()
	r.ServeHTTP(clearW, clearReq)
	if clearW.Code != http.StatusOK {
		t.Fatalf("清空配置期望 200，实际 %d", clearW.Code)
	}

	alAfterReq := httptest.NewRequest(http.MethodGet, "/.well-known/assetlinks.json", nil)
	alAfterW := httptest.NewRecorder()
	r.ServeHTTP(alAfterW, alAfterReq)
	if alAfterW.Code != http.StatusNotFound {
		t.Errorf("清空后 /.well-known/assetlinks.json 应返回 404，实际 %d", alAfterW.Code)
	}
}
