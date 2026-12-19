package handler

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/service"

	"gorm.io/gorm"
)

// miniappPhoneSeq 为每个用例分配互不冲突的手机号。
var miniappPhoneSeq int64

// miniappWxSeq 为每个用例分配互不冲突的 mock 小程序 appid
// （wx_app_id 全局唯一：同一小程序只允许挂一个应用，共享测试库下不可复用）。
var miniappWxSeq int64

// wxMock 是微信服务端接口的本地替身，按真实响应结构返回数据。
type wxMock struct {
	server   *httptest.Server
	phone    string
	phoneErr int
	openID   string
	unionID  string
	codeErr  int
}

func newWxMock(t *testing.T) *wxMock {
	m := &wxMock{
		phone:   "13800138000",
		openID:  "mock_openid_001",
		unionID: "mock_unionid_001",
	}
	mux := http.NewServeMux()

	mux.HandleFunc("/cgi-bin/stable_token", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"access_token": "mock_wx_access_token",
			"expires_in":   7200,
		})
	})

	mux.HandleFunc("/cgi-bin/token", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"access_token": "mock_wx_access_token",
			"expires_in":   7200,
		})
	})

	mux.HandleFunc("/wxa/business/getuserphonenumber", func(w http.ResponseWriter, r *http.Request) {
		if m.phoneErr != 0 {
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"errcode": m.phoneErr,
				"errmsg":  "invalid code",
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"errcode": 0,
			"errmsg":  "ok",
			"phone_info": map[string]interface{}{
				"phoneNumber":     "86" + m.phone,
				"purePhoneNumber": m.phone,
				"countryCode":     "86",
			},
		})
	})

	mux.HandleFunc("/sns/jscode2session", func(w http.ResponseWriter, r *http.Request) {
		if m.codeErr != 0 {
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"errcode": m.codeErr,
				"errmsg":  "invalid code",
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"openid":      m.openID,
			"unionid":     m.unionID,
			"session_key": "mock_session_key",
		})
	})

	m.server = httptest.NewServer(mux)
	t.Cleanup(m.server.Close)
	return m
}

// setupMiniappTestEnv 在共享测试库上装配 MiniappHandler，并把微信接口指向本地替身。
func setupMiniappTestEnv(t *testing.T, wx *wxMock) (*gorm.DB, *config.Config, *MiniappHandler, *service.OAuthService, *service.TokenService, *database.User) {
	// 自动建号会调用 GenerateIdenticon（相对路径 ./data/uploads 落盘），
	// 切到临时目录执行，避免在 internal/handler 下留下测试副产物。
	t.Chdir(t.TempDir())

	db, cfg, _, oauthService := setupFullTestDB(t)

	ipService := service.NewIPService("", "")
	authService := service.NewAuthService(db, cfg.SessionExpiry, ipService)
	tokenService := service.NewTokenService(db, cfg)
	userService := service.NewUserService(db, ipService)
	miniappService := service.NewMiniAppService(db, cfg)

	// 将微信 API 基地址指向本地替身。
	db.Save(&database.SystemSetting{Key: service.SettingMiniAppAPIBase, Value: wx.server.URL})
	// 测试库为进程内共享内存库，每个用例必须使用独立的 openid / unionid / 手机号，避免身份与号码串台。
	wx.openID = fmt.Sprintf("openid_%s", t.Name())
	wx.unionID = fmt.Sprintf("unionid_%s", t.Name())
	wx.phone = fmt.Sprintf("139%08d", atomic.AddInt64(&miniappPhoneSeq, 1))

	handler := NewMiniappHandler(authService, tokenService, oauthService, userService, miniappService, db, cfg)

	user := &database.User{
		ID:          fmt.Sprintf("user_%s", t.Name()),
		Username:    fmt.Sprintf("miniapp_%s", t.Name()),
		DisplayName: "小程序用户",
		Role:        "user",
		IsActive:    true,
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	return db, cfg, handler, oauthService, tokenService, user
}

// createMiniApp 创建一个已配置小程序凭据的应用，返回应用与明文 secret。
func createMiniApp(t *testing.T, h *MiniappHandler, oauthService *service.OAuthService, name string, confidential, autoRegister bool) (*database.Application, string) {
	t.Helper()
	app, secret, err := oauthService.CreateApplication(name, []string{"http://localhost/cb"}, []string{"openid"}, confidential, "", "", "", false, false, "miniapp", autoRegister)
	if err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}
	wxAppID := fmt.Sprintf("wx%016x", atomic.AddInt64(&miniappWxSeq, 1))
	if _, err := h.miniappService.ReplaceMiniApps(app.ID, []service.MiniAppInput{{WxAppID: wxAppID, WxSecret: "wx_mock_secret"}}); err != nil {
		t.Fatalf("写入小程序凭据失败: %v", err)
	}
	return app, secret
}

