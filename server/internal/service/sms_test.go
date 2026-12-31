package service

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/crypto"
	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupSMSTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	dbFile := filepath.Join(t.TempDir(), "sms_test.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("打开测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	if err := db.AutoMigrate(&database.SystemSetting{}, &database.VerificationCode{}, &database.User{}); err != nil {
		t.Fatalf("迁移测试表失败: %v", err)
	}
	return db
}

func TestAliyunPercentEncodeAndRPCSignature(t *testing.T) {
	// 验证 RFC 3986 特殊字符编码：空格为 %20、* 为 %2A、+ 为 %2B、~ 原样保留
	raw := "a b+c*d~e-f_g.h/中文"
	got := aliyunPercentEncode(raw)
	want := "a%20b%2Bc%2Ad~e-f_g.h%2F%E4%B8%AD%E6%96%87"
	if got != want {
		t.Fatalf("RFC 3986 编码不符: got=%q want=%q", got, want)
	}

	params := map[string]string{
		"AccessKeyId":      "testid",
		"Action":           "SendSms",
		"Format":           "JSON",
		"PhoneNumbers":     "18179870149",
		"SignName":         "蒜香飞行矮堇瓜",
		"SignatureMethod":  "HMAC-SHA1",
		"SignatureNonce":   "nonce-1",
		"SignatureVersion": "1.0",
		"TemplateCode":     "SMS_474205243",
		"TemplateParam":    `{"code":"123456"}`,
		"Timestamp":        "2026-12-28T00:00:00Z",
		"Version":          "2017-05-25",
	}
	formBody, sig := SignAliyunRPC(http.MethodPost, params, "testsecret")

	// 手工重建 canonicalized string 复算 HMAC-SHA1 校验
	canonical := strings.TrimPrefix(formBody, "Signature="+aliyunPercentEncode(sig)+"&")
	sts := "POST&%2F&" + aliyunPercentEncode(canonical)
	mac := hmac.New(sha1.New, []byte("testsecret&"))
	mac.Write([]byte(sts))
	expectedSig := base64.StdEncoding.EncodeToString(mac.Sum(nil))
	if sig != expectedSig {
		t.Fatalf("签名校验不一致: got=%q want=%q", sig, expectedSig)
	}
}

func TestNormalizeCNPhone(t *testing.T) {
	cases := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{"18179870149", "18179870149", false},
		{"+86 181-7987-0149", "18179870149", false},
		{"008618179870149", "18179870149", false},
		{"8618179870149", "18179870149", false},
		{"12345", "", true},
		{"28179870149", "", true},
		{"+14155552671", "", true},
	}
	for _, tc := range cases {
		got, err := NormalizeCNPhone(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Errorf("输入 %q 期望报错，实际返回 %q", tc.in, got)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Errorf("输入 %q 期望 %q，实际 got=%q err=%v", tc.in, tc.want, got, err)
		}
	}
}

func TestRenderSMSTemplateParam(t *testing.T) {
	// 1. SMS 默认单参数
	smsDefault, err := RenderSMSTemplateParam(SMSProviderAliyunSMS, "", "654321", 5)
	if err != nil || smsDefault != `{"code":"654321"}` {
		t.Fatalf("SMS 默认参数不符: got=%q err=%v", smsDefault, err)
	}

	// 2. PNVS 默认双参数
	pnvsDefault, err := RenderSMSTemplateParam(SMSProviderAliyunPNVS, "", "654321", 8)
	if err != nil || pnvsDefault != `{"code":"654321","min":"8"}` {
		t.Fatalf("PNVS 默认参数不符: got=%q err=%v", pnvsDefault, err)
	}

	// 3. 自定义双参数（验证码 + 固定值）
	custom, err := RenderSMSTemplateParam(SMSProviderAliyunSMS, `{"verify_code":"${code}","product":"统一认证中心"}`, "112233", 5)
	if err != nil {
		t.Fatalf("自定义双参数渲染失败: %v", err)
	}
	var m map[string]string
	if err := json.Unmarshal([]byte(custom), &m); err != nil {
		t.Fatalf("渲染结果非 JSON: %v", err)
	}
	if m["verify_code"] != "112233" || m["product"] != "统一认证中心" {
		t.Fatalf("自定义双参数键值不符: %+v", m)
	}

	// 4. 缺失验证码占位符应拒绝
	if err := ValidateSMSTemplateParamSetting(`{"min":"{{min}}"}`); err == nil {
		t.Fatal("缺少验证码占位符应校验失败")
	}

	// 5. 非法 JSON 应拒绝
	if err := ValidateSMSTemplateParamSetting(`not-json`); err == nil {
		t.Fatal("非法 JSON 应校验失败")
	}

	// 6. 参数名非法应拒绝
	if err := ValidateSMSTemplateParamSetting(`{"1code":"{{code}}"}`); err == nil {
		t.Fatal("数字开头的变量名应校验失败")
	}
}

