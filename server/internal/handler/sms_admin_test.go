package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/crypto"
	"sso-server/internal/database"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupSMSAdminTestEnv(t *testing.T) (*AdminHandler, *gorm.DB, *config.Config) {
	t.Helper()
	dbFile := filepath.Join(t.TempDir(), "sms_admin_test.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("打开测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	if err := db.AutoMigrate(
		&database.SystemSetting{},
		&database.VerificationCode{},
		&database.User{},
		&database.AuditLog{},
	); err != nil {
		t.Fatalf("迁移测试表失败: %v", err)
	}

	cfg := &config.Config{
		EncryptionKey: crypto.DeriveKey("sms-admin-test-key-2026"),
		SessionExpiry: 24 * time.Hour,
		JWTExpiry:     15 * time.Minute,
		SMS: config.SMSConfig{
			Provider:      service.SMSProviderAliyunSMS,
			ExpireMinutes: 5,
		},
	}
	smsSvc := service.NewSMSService(db, cfg.SMS)
	smsSvc.SetEncryptionKey(cfg.EncryptionKey)
	adminHandler := NewAdminHandler(nil, nil, nil, db, cfg, nil, nil, nil)
	adminHandler.SetSMSService(smsSvc)
	return adminHandler, db, cfg
}

func TestUpdateSystemSettings_SMSValidationAndSecretEncryption(t *testing.T) {
	ah, db, cfg := setupSMSAdminTestEnv(t)

	putJSON := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPut, "/api/admin/system-settings", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		ah.UpdateSystemSettings(w, req)
		return w
	}

	// 1. 非法 sms_provider 拒绝
	if w := putJSON(`{"sms_provider":"unknown_vendor"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("非法 sms_provider 期望 400，实际 %d: %s", w.Code, w.Body.String())
	}

	// 2. 非法 sms_code_expire_minutes 拒绝
	if w := putJSON(`{"sms_code_expire_minutes":"99"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("越界有效期期望 400，实际 %d: %s", w.Code, w.Body.String())
	}

	// 3. 非法 sms_template_param 拒绝
	if w := putJSON(`{"sms_template_param":"{\"min\":\"{{min}}\"}"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("缺失验证码占位符的模板参数期望 400，实际 %d: %s", w.Code, w.Body.String())
	}

	// 4. 正常保存：历史值 aliyun 自动归一化为 aliyun_sms，secret 加密落库且仅回传掩码
	wOK := putJSON(`{
		"sms_provider": "aliyun",
		"sms_access_key": "LTAI_DEMO_KEY",
		"sms_access_secret": "MY_SUPER_SECRET_12345",
		"sms_sign_name": "蒜香飞行矮堇瓜",
		"sms_template_code": "SMS_474205243",
		"sms_template_param": "{\"code\":\"{{code}}\"}",
		"sms_code_expire_minutes": "5"
	}`)
	if wOK.Code != http.StatusOK {
		t.Fatalf("保存短信设置期望 200，实际 %d: %s", wOK.Code, wOK.Body.String())
	}

	var resp map[string]string
	if err := json.Unmarshal(wOK.Body.Bytes(), &resp); err != nil {
		t.Fatalf("响应非 JSON: %v", err)
	}
	if resp[service.SettingSMSProvider] != service.SMSProviderAliyunSMS {
		t.Fatalf("历史值 aliyun 应归一化为 aliyun_sms，实际 %q", resp[service.SettingSMSProvider])
	}
	if strings.Contains(resp[service.SettingSMSAccessSecret], "MY_SUPER_SECRET") || !strings.Contains(resp[service.SettingSMSAccessSecret], "*") {
		t.Fatalf("返回结果应为掩码，实际 %q", resp[service.SettingSMSAccessSecret])
	}

	var row database.SystemSetting
	if err := db.First(&row, "key = ?", service.SettingSMSAccessSecret).Error; err != nil {
		t.Fatalf("未持久化 sms_access_secret: %v", err)
	}
	if !service.IsEncryptedSecret(row.Value) {
		t.Fatalf("sms_access_secret 应加密落库（ENC: 前缀），实际 %q", row.Value)
	}
	if got := service.DecryptSecretWithKey(cfg.EncryptionKey, row.Value); got != "MY_SUPER_SECRET_12345" {
		t.Fatalf("解密后的 secret 不符: %q", got)
	}

	// 5. 空字符串或掩码值不得覆盖已保存的密钥
	if w := putJSON(`{"sms_access_secret":""}`); w.Code != http.StatusOK {
		t.Fatalf("空 secret 更新失败: %d %s", w.Code, w.Body.String())
	}
	if w := putJSON(`{"sms_access_secret":"MY_S****2345"}`); w.Code != http.StatusOK {
		t.Fatalf("掩码 secret 更新失败: %d %s", w.Code, w.Body.String())
	}
	db.First(&row, "key = ?", service.SettingSMSAccessSecret)
	if got := service.DecryptSecretWithKey(cfg.EncryptionKey, row.Value); got != "MY_SUPER_SECRET_12345" {
		t.Fatalf("空值/掩码误覆盖了已保存密钥: %q", got)
	}

	// 6. 输入 clear 可明确清空
	if w := putJSON(`{"sms_access_secret":"clear"}`); w.Code != http.StatusOK {
		t.Fatalf("clear 清空失败: %d %s", w.Code, w.Body.String())
	}
	db.First(&row, "key = ?", service.SettingSMSAccessSecret)
	if row.Value != "" {
		t.Fatalf("clear 后期望为空，实际 %q", row.Value)
	}
}

func TestAdminTestSMS_Validation(t *testing.T) {
	ah, _, _ := setupSMSAdminTestEnv(t)

	// 缺少密钥与必填项应返回明确 400
	body, _ := json.Marshal(map[string]interface{}{
		"phone":         "18179870149",
		"provider":      service.SMSProviderAliyunPNVS,
		"access_key":    "ak-only",
		"sign_name":     "恒创联众",
		"template_code": "100001",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/admin/sms/test", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	ah.TestSMS(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("缺少 secret 时 TestSMS 期望 400，实际 %d: %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "AccessKey Secret") {
		t.Fatalf("错误信息应提示填写 AccessKey Secret，实际: %s", w.Body.String())
	}
}