func postJSON(t *testing.T, h *MiniappHandler, path, token string, body interface{}) *httptest.ResponseRecorder {
	t.Helper()
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()

	switch path {
	case "/api/miniapp/login":
		h.Login(w, req)
	case "/api/miniapp/phone-bind":
		h.BindPhoneNumber(w, req)
	default:
		t.Fatalf("未支持的测试路径: %s", path)
	}
	return w
}

func TestMiniappPhoneBind_Unauthorized(t *testing.T) {
	wx := newWxMock(t)
	_, _, handler, _, _, _ := setupMiniappTestEnv(t, wx)

	w := postJSON(t, handler, "/api/miniapp/phone-bind", "", map[string]string{
		"client_id": "any_client_id",
		"code":      "any_code",
	})
	if w.Code != http.StatusUnauthorized {
		t.Errorf("期望 401，实际 %d: %s", w.Code, w.Body.String())
	}
}

func TestMiniappPhoneBind_MissingFields(t *testing.T) {
	wx := newWxMock(t)
	_, _, handler, _, tokenService, user := setupMiniappTestEnv(t, wx)

	token, err := tokenService.GenerateAccessToken(user, "", "")
	if err != nil {
		t.Fatalf("生成 token 失败: %v", err)
	}

	w := postJSON(t, handler, "/api/miniapp/phone-bind", token, map[string]string{
		"client_id": "",
		"code":      "",
	})
	if w.Code != http.StatusBadRequest {
		t.Errorf("期望 400，实际 %d: %s", w.Code, w.Body.String())
	}
}

func TestMiniappPhoneBind_MissingAppCredentials(t *testing.T) {
	wx := newWxMock(t)
	_, _, handler, oauthService, tokenService, user := setupMiniappTestEnv(t, wx)

	app, _, err := oauthService.CreateApplication("无微信凭据应用", []string{"http://localhost/cb"}, []string{"openid"}, true, "", "", "", false, false, "miniapp", false)
	if err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}

	token, _ := tokenService.GenerateAccessToken(user, "", "")
	w := postJSON(t, handler, "/api/miniapp/phone-bind", token, map[string]string{
		"client_id": app.ClientID,
		"code":      "mock_wx_code_123",
	})
	if w.Code != http.StatusBadRequest {
		t.Errorf("期望 400，实际 %d: %s", w.Code, w.Body.String())
	}
	if !bytes.Contains(w.Body.Bytes(), []byte("微信小程序凭据")) {
		t.Errorf("期望提示未配置小程序凭据，实际: %s", w.Body.String())
	}
}