func TestAliyunSMSSendSingleAndDualParams(t *testing.T) {
	var lastForm url.Values
	var lastMethod string
	var lastContentType string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastMethod = r.Method
		lastContentType = r.Header.Get("Content-Type")
		if err := r.ParseForm(); err != nil {
			t.Errorf("解析表单失败: %v", err)
		}
		lastForm = r.PostForm
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"Code":"OK","Message":"OK","RequestId":"req-sms-1"}`))
	}))
	defer srv.Close()

	db := setupSMSTestDB(t)
	encKey := crypto.DeriveKey("sms-test-encryption-key-2026")
	svc := NewSMSService(db, config.SMSConfig{})
	svc.SetEncryptionKey(encKey)
	svc.smsEndpoint = srv.URL
	svc.nowFunc = func() time.Time { return time.Date(2026, 12, 28, 1, 0, 0, 0, time.UTC) }

	// 写入加密 secret 与用户专属签名/单参数模板
	db.Create(&database.SystemSetting{Key: SettingSMSProvider, Value: SMSProviderAliyunSMS})
	db.Create(&database.SystemSetting{Key: SettingSMSAccessKey, Value: "ak-sms-demo"})
	db.Create(&database.SystemSetting{Key: SettingSMSAccessSecret, Value: EncryptSecretWithKey(encKey, "sk-sms-secret")})
	db.Create(&database.SystemSetting{Key: SettingSMSSignName, Value: "蒜香飞行矮堇瓜"})
	db.Create(&database.SystemSetting{Key: SettingSMSTemplateCode, Value: "SMS_474205243"})
	db.Create(&database.SystemSetting{Key: SettingSMSExpireMinutes, Value: "5"})

	if err := svc.SendVerificationCode("+86 181-7987-0149", "sms_login"); err != nil {
		t.Fatalf("发送标准 SMS 失败: %v", err)
	}

	if lastMethod != http.MethodPost || !strings.Contains(lastContentType, "application/x-www-form-urlencoded") {
		t.Fatalf("请求方法或 Content-Type 异常: %s / %s", lastMethod, lastContentType)
	}
	if lastForm.Get("Action") != "SendSms" ||
		lastForm.Get("PhoneNumbers") != "18179870149" ||
		lastForm.Get("SignName") != "蒜香飞行矮堇瓜" ||
		lastForm.Get("TemplateCode") != "SMS_474205243" ||
		lastForm.Get("AccessKeyId") != "ak-sms-demo" {
		t.Fatalf("标准 SMS 请求参数不符: %+v", lastForm)
	}
	var paramMap map[string]string
	if err := json.Unmarshal([]byte(lastForm.Get("TemplateParam")), &paramMap); err != nil {
		t.Fatalf("TemplateParam 非合法 JSON: %v", err)
	}
	if len(paramMap) != 1 || len(paramMap["code"]) != 6 {
		t.Fatalf("默认 SMS 应为 1 个 6 位 code 参数: %+v", paramMap)
	}

	// 验证自定义双参数模板 + 在线测试发送
	dualTpl := `{"code":"{{code}}","min":"{{min}}"}`
	preview, err := svc.SendTestSMS(TestSMSParams{
		Phone:         "18179870149",
		Provider:      SMSProviderAliyunSMS,
		TemplateParam: &dualTpl,
		ExpireMinutes: 10,
	})
	if err != nil {
		t.Fatalf("双参数测试短信发送失败: %v", err)
	}
	if preview != `{"code":"******","min":"10"}` {
		t.Fatalf("脱敏预览不符: %q", preview)
	}
	if lastForm.Get("TemplateParam") == "" {
		t.Fatal("未提交 TemplateParam")
	}
	if err := json.Unmarshal([]byte(lastForm.Get("TemplateParam")), &paramMap); err != nil {
		t.Fatalf("双参数 TemplateParam 非合法 JSON: %v", err)
	}
	if len(paramMap["code"]) != 6 || paramMap["min"] != "10" {
		t.Fatalf("双参数值不符: %+v", paramMap)
	}
}

func TestAliyunPNVSSendAndSchemeName(t *testing.T) {
	var lastForm url.Values
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			t.Errorf("解析表单失败: %v", err)
		}
		lastForm = r.PostForm
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"Code":"OK","Message":"Success","RequestId":"req-pnvs-1","Success":true}`))
	}))
	defer srv.Close()

	db := setupSMSTestDB(t)
	svc := NewSMSService(db, config.SMSConfig{})
	svc.pnvsEndpoint = srv.URL

	scheme := "SSO默认方案"
	preview, err := svc.SendTestSMS(TestSMSParams{
		Phone:          "18179870149",
		Provider:       SMSProviderAliyunPNVS,
		AccessKey:      "ak-pnvs-demo",
		AccessSecret:   "sk-pnvs-secret",
		SignName:       "恒创联众",
		TemplateCode:   "100001",
		ExpireMinutes:  5,
		PNVSSchemeName: &scheme,
	})
	if err != nil {
		t.Fatalf("PNVS 发送失败: %v", err)
	}
	if preview != `{"code":"******","min":"5"}` {
		t.Fatalf("PNVS 默认脱敏预览不符: %q", preview)
	}
	if lastForm.Get("Action") != "SendSmsVerifyCode" ||
		lastForm.Get("CountryCode") != "86" ||
		lastForm.Get("PhoneNumber") != "18179870149" ||
		lastForm.Get("SignName") != "恒创联众" ||
		lastForm.Get("TemplateCode") != "100001" ||
		lastForm.Get("ValidTime") != "300" ||
		lastForm.Get("SchemeName") != "SSO默认方案" {
		t.Fatalf("PNVS 请求参数不符: %+v", lastForm)
	}

	// 单参数自定义 PNVS 模板
	singleTpl := `{"code":"{{code}}"}`
	previewSingle, err := svc.SendTestSMS(TestSMSParams{
		Phone:         "18179870149",
		Provider:      SMSProviderAliyunPNVS,
		AccessKey:     "ak-pnvs-demo",
		AccessSecret:  "sk-pnvs-secret",
		SignName:      "恒创联众",
		TemplateCode:  "100002",
		TemplateParam: &singleTpl,
	})
	if err != nil || previewSingle != `{"code":"******"}` {
		t.Fatalf("PNVS 单参数测试失败: preview=%q err=%v", previewSingle, err)
	}
}

