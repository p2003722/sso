package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"sso-server/internal/config"
	"sso-server/internal/crypto"
	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestRedactSecrets(t *testing.T) {
	cases := map[string]string{
		`Get "https://api.weixin.qq.com/sns/jscode2session?appid=wx1&secret=TOPSECRET&grant_type=authorization_code"`: `Get "https://api.weixin.qq.com/sns/jscode2session?appid=wx1&secret=***&grant_type=authorization_code"`,
		`post https://api.weixin.qq.com/cgi-bin/token?access_token=abc123&x=1`:                                        `post https://api.weixin.qq.com/cgi-bin/token?access_token=***&x=1`,
		`plain error without secrets`: `plain error without secrets`,
	}
	for in, want := range cases {
		if got := redactSecrets(in); got != want {
			t.Errorf("redactSecrets(%q)\n got: %q\nwant: %q", in, got, want)
		}
	}
	if strings.Contains(redactSecrets("secret=abc"), "abc") {
		t.Errorf("敏感值未被脱敏")
	}
}

func TestEncryptDecryptSecretWithKey(t *testing.T) {
	key := crypto.DeriveKey("unit-test-encryption-key")

	enc := EncryptSecretWithKey(key, "wx_app_secret_value")
	if !strings.HasPrefix(enc, encryptedPrefix) {
		t.Fatalf("期望 ENC: 前缀密文，实际 %q", enc)
	}
	if strings.Contains(enc, "wx_app_secret_value") {
		t.Fatalf("密文中不应包含明文: %q", enc)
	}
	if got := DecryptSecretWithKey(key, enc); got != "wx_app_secret_value" {
		t.Errorf("解密结果不符: %q", got)
	}
	if !IsEncryptedSecret(enc) {
		t.Errorf("IsEncryptedSecret 应返回 true")
	}

	// 未配置密钥时明文直通，保证向后兼容。
	if got := EncryptSecretWithKey(nil, "plain"); got != "plain" {
		t.Errorf("无密钥时期望明文存储，实际 %q", got)
	}
	if got := DecryptSecretWithKey(nil, "plain"); got != "plain" {
		t.Errorf("无密钥时期望原样返回，实际 %q", got)
	}
	// 有密文但无密钥时不得 panic，且返回空串（拒绝使用）。
	if got := DecryptSecretWithKey(nil, enc); got != "" {
		t.Errorf("无密钥解密应返回空串，实际 %q", got)
	}
}

func newMiniAppTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:miniapp_%s?mode=memory&cache=shared", strings.ReplaceAll(t.Name(), "/", "_"))), &gorm.Config{})
	if err != nil {
		t.Fatalf("打开测试数据库失败: %v", err)
	}
	if err := db.AutoMigrate(&database.Application{}, &database.ApplicationMiniapp{}, &database.SystemSetting{}); err != nil {
		t.Fatalf("迁移失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	return db
}

func TestMiniAppService_ResolveCredentials(t *testing.T) {
	db := newMiniAppTestDB(t)
	cfg := &config.Config{EncryptionKey: crypto.DeriveKey("test-key")}
	svc := NewMiniAppService(db, cfg)

	app := &database.Application{ID: "app_1", ClientID: "client_1", Name: "测试应用"}
	if err := db.Create(app).Error; err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}

	// 1. 未配置任何凭据
	if _, _, err := svc.ResolveCredentials("client_1", ""); err != ErrMiniAppNotConfigured {
		t.Errorf("期望 ErrMiniAppNotConfigured，实际 %v", err)
	}

	// 2. 全局兜底凭据
	db.Save(&database.SystemSetting{Key: SettingMiniAppID, Value: "wx_global"})
	db.Save(&database.SystemSetting{Key: SettingMiniAppSecret, Value: svc.EncryptSecret("global_secret")})
	_, creds, err := svc.ResolveCredentials("client_1", "")
	if err != nil {
		t.Fatalf("解析全局凭据失败: %v", err)
	}
	if creds.AppID != "wx_global" || creds.AppSecret != "global_secret" || creds.Source != "global" {
		t.Errorf("全局兜底凭据解析错误: %+v", creds)
	}

	// 3. 应用多小程序列表优先于全局；无 referer 取默认（最早创建）条目
	if _, err := svc.ReplaceMiniApps("app_1", []MiniAppInput{
		{WxAppID: "wxaaaaaaaaaaaaaaaa", WxSecret: "secret_a", Remark: "默认"},
		{WxAppID: "wxbbbbbbbbbbbbbbbb", WxSecret: "secret_b", Remark: "二号"},
	}); err != nil {
		t.Fatalf("写入应用级凭据失败: %v", err)
	}
	_, creds, err = svc.ResolveCredentials("client_1", "")
	if err != nil {
		t.Fatalf("解析应用级凭据失败: %v", err)
	}
	if creds.AppID != "wxaaaaaaaaaaaaaaaa" || creds.AppSecret != "secret_a" || creds.Source != "app" {
		t.Errorf("应用级默认条目应优先，实际: %+v", creds)
	}

	// 4. Referer 命中第二条
	ref := "https://servicewechat.com/wxbbbbbbbbbbbbbbbb/devtools/page-frame.html"
	_, creds, err = svc.ResolveCredentials("client_1", ref)
	if err != nil {
		t.Fatalf("Referer 匹配失败: %v", err)
	}
	if creds.AppID != "wxbbbbbbbbbbbbbbbb" || creds.AppSecret != "secret_b" || creds.Source != "app:wxbbbbbbbbbbbbbbbb" {
		t.Errorf("Referer 应命中二号小程序，实际: %+v", creds)
	}

	// 5. Referer 小程序未登记 → 立即报错，不逐条试
	refUnknown := "https://servicewechat.com/wxcccccccccccccccc/12/page-frame.html"
	if _, _, err := svc.ResolveCredentials("client_1", refUnknown); !errors.Is(err, ErrMiniAppRefererUnknown) {
		t.Errorf("期望 ErrMiniAppRefererUnknown，实际 %v", err)
	}

	// 6. 落库的 secret 必须是密文
	var rows []database.ApplicationMiniapp
	db.Where("app_id = ?", "app_1").Find(&rows)
	if len(rows) != 2 {
		t.Fatalf("期望 2 条小程序条目，实际 %d", len(rows))
	}
	for _, row := range rows {
		if !IsEncryptedSecret(row.WxSecret) {
			t.Errorf("AppSecret 应以 ENC: 密文存储，实际 %q", row.WxSecret)
		}
		if strings.Contains(row.WxSecret, "secret_") {
			t.Errorf("数据库中不应出现明文 secret")
		}
	}
}

