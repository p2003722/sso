package service

import (
	"errors"
	"fmt"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// SMSProvider defines the interface for sending SMS messages.
type SMSProvider interface {
	Send(phone, code string) error
}

// SMSService handles SMS verification code generation and sending.
type SMSService struct {
	db         *gorm.DB
	defaultCfg config.SMSConfig
}

// NewSMSService creates a new SMSService with the default config.
func NewSMSService(db *gorm.DB, defaultCfg config.SMSConfig) *SMSService {
	return &SMSService{
		db:         db,
		defaultCfg: defaultCfg,
	}
}

// getProvider dynamically resolves the SMSProvider to use based on database settings,
// falling back to the values loaded from environment config.
func (s *SMSService) getProvider() SMSProvider {
	var providerSetting, keySetting, secretSetting, signSetting, templateSetting database.SystemSetting
	
	prov := s.defaultCfg.Provider
	key := s.defaultCfg.AccessKey
	secret := s.defaultCfg.AccessSecret
	sign := s.defaultCfg.SignName
	template := s.defaultCfg.TemplateCode

	if err := s.db.First(&providerSetting, "key = ?", "sms_provider").Error; err == nil && providerSetting.Value != "" {
		prov = providerSetting.Value
	}
	if err := s.db.First(&keySetting, "key = ?", "sms_access_key").Error; err == nil && keySetting.Value != "" {
		key = keySetting.Value
	}
	if err := s.db.First(&secretSetting, "key = ?", "sms_access_secret").Error; err == nil && secretSetting.Value != "" {
		secret = secretSetting.Value
	}
	if err := s.db.First(&signSetting, "key = ?", "sms_sign_name").Error; err == nil && signSetting.Value != "" {
		sign = signSetting.Value
	}
	if err := s.db.First(&templateSetting, "key = ?", "sms_template_code").Error; err == nil && templateSetting.Value != "" {
		template = templateSetting.Value
	}

	if prov == "aliyun" && key != "" {
		return &AliyunSMSProvider{
			accessKey:    key,
			accessSecret: secret,
			signName:     sign,
			templateCode: template,
		}
	}
	return &LogSMSProvider{}
}

// SendVerificationCode generates a 6-digit code, stores it, and sends it via SMS.
func (s *SMSService) SendVerificationCode(phone, codeType string) error {
	if codeType == "sms_cancel" {
		var user database.User
		err := s.db.Where("phone = ? AND phone_verified = ?", phone, true).First(&user).Error
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errors.New("该手机号未绑定或未验证")
			}
			return err
		}

		checkTime := user.CreatedAt
		if user.PhoneBoundAt != nil {
			checkTime = *user.PhoneBoundAt
		}
		if time.Since(checkTime) < 3*24*time.Hour {
			return errors.New("安全校验失败：该手机号绑定时间未满 3 天")
		}
	}

	// Rate limit: 1 code per minute
	var recentCount int64
	s.db.Model(&database.VerificationCode{}).
		Where("target = ? AND type = ? AND created_at > ?", phone, codeType, time.Now().Add(-1*time.Minute)).
		Count(&recentCount)
	if recentCount > 0 {
		return errors.New("验证码发送过于频繁，请稍后再试")
	}

	code := generateNumericCode(6)

	vc := &database.VerificationCode{
		ID:        uuid.New().String(),
		Target:    phone,
		Code:      code,
		Type:      codeType,
		Used:      false,
		ExpiresAt: time.Now().Add(10 * time.Minute),
	}
	if err := s.db.Create(vc).Error; err != nil {
		return fmt.Errorf("store verification code: %w", err)
	}

	if err := s.getProvider().Send(phone, code); err != nil {
		return fmt.Errorf("send sms: %w", err)
	}

	return nil
}

// VerifyCode checks if a verification code is valid and marks it as used.
func (s *SMSService) VerifyCode(target, code, codeType string) error {
	var vc database.VerificationCode
	err := s.db.Where("target = ? AND code = ? AND type = ? AND used = ? AND expires_at > ?",
		target, code, codeType, false, time.Now()).
		Order("created_at DESC").
		First(&vc).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return ErrInvalidCode
	}
	if err != nil {
		return fmt.Errorf("verify code: %w", err)
	}

	s.db.Model(&vc).Update("used", true)
	return nil
}

// AliyunSMSProvider is a pluggable SMS provider for Alibaba Cloud SMS.
type AliyunSMSProvider struct {
	accessKey    string
	accessSecret string
	signName     string
	templateCode string
}

// NewAliyunSMSProvider creates a new Aliyun SMS provider.
func NewAliyunSMSProvider(cfg config.SMSConfig) *AliyunSMSProvider {
	return &AliyunSMSProvider{
		accessKey:    cfg.AccessKey,
		accessSecret: cfg.AccessSecret,
		signName:     cfg.SignName,
		templateCode: cfg.TemplateCode,
	}
}

// Send sends an SMS with the verification code. Currently a placeholder that logs the code.
func (p *AliyunSMSProvider) Send(phone, code string) error {
	if p.accessKey == "" {
		// Not configured; log the code for development
		fmt.Printf("[SMS] Verification code for %s: %s\n", phone, code)
		return nil
	}

	// In production, this would call Alibaba Cloud SMS API:
	// https://api.aliyuncs.com/?Action=SendSms
	// with the configured accessKey, accessSecret, signName, templateCode
	// For now, we log the code and return success.
	fmt.Printf("[SMS] Sending code %s to %s via Aliyun SMS (sign=%s, template=%s)\n",
		code, phone, p.signName, p.templateCode)
	return nil
}

// LogSMSProvider is a development-only SMS provider that logs codes to stdout.
type LogSMSProvider struct{}

// Send logs the SMS code instead of sending it.
func (p *LogSMSProvider) Send(phone, code string) error {
	fmt.Printf("[SMS-DEV] Verification code for %s: %s\n", phone, code)
	return nil
}