func TestSendVerificationCodeRollbackOnGatewayError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"Code":"isv.SMS_TEMPLATE_ILLEGAL","Message":"template invalid","RequestId":"req-err-1"}`))
	}))
	defer srv.Close()

	db := setupSMSTestDB(t)
	svc := NewSMSService(db, config.SMSConfig{})
	svc.smsEndpoint = srv.URL

	db.Create(&database.SystemSetting{Key: SettingSMSProvider, Value: SMSProviderAliyunSMS})
	db.Create(&database.SystemSetting{Key: SettingSMSAccessKey, Value: "ak-demo"})
	db.Create(&database.SystemSetting{Key: SettingSMSAccessSecret, Value: "sk-demo"})
	db.Create(&database.SystemSetting{Key: SettingSMSSignName, Value: "蒜香飞行矮堇瓜"})
	db.Create(&database.SystemSetting{Key: SettingSMSTemplateCode, Value: "SMS_BAD"})

	err := svc.SendVerificationCode("18179870149", "sms_login")
	if err == nil {
		t.Fatal("网关报错时期望返回错误")
	}
	// 终端用户错误提示不得泄露网关原始模板报错
	if strings.Contains(err.Error(), "SMS_TEMPLATE_ILLEGAL") {
		t.Fatalf("普通用户错误信息不应泄露阿里云内部错误码: %s", err.Error())
	}

	// 验证失败后未残留 verification_codes 记录（避免误锁 60 秒频控）
	var count int64
	db.Model(&database.VerificationCode{}).Where("target = ?", "18179870149").Count(&count)
	if count != 0 {
		t.Fatalf("网关发送失败后应回滚验证码记录，实际残留 %d 条", count)
	}
}

func TestSendVerificationCodeRejectsUnconfiguredProvider(t *testing.T) {
	db := setupSMSTestDB(t)
	svc := NewSMSService(db, config.SMSConfig{})

	// 未配置短信服务商时不得回落到 LogSMSProvider 假报成功
	if svc.IsConfigured() {
		t.Fatal("未配置短信通道时期望 IsConfigured() 为 false")
	}
	err := svc.SendVerificationCode("18757597226", "sms_bind")
	if err != ErrSMSNotConfigured {
		t.Fatalf("期望返回 ErrSMSNotConfigured，实际: %v", err)
	}

	// 即使设为 aliyun_sms 但缺少签名/模板/密钥仍应拦截
	db.Create(&database.SystemSetting{Key: SettingSMSProvider, Value: SMSProviderAliyunSMS})
	db.Create(&database.SystemSetting{Key: SettingSMSAccessKey, Value: "ak-only"})
	if err := svc.SendVerificationCode("18757597226", "sms_bind"); err != ErrSMSNotConfigured {
		t.Fatalf("配置不完整时期望返回 ErrSMSNotConfigured，实际: %v", err)
	}

	var count int64
	db.Model(&database.VerificationCode{}).Count(&count)
	if count != 0 {
		t.Fatalf("未配置通道时期望不写入验证码记录，实际写入 %d 条", count)
	}
}

func TestSendVerificationCodeRejectsInvalidPhone(t *testing.T) {
	db := setupSMSTestDB(t)
	svc := NewSMSService(db, config.SMSConfig{})

	if err := svc.SendVerificationCode("12345", "sms_bind"); err == nil {
		t.Fatal("非法手机号应返回错误")
	}
	var count int64
	db.Model(&database.VerificationCode{}).Count(&count)
	if count != 0 {
		t.Fatalf("非法手机号不应写入验证码记录，实际写入 %d 条", count)
	}
}
