package handler

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupFullTestDB(t *testing.T) (*gorm.DB, *config.Config, *SocialHandler, *service.OAuthService) {
	db, err := gorm.Open(sqlite.Open("file::memory:?cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatalf("failed to connect database: %v", err)
	}

	err = db.AutoMigrate(
		&database.User{},
		&database.UserIdentity{},
		&database.Session{},
		&database.Application{},
		&database.ApplicationMiniapp{},
		&database.Consent{},
		&database.RefreshToken{},
		&database.TempSocialLogin{},
		&database.SystemSetting{},
		&database.AuditLog{},
	)
	if err != nil {
		t.Fatalf("failed to auto migrate: %v", err)
	}

	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("failed to generate rsa key: %v", err)
	}

	cfg := &config.Config{
		JWTExpiry:     2 * time.Hour,
		SessionExpiry: 24 * time.Hour,
		FrontendURL:   "http://localhost:3000",
		JWTPrivateKey: privKey,
		JWTPublicKey:  &privKey.PublicKey,
		JWTKeyID:      "test-key-id",
	}

	ipService := service.NewIPService("", "")
	authService := service.NewAuthService(db, cfg.SessionExpiry, ipService)
	tokenService := service.NewTokenService(db, cfg)
	oauthService := service.NewOAuthService(db)

	socialHandler := NewSocialHandler(authService, tokenService, oauthService, db, cfg)

	return db, cfg, socialHandler, oauthService
}

func TestMiniAppExchange_NotRegistered(t *testing.T) {
	db, _, socialHandler, oauthService := setupFullTestDB(t)

	// Create test application
	app, secret, err := oauthService.CreateApplication("测试小程序", []string{"http://localhost/cb"}, []string{"openid", "profile"}, true, "", "", "", false, false, "miniapp", false)
	if err != nil {
		t.Fatalf("create application failed: %v", err)
	}

	reqBody := map[string]string{
		"client_id":     app.ClientID,
		"client_secret": secret,
		"unionid":       "unionid_new_user_123",
	}
	bodyBytes, _ := json.Marshal(reqBody)

	req := httptest.NewRequest(http.MethodPost, "/api/auth/miniapp/exchange", bytes.NewReader(bodyBytes))
	w := httptest.NewRecorder()

	socialHandler.MiniAppExchange(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Registered bool   `json:"registered"`
		Authorized bool   `json:"authorized"`
		TempToken  string `json:"temp_token"`
		BindURL    string `json:"bind_url"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}

	if resp.Registered != false {
		t.Errorf("expected registered false, got %v", resp.Registered)
	}
	if resp.Authorized != false {
		t.Errorf("expected authorized false, got %v", resp.Authorized)
	}
	if resp.TempToken == "" {
		t.Error("expected non-empty temp_token")
	}
	if resp.BindURL == "" {
		t.Error("expected non-empty bind_url")
	}

	// Verify temp social login record was created
	var tempLogin database.TempSocialLogin
	if err := db.First(&tempLogin, "id = ?", resp.TempToken).Error; err != nil {
		t.Errorf("expected temp social login record in db: %v", err)
	}
	if tempLogin.ProviderUserID != "unionid_new_user_123" {
		t.Errorf("expected unionid_new_user_123, got %s", tempLogin.ProviderUserID)
	}
}

func TestMiniAppExchange_RegisteredNotAuthorized(t *testing.T) {
	db, _, socialHandler, oauthService := setupFullTestDB(t)

	app, secret, _ := oauthService.CreateApplication("测试小程序", []string{"http://localhost/cb"}, []string{"openid", "profile"}, true, "", "", "", false, false, "miniapp", false)

	// Create user
	user := database.User{
		ID:          "user_test_1",
		Username:    "wechat_user_1",
		DisplayName: "微信用户1",
		IsActive:    true,
	}
	db.Create(&user)

	// Create UserIdentity with wechat provider
	identity := database.UserIdentity{
		ID:             "id_1",
		UserID:         user.ID,
		Provider:       "wechat_miniapp",
		ProviderUserID: "unionid_registered_user",
	}
	db.Create(&identity)

	reqBody := map[string]string{
		"client_id":     app.ClientID,
		"client_secret": secret,
		"unionid":       "unionid_registered_user",
	}
	bodyBytes, _ := json.Marshal(reqBody)

	req := httptest.NewRequest(http.MethodPost, "/api/auth/miniapp/exchange", bytes.NewReader(bodyBytes))
	w := httptest.NewRecorder()

	socialHandler.MiniAppExchange(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Registered bool   `json:"registered"`
		Authorized bool   `json:"authorized"`
		UserID     string `json:"user_id"`
		ConsentURL string `json:"consent_url"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}

	if resp.Registered != true {
		t.Errorf("expected registered true, got %v", resp.Registered)
	}
	if resp.Authorized != false {
		t.Errorf("expected authorized false, got %v", resp.Authorized)
	}
	if resp.ConsentURL == "" {
		t.Error("expected non-empty consent_url")
	}
	if !strings.Contains(resp.ConsentURL, "/consent?") {
		t.Errorf("expected consent_url to point to /consent, got %s", resp.ConsentURL)
	}
}

