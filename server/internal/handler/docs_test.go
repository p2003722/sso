package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestDocsHandler_HandleAIDocs(t *testing.T) {
	// Setup in-memory DB
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("failed to connect database: %v", err)
	}
	db.AutoMigrate(&database.SystemSetting{})

	// Set custom frontend_url
	db.Create(&database.SystemSetting{
		Key:   "frontend_url",
		Value: "https://auth.example.com",
	})

	cfg := &config.Config{
		FrontendURL: "https://auth.example.com",
	}

	docsHandler := NewDocsHandler(db, cfg)

	req := httptest.NewRequest("GET", "/api/docs/ai", nil)
	rec := httptest.NewRecorder()

	docsHandler.HandleAIDocs(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d", rec.Code)
	}

	contentType := rec.Header().Get("Content-Type")
	if !strings.Contains(contentType, "text/markdown") {
		t.Fatalf("expected text/markdown, got %s", contentType)
	}

	body := rec.Body.String()
	if !strings.Contains(body, "https://auth.example.com/api/auth/miniapp/exchange") {
		t.Fatalf("expected body to contain miniapp endpoint with base URL, got:\n%s", body)
	}
	if !strings.Contains(body, "https://auth.example.com/api/oauth/authorize") {
		t.Fatalf("expected body to contain oauth authorize endpoint, got:\n%s", body)
	}
	for _, keyword := range []string{"session_scope", "client_platform", "session_mode", "end_session_endpoint", "id_token_hint", "/api/oauth/introspect"} {
		if !strings.Contains(body, keyword) {
			t.Fatalf("expected body to contain %q", keyword)
		}
	}
}