func TestMiniappPhoneBind_Success(t *testing.T) {
	wx := newWxMock(t)
	db, _, handler, oauthService, tokenService, user := setupMiniappTestEnv(t, wx)

	app, _ := createMiniApp(t, handler, oauthService, "手机号绑定应用", true, false)
	token, _ := tokenService.GenerateAccessToken(user, "", "")

	w := postJSON(t, handler, "/api/miniapp/phone-bind", token, map[string]string{
		"client_id": app.ClientID,
		"code":      "mock_phone_code",
	})
	if w.Code != http.StatusOK {
		t.Fatalf("期望 200，实际 %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Success       bool   `json:"success"`
		Phone         string `json:"phone"`
		PhoneVerified bool   `json:"phone_verified"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if !resp.Success || resp.Phone != wx.phone || !resp.PhoneVerified {
		t.Errorf("响应不符合预期: %+v", resp)
	}

	var reloaded database.User
	if err := db.First(&reloaded, "id = ?", user.ID).Error; err != nil {
		t.Fatalf("回读用户失败: %v", err)
	}
	if reloaded.Phone != wx.phone || !reloaded.PhoneVerified || reloaded.PhoneBoundAt == nil {
		t.Errorf("用户手机号未正确落库: %+v", reloaded)
	}

	// 审计日志必须存在且手机号已脱敏。
	var audit database.AuditLog
	if err := db.Where("user_id = ? AND action = ?", user.ID, "bind_phone_miniapp").First(&audit).Error; err != nil {
		t.Fatalf("未找到绑定审计日志: %v", err)
	}
	if bytes.Contains([]byte(audit.Metadata), []byte(wx.phone)) {
		t.Errorf("审计日志未脱敏手机号: %s", audit.Metadata)
	}
}

func TestMiniappPhoneBind_Conflict(t *testing.T) {
	wx := newWxMock(t)
	db, _, handler, oauthService, tokenService, user := setupMiniappTestEnv(t, wx)

	app, _ := createMiniApp(t, handler, oauthService, "手机号冲突应用", true, false)

	// 另一个账号已占用该手机号。
	other := &database.User{
		ID:            user.ID + "_other",
		Username:      "occupied_user_" + t.Name(),
		Phone:         wx.phone,
		PhoneVerified: true,
		Role:          "user",
		IsActive:      true,
	}
	if err := db.Create(other).Error; err != nil {
		t.Fatalf("创建占用用户失败: %v", err)
	}

	token, _ := tokenService.GenerateAccessToken(user, "", "")
	w := postJSON(t, handler, "/api/miniapp/phone-bind", token, map[string]string{
		"client_id": app.ClientID,
		"code":      "mock_phone_code",
	})
	if w.Code != http.StatusConflict {
		t.Errorf("期望 409，实际 %d: %s", w.Code, w.Body.String())
	}
}

func TestMiniappPhoneBind_InvalidWechatCode(t *testing.T) {
	wx := newWxMock(t)
	wx.phoneErr = 40029
	_, _, handler, oauthService, tokenService, user := setupMiniappTestEnv(t, wx)

	app, _ := createMiniApp(t, handler, oauthService, "无效code应用", true, false)
	token, _ := tokenService.GenerateAccessToken(user, "", "")

	w := postJSON(t, handler, "/api/miniapp/phone-bind", token, map[string]string{
		"client_id": app.ClientID,
		"code":      "expired_code",
	})
	if w.Code != http.StatusBadRequest {
		t.Errorf("期望 400，实际 %d: %s", w.Code, w.Body.String())
	}
	if !bytes.Contains(w.Body.Bytes(), []byte("code 无效或已过期")) {
		t.Errorf("期望返回友好的 code 失效提示，实际: %s", w.Body.String())
	}
}

func TestMiniappLogin_RegisteredAndAuthorized(t *testing.T) {
	wx := newWxMock(t)
	db, _, handler, oauthService, _, _ := setupMiniappTestEnv(t, wx)

	app, _ := createMiniApp(t, handler, oauthService, "小程序登录应用", false, false)

	user := &database.User{ID: "login_user_" + t.Name(), Username: "wx_login_user", DisplayName: "微信用户", Role: "user", IsActive: true}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建用户失败: %v", err)
	}
	// 已存在 wechat_miniapp 身份 + 已授权该应用。
	db.Create(&database.UserIdentity{ID: "ident_" + t.Name(), UserID: user.ID, Provider: "wechat_miniapp", ProviderUserID: wx.unionID})
	if err := oauthService.SaveConsent(user.ID, app.ID, "openid profile email"); err != nil {
		t.Fatalf("保存授权失败: %v", err)
	}

	// 公开客户端无需 client_secret。
	w := postJSON(t, handler, "/api/miniapp/login", "", map[string]string{
		"client_id": app.ClientID,
		"code":      "mock_login_code",
	})
	if w.Code != http.StatusOK {
		t.Fatalf("期望 200，实际 %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Registered   bool                   `json:"registered"`
		Authorized   bool                   `json:"authorized"`
		AccessToken  string                 `json:"access_token"`
		RefreshToken string                 `json:"refresh_token"`
		User         map[string]interface{} `json:"user"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if !resp.Registered || !resp.Authorized {
		t.Errorf("期望已注册且已授权，实际: %+v", resp)
	}
	if resp.AccessToken == "" || resp.RefreshToken == "" {
		t.Errorf("期望签发令牌，实际: %+v", resp)
	}
	if resp.User["id"] != user.ID {
		t.Errorf("期望用户 ID=%s，实际 %v", user.ID, resp.User["id"])
	}
}

func TestMiniappLogin_AutoRegister(t *testing.T) {
	wx := newWxMock(t)
	db, _, handler, oauthService, _, _ := setupMiniappTestEnv(t, wx)

	app, _ := createMiniApp(t, handler, oauthService, "免绑建号应用", false, true)

	w := postJSON(t, handler, "/api/miniapp/login", "", map[string]string{
		"client_id": app.ClientID,
		"code":      "mock_login_code",
		"nickname":  "小程序昵称",
	})
	if w.Code != http.StatusOK {
		t.Fatalf("期望 200，实际 %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Registered  bool                   `json:"registered"`
		Authorized  bool                   `json:"authorized"`
		AccessToken string                 `json:"access_token"`
		User        map[string]interface{} `json:"user"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if !resp.Registered || !resp.Authorized || resp.AccessToken == "" {
		t.Errorf("期望自动建号并直接签发令牌，实际: %+v", resp)
	}
	if resp.User["display_name"] != "小程序昵称" {
		t.Errorf("期望昵称被同步，实际: %v", resp.User["display_name"])
	}

	// 校验账号与身份确实落库。
	var identity database.UserIdentity
	if err := db.Where("provider = ? AND provider_user_id = ?", "wechat_miniapp", wx.unionID).First(&identity).Error; err != nil {
		t.Fatalf("未创建 wechat_miniapp 身份: %v", err)
	}
	var user database.User
	if err := db.First(&user, "id = ?", identity.UserID).Error; err != nil {
		t.Fatalf("未创建用户: %v", err)
	}
	if user.AvatarURL == "" {
		t.Errorf("期望自动生成几何头像")
	}
	// 自动建号应同时授予应用授权。
	var consent database.Consent
	if err := db.Where("user_id = ? AND app_id = ?", user.ID, app.ID).First(&consent).Error; err != nil {
		t.Errorf("期望自动授予 consent: %v", err)
	}
}

func TestMiniappLogin_NotRegisteredWithoutAutoRegister(t *testing.T) {
	wx := newWxMock(t)
	_, _, handler, oauthService, _, _ := setupMiniappTestEnv(t, wx)

	app, _ := createMiniApp(t, handler, oauthService, "需绑定应用", false, false)

	w := postJSON(t, handler, "/api/miniapp/login", "", map[string]string{
		"client_id": app.ClientID,
		"code":      "mock_login_code",
	})
	if w.Code != http.StatusOK {
		t.Fatalf("期望 200，实际 %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Registered bool   `json:"registered"`
		TempToken  string `json:"temp_token"`
		BindURL    string `json:"bind_url"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if resp.Registered || resp.TempToken == "" || resp.BindURL == "" {
		t.Errorf("期望返回未注册 + 绑定引导，实际: %+v", resp)
	}
}

func TestMiniappLogin_ConfidentialRequiresSecret(t *testing.T) {
	wx := newWxMock(t)
	_, _, handler, oauthService, _, _ := setupMiniappTestEnv(t, wx)

	app, secret := createMiniApp(t, handler, oauthService, "机密小程序应用", true, false)

	// 缺少 secret
	w := postJSON(t, handler, "/api/miniapp/login", "", map[string]string{
		"client_id": app.ClientID,
		"code":      "mock_login_code",
	})
	if w.Code != http.StatusUnauthorized {
		t.Errorf("缺少 client_secret 时期望 401，实际 %d: %s", w.Code, w.Body.String())
	}

	// 错误 secret
	w = postJSON(t, handler, "/api/miniapp/login", "", map[string]string{
		"client_id":     app.ClientID,
		"client_secret": "wrong-secret",
		"code":          "mock_login_code",
	})
	if w.Code != http.StatusUnauthorized {
		t.Errorf("错误 client_secret 时期望 401，实际 %d: %s", w.Code, w.Body.String())
	}

	// 正确 secret
	w = postJSON(t, handler, "/api/miniapp/login", "", map[string]string{
		"client_id":     app.ClientID,
		"client_secret": secret,
		"code":          "mock_login_code",
	})
	if w.Code != http.StatusOK {
		t.Errorf("正确 client_secret 时期望 200，实际 %d: %s", w.Code, w.Body.String())
	}
}

func TestMiniappLogin_InvalidWechatCode(t *testing.T) {
	wx := newWxMock(t)
	wx.codeErr = 40029
	_, _, handler, oauthService, _, _ := setupMiniappTestEnv(t, wx)

	app, _ := createMiniApp(t, handler, oauthService, "code失效应用", false, false)

	w := postJSON(t, handler, "/api/miniapp/login", "", map[string]string{
		"client_id": app.ClientID,
		"code":      "expired_code",
	})
	if w.Code != http.StatusBadRequest {
		t.Errorf("期望 400，实际 %d: %s", w.Code, w.Body.String())
	}
}

func TestMiniappLogin_WithPhoneCodeBindsPhone(t *testing.T) {
	wx := newWxMock(t)
	db, _, handler, oauthService, _, _ := setupMiniappTestEnv(t, wx)

	app, _ := createMiniApp(t, handler, oauthService, "登录即绑手机号应用", false, true)

	w := postJSON(t, handler, "/api/miniapp/login", "", map[string]string{
		"client_id":  app.ClientID,
		"code":       "mock_login_code",
		"phone_code": "mock_phone_code",
	})
	if w.Code != http.StatusOK {
		t.Fatalf("期望 200，实际 %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Authorized   bool                   `json:"authorized"`
		PhoneBound   bool                   `json:"phone_bound"`
		Phone        string                 `json:"phone"`
		User         map[string]interface{} `json:"user"`
		PhoneBindErr string                 `json:"phone_bind_error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if resp.PhoneBindErr != "" {
		t.Fatalf("期望手机号绑定成功，实际报错: %s", resp.PhoneBindErr)
	}
	if !resp.Authorized || !resp.PhoneBound || resp.Phone != wx.phone {
		t.Errorf("期望登录并绑定手机号，实际: %+v", resp)
	}
	if resp.User["phone"] != wx.phone {
		t.Errorf("期望响应中的 user.phone 已刷新为 %s，实际 %v", wx.phone, resp.User["phone"])
	}

	var identity database.UserIdentity
	if err := db.Where("provider_user_id = ?", wx.unionID).First(&identity).Error; err != nil {
		t.Fatalf("未创建身份: %v", err)
	}
	var user database.User
	db.First(&user, "id = ?", identity.UserID)
	if user.Phone != wx.phone || !user.PhoneVerified {
		t.Errorf("期望手机号已落库并验证，实际: %+v", user)
	}
}