func TestMiniAppService_ParseReferer(t *testing.T) {
	cases := map[string]string{
		"https://servicewechat.com/wxe16f86294b72bda7/devtools/page-frame.html": "wxe16f86294b72bda7",
		"https://servicewechat.com/wxe16f86294b72bda7/35/page-frame.html":      "wxe16f86294b72bda7",
		"https://servicewechat.com/wxe16f86294b72bda7/":                        "wxe16f86294b72bda7",
		"https://example.com/wxe16f86294b72bda7/devtools/page-frame.html":      "",
		"https://servicewechat.com/notanappid/devtools/page-frame.html":        "",
		"https://servicewechat.com/WXE16F86294B72BDA7/devtools/page-frame.html": "",
		"": "",
	}
	for referer, want := range cases {
		if got := ParseMiniAppRefererAppID(referer); got != want {
			t.Errorf("ParseMiniAppRefererAppID(%q) = %q，期望 %q", referer, got, want)
		}
	}
}

func TestMiniAppService_Code2SessionAndPhone(t *testing.T) {
	db := newMiniAppTestDB(t)
	svc := NewMiniAppService(db, &config.Config{})

	mux := http.NewServeMux()
	mux.HandleFunc("/sns/jscode2session", func(w http.ResponseWriter, r *http.Request) {
		code := r.URL.Query().Get("js_code")
		if code == "no_union_code" {
			// 模拟小程序未绑定开放平台：微信只下发 openid、没有 unionid
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"openid": "openid_y", "session_key": "sk"})
			return
		}
		if code != "good_code" {
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"errcode": 40029, "errmsg": "invalid code"})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"openid": "openid_x", "unionid": "unionid_x", "session_key": "sk"})
	})
	mux.HandleFunc("/cgi-bin/stable_token", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"access_token": "tok", "expires_in": 7200})
	})
	mux.HandleFunc("/wxa/business/getuserphonenumber", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"errcode":    0,
			"phone_info": map[string]interface{}{"purePhoneNumber": "13712345678", "countryCode": "86"},
		})
	})
	mock := httptest.NewServer(mux)
	defer mock.Close()

	db.Save(&database.SystemSetting{Key: SettingMiniAppAPIBase, Value: mock.URL})
	creds := WxCredentials{AppID: "wx_test", AppSecret: "secret_test"}

	sess, err := svc.Code2Session(context.Background(), creds, "good_code")
	if err != nil {
		t.Fatalf("Code2Session 失败: %v", err)
	}
	if sess.UnionID != "unionid_x" {
		t.Errorf("解析结果不符: %+v", sess)
	}

	// unionid 缺失（未绑开放平台）必须报错，且提示指向开放平台绑定
	if _, err := svc.Code2Session(context.Background(), creds, "no_union_code"); err == nil {
		t.Errorf("缺少 unionid 时应返回错误")
	} else if !strings.Contains(err.Error(), "开放平台") {
		t.Errorf("缺少 unionid 的错误应指向开放平台绑定，实际: %v", err)
	}

	if _, err := svc.Code2Session(context.Background(), creds, "bad_code"); err == nil {
		t.Errorf("期望无效 code 返回错误")
	} else if !strings.Contains(err.Error(), "code 无效或已过期") {
		t.Errorf("期望友好的 code 失效提示，实际: %v", err)
	}

	phone, err := svc.GetPhoneNumber(context.Background(), creds, "phone_code")
	if err != nil {
		t.Fatalf("GetPhoneNumber 失败: %v", err)
	}
	if phone != "13712345678" {
		t.Errorf("期望手机号 13712345678，实际 %s", phone)
	}

	// access_token 应命中缓存（再次调用不应报错）
	if _, err := svc.GetAccessToken(context.Background(), creds); err != nil {
		t.Errorf("缓存命中时不应失败: %v", err)
	}
}