func TestMiniAppExchange_RegisteredAndAuthorized(t *testing.T) {
	db, _, socialHandler, oauthService := setupFullTestDB(t)

	app, secret, _ := oauthService.CreateApplication("测试小程序", []string{"http://localhost/cb"}, []string{"openid", "profile"}, true, "", "", "", false, false, "miniapp", false)

	user := database.User{
		ID:          "user_test_2",
		Username:    "wechat_user_2",
		DisplayName: "微信用户2",
		IsActive:    true,
	}
	db.Create(&user)

	identity := database.UserIdentity{
		ID:             "id_2",
		UserID:         user.ID,
		Provider:       "wechat", // Test cross-provider unionid matching
		ProviderUserID: "unionid_authorized_user",
	}
	db.Create(&identity)

	// Create Consent
	consent := database.Consent{
		ID:            "consent_1",
		UserID:        user.ID,
		AppID:         app.ID,
		GrantedScopes: `["openid","profile"]`,
	}
	db.Create(&consent)

	reqBody := map[string]string{
		"client_id":     app.ClientID,
		"client_secret": secret,
		"unionid":       "unionid_authorized_user",
	}
	bodyBytes, _ := json.Marshal(reqBody)

	req := httptest.NewRequest(http.MethodPost, "/api/auth/miniapp/exchange", bytes.NewReader(bodyBytes))
	w := httptest.NewRecorder()

	socialHandler.MiniAppExchange(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Registered   bool                   `json:"registered"`
		Authorized   bool                   `json:"authorized"`
		AccessToken  string                 `json:"access_token"`
		RefreshToken string                 `json:"refresh_token"`
		User         map[string]interface{} `json:"user"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}

	if resp.Registered != true {
		t.Errorf("expected registered true, got %v", resp.Registered)
	}
	if resp.Authorized != true {
		t.Errorf("expected authorized true, got %v", resp.Authorized)
	}
	if resp.AccessToken == "" {
		t.Error("expected non-empty access_token")
	}
	if resp.RefreshToken == "" {
		t.Error("expected non-empty refresh_token")
	}
	if resp.User["id"] != user.ID {
		t.Errorf("expected user id %s, got %v", user.ID, resp.User["id"])
	}
}

func TestMiniApp_ConsentFlow_Full(t *testing.T) {
	db, cfg, socialHandler, oauthService := setupFullTestDB(t)

	tokenService := service.NewTokenService(db, cfg)
	ipService := service.NewIPService("", "")
	authService := service.NewAuthService(db, cfg.SessionExpiry, ipService)
	oauthHandler := NewOAuthHandler(oauthService, tokenService, authService, db, cfg)

	app, secret, _ := oauthService.CreateApplication("测试小程序应用", []string{"http://localhost/cb"}, []string{"openid", "profile", "email"}, true, "", "", "", false, false, "miniapp", false)

	user := database.User{
		ID:          "user_consent_test",
		Username:    "test_user",
		DisplayName: "测试小助手",
		Email:       "test@example.com",
		IsActive:    true,
	}
	db.Create(&user)

	identity := database.UserIdentity{
		ID:             "id_consent_test",
		UserID:         user.ID,
		Provider:       "wechat_miniapp",
		ProviderUserID: "unionid_consent_flow",
	}
	db.Create(&identity)

	// Step 1: Exchange -> should return registered=true, authorized=false, consent_token
	reqBody := map[string]string{
		"client_id":     app.ClientID,
		"client_secret": secret,
		"unionid":       "unionid_consent_flow",
	}
	bodyBytes, _ := json.Marshal(reqBody)

	req := httptest.NewRequest(http.MethodPost, "/api/auth/miniapp/exchange", bytes.NewReader(bodyBytes))
	w := httptest.NewRecorder()
	socialHandler.MiniAppExchange(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("exchange failed: %v", w.Body.String())
	}

	var exchangeResp struct {
		Registered   bool   `json:"registered"`
		Authorized   bool   `json:"authorized"`
		ConsentToken string `json:"consent_token"`
		ConsentURL   string `json:"consent_url"`
	}
	json.Unmarshal(w.Body.Bytes(), &exchangeResp)

	if exchangeResp.ConsentToken == "" {
		t.Fatalf("expected non-empty consent_token")
	}

	// Step 2: GET /api/oauth/consent?consent_token=... (No session cookie)
	getConsentReq := httptest.NewRequest(http.MethodGet, "/api/oauth/consent?consent_token="+exchangeResp.ConsentToken, nil)
	getConsentW := httptest.NewRecorder()
	oauthHandler.GetConsentInfo(getConsentW, getConsentReq)

	if getConsentW.Code != http.StatusOK {
		t.Fatalf("GetConsentInfo failed: status %d, body %s", getConsentW.Code, getConsentW.Body.String())
	}

	var consentInfo struct {
		Data struct {
			AppName string `json:"app_name"`
			User    struct {
				Name  string `json:"name"`
				Email string `json:"email"`
			} `json:"user"`
		} `json:"data"`
	}
	json.Unmarshal(getConsentW.Body.Bytes(), &consentInfo)

	if consentInfo.Data.AppName != "测试小程序应用" {
		t.Errorf("expected app_name '测试小程序应用', got %s", consentInfo.Data.AppName)
	}
	if consentInfo.Data.User.Name != "测试小助手" {
		t.Errorf("expected user name '测试小助手', got %s", consentInfo.Data.User.Name)
	}

	// Step 3: POST /api/oauth/consent/approve with consent_token
	approveBody := map[string]interface{}{
		"client_id":     app.ClientID,
		"consent_token": exchangeResp.ConsentToken,
		"scopes":        []string{"openid", "profile", "email"},
	}
	approveBytes, _ := json.Marshal(approveBody)
	approveReq := httptest.NewRequest(http.MethodPost, "/api/oauth/consent/approve", bytes.NewReader(approveBytes))
	approveW := httptest.NewRecorder()
	oauthHandler.ApproveConsent(approveW, approveReq)

	if approveW.Code != http.StatusOK {
		t.Fatalf("ApproveConsent failed: status %d, body %s", approveW.Code, approveW.Body.String())
	}

	// Step 4: Call exchange again -> should now be registered=true, authorized=true with Token!
	reExchangeReq := httptest.NewRequest(http.MethodPost, "/api/auth/miniapp/exchange", bytes.NewReader(bodyBytes))
	reExchangeW := httptest.NewRecorder()
	socialHandler.MiniAppExchange(reExchangeW, reExchangeReq)

	var reExchangeResp struct {
		Registered  bool   `json:"registered"`
		Authorized  bool   `json:"authorized"`
		AccessToken string `json:"access_token"`
	}
	json.Unmarshal(reExchangeW.Body.Bytes(), &reExchangeResp)

	if !reExchangeResp.Registered || !reExchangeResp.Authorized || reExchangeResp.AccessToken == "" {
		t.Fatalf("expected fully authorized after consent flow, got: %+v", reExchangeResp)
	}
}

func TestAutoConsent_MiniAppExchange(t *testing.T) {
	db, _, socialHandler, oauthService := setupFullTestDB(t)

	// Enable auto_consent in system settings
	db.Create(&database.SystemSetting{
		Key:   "auto_consent",
		Value: "true",
	})

	// Create test application
	app, secret, err := oauthService.CreateApplication("全能通用应用", []string{"http://localhost/cb"}, []string{"openid", "profile", "email"}, true, "", "", "", false, false, "universal", false)
	if err != nil {
		t.Fatalf("create application failed: %v", err)
	}

	// Create existing user with wechat_miniapp identity
	user := database.User{
		ID:          "user_auto_consent_test",
		Username:    "auto_consent_user",
		DisplayName: "自动授权用户",
		IsActive:    true,
	}
	db.Create(&user)

	identity := database.UserIdentity{
		ID:             "identity_auto_consent",
		UserID:         user.ID,
		Provider:       "wechat_miniapp",
		ProviderUserID: "unionid_auto_consent_123",
	}
	db.Create(&identity)

	// Call exchange with auto_consent=true -> should directly return authorized=true without prompt
	reqBody := map[string]string{
		"client_id":     app.ClientID,
		"client_secret": secret,
		"unionid":       "unionid_auto_consent_123",
	}
	bodyBytes, _ := json.Marshal(reqBody)

	req := httptest.NewRequest(http.MethodPost, "/api/auth/miniapp/exchange", bytes.NewReader(bodyBytes))
	w := httptest.NewRecorder()

	socialHandler.MiniAppExchange(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Registered  bool   `json:"registered"`
		Authorized  bool   `json:"authorized"`
		AccessToken string `json:"access_token"`
	}
	json.Unmarshal(w.Body.Bytes(), &resp)

	if !resp.Registered {
		t.Errorf("expected registered=true, got %v", resp.Registered)
	}
	if !resp.Authorized {
		t.Errorf("expected authorized=true with auto_consent enabled, got %v", resp.Authorized)
	}
	if resp.AccessToken == "" {
		t.Errorf("expected access_token to be issued directly")
	}
}
