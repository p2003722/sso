package service

import (
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"math/big"
	"net/smtp"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// EmailService handles email verification code generation and sending.
type EmailService struct {
	db   *gorm.DB
	smtp config.SMTPConfig
}

// NewEmailService creates a new EmailService.
func NewEmailService(db *gorm.DB, smtpCfg config.SMTPConfig) *EmailService {
	return &EmailService{
		db:   db,
		smtp: smtpCfg,
	}
}

// SendVerificationCode generates a 6-digit code, stores it, and sends it via email.
func (s *EmailService) SendVerificationCode(email, codeType string) error {
	if codeType == "email_cancel" {
		var user database.User
		err := s.db.Where("email = ? AND email_verified = ?", email, true).First(&user).Error
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errors.New("该邮箱未绑定或未验证")
			}
			return err
		}

		checkTime := user.CreatedAt
		if user.EmailBoundAt != nil {
			checkTime = *user.EmailBoundAt
		}
		if time.Since(checkTime) < 3*24*time.Hour {
			return errors.New("安全校验失败：该邮箱绑定时间未满 3 天")
		}
	}

	// Rate limit: don't allow more than 1 code per minute to the same target
	var recentCount int64
	s.db.Model(&database.VerificationCode{}).
		Where("target = ? AND type = ? AND created_at > ?", email, codeType, time.Now().Add(-1*time.Minute)).
		Count(&recentCount)
	if recentCount > 0 {
		return errors.New("验证码发送过于频繁，请稍后再试")
	}

	code := generateNumericCode(6)

	vc := &database.VerificationCode{
		ID:        uuid.New().String(),
		Target:    email,
		Code:      code,
		Type:      codeType,
		Used:      false,
		ExpiresAt: time.Now().Add(10 * time.Minute),
	}
	if err := s.db.Create(vc).Error; err != nil {
		return fmt.Errorf("store verification code: %w", err)
	}

	// Send email
	if err := s.sendEmail(email, code, codeType); err != nil {
		return fmt.Errorf("send email: %w", err)
	}

	return nil
}

// VerifyCode checks if a verification code is valid and marks it as used.
func (s *EmailService) VerifyCode(target, code, codeType string) error {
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

// getSMTPConfig retrieves dynamic SMTP configuration from database settings table,
// falling back to environment variables.
func (s *EmailService) getSMTPConfig() config.SMTPConfig {
	cfg := s.smtp
	var providerSetting, hostSetting, portSetting, userSetting, passSetting, fromSetting database.SystemSetting
	
	if err := s.db.First(&providerSetting, "key = ?", "email_provider").Error; err == nil && providerSetting.Value != "" {
		if providerSetting.Value == "none" {
			// Disable email sending
			cfg.Host = ""
			cfg.Username = ""
			return cfg
		}
	}

	if err := s.db.First(&hostSetting, "key = ?", "smtp_host").Error; err == nil && hostSetting.Value != "" {
		cfg.Host = hostSetting.Value
	}
	if err := s.db.First(&portSetting, "key = ?", "smtp_port").Error; err == nil && portSetting.Value != "" {
		cfg.Port = portSetting.Value
	}
	if err := s.db.First(&userSetting, "key = ?", "smtp_username").Error; err == nil && userSetting.Value != "" {
		cfg.Username = userSetting.Value
	}
	if err := s.db.First(&passSetting, "key = ?", "smtp_password").Error; err == nil && passSetting.Value != "" {
		cfg.Password = passSetting.Value
	}
	if err := s.db.First(&fromSetting, "key = ?", "smtp_from").Error; err == nil && fromSetting.Value != "" {
		cfg.From = fromSetting.Value
	}
	return cfg
}

func (s *EmailService) sendEmail(to, code, codeType string) error {
	smtpCfg := s.getSMTPConfig()
	if smtpCfg.Host == "" || smtpCfg.Username == "" {
		// SMTP not configured; log the code instead of failing
		fmt.Printf("[EMAIL] Verification code for %s (%s): %s\n", to, codeType, code)
		return nil
	}

	var appNameSetting database.SystemSetting
	appName := "SSO 用户中心"
	if err := s.db.First(&appNameSetting, "key = ?", "app_name").Error; err == nil && appNameSetting.Value != "" {
		appName = appNameSetting.Value
	}

	subject := fmt.Sprintf("您的身份验证码 - %s", appName)
	
	htmlBody := fmt.Sprintf(`<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>验证码</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f9fafb; margin: 0; padding: 40px 0;">
    <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.05); overflow: hidden;">
        <div style="background-color: #10b981; padding: 24px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">%s</h1>
        </div>
        <div style="padding: 32px 24px;">
            <p style="margin: 0 0 16px; color: #374151; font-size: 16px;">您好，</p>
            <p style="margin: 0 0 24px; color: #4b5563; font-size: 15px; line-height: 1.6;">您正在进行身份验证操作。您的验证码是：</p>
            <div style="background-color: #f3f4f6; border-radius: 6px; padding: 16px; text-align: center; margin-bottom: 24px;">
                <span style="font-size: 32px; font-weight: 700; color: #111827; letter-spacing: 4px;">%s</span>
            </div>
            <p style="margin: 0 0 16px; color: #4b5563; font-size: 14px;">此验证码将在 <strong>10分钟</strong> 后失效。请勿将验证码泄露给他人。</p>
            <p style="margin: 0; color: #9ca3af; font-size: 13px;">如果您并未进行此操作，请忽略此邮件或联系管理员。</p>
        </div>
        <div style="background-color: #f9fafb; border-top: 1px solid #e5e7eb; padding: 16px 24px; text-align: center;">
            <p style="margin: 0; color: #9ca3af; font-size: 12px;">© %d %s. 保留所有权利。</p>
        </div>
    </div>
</body>
</html>`, appName, code, time.Now().Year(), appName)

	encodedSubject := fmt.Sprintf("=?UTF-8?B?%s?=", base64.StdEncoding.EncodeToString([]byte(subject)))
	msg := fmt.Sprintf("From: %s\r\nTo: %s\r\nSubject: %s\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n%s",
		smtpCfg.From, to, encodedSubject, htmlBody)

	auth := smtp.PlainAuth("", smtpCfg.Username, smtpCfg.Password, smtpCfg.Host)
	addr := fmt.Sprintf("%s:%s", smtpCfg.Host, smtpCfg.Port)

	if err := s.sendSMTPMail(addr, auth, smtpCfg.From, []string{to}, []byte(msg), smtpCfg.Host, smtpCfg.Port); err != nil {
		return fmt.Errorf("smtp send: %w", err)
	}

	return nil
}

// SendRawEmail 发送一封纯文本邮件（自定义主题与正文）。
// 供 Agent 委托确认等无固定模板的场景使用；SMTP 未配置时降级为日志输出。
func (s *EmailService) SendRawEmail(to, subject, body string) error {
	smtpCfg := s.getSMTPConfig()
	if smtpCfg.Host == "" || smtpCfg.Username == "" {
		fmt.Printf("[EMAIL] Raw mail to %s | subject=%s\n%s\n", to, subject, body)
		return nil
	}

	encodedSubject := fmt.Sprintf("=?UTF-8?B?%s?=", base64.StdEncoding.EncodeToString([]byte(subject)))
	msg := fmt.Sprintf("From: %s\r\nTo: %s\r\nSubject: %s\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n%s",
		smtpCfg.From, to, encodedSubject, body)

	auth := smtp.PlainAuth("", smtpCfg.Username, smtpCfg.Password, smtpCfg.Host)
	addr := fmt.Sprintf("%s:%s", smtpCfg.Host, smtpCfg.Port)
	if err := s.sendSMTPMail(addr, auth, smtpCfg.From, []string{to}, []byte(msg), smtpCfg.Host, smtpCfg.Port); err != nil {
		return fmt.Errorf("smtp send raw email: %w", err)
	}
	return nil
}

// generateNumericCode generates a random N-digit numeric code.
func generateNumericCode(length int) string {
	code := make([]byte, length)
	for i := 0; i < length; i++ {
		n, _ := rand.Int(rand.Reader, big.NewInt(10))
		code[i] = byte('0' + n.Int64())
	}
	return string(code)
}

// SendPasswordResetEmail sends a password reset link via email.
func (s *EmailService) SendPasswordResetEmail(email, resetToken, frontendURL string) error {
	resetLink := frontendURL + "/auth/reset-password?token=" + resetToken
	smtpCfg := s.getSMTPConfig()

	if smtpCfg.Host == "" || smtpCfg.Username == "" {
		fmt.Printf("[EMAIL] Password reset link for %s: %s\n", email, resetLink)
		return nil
	}

	var appNameSetting database.SystemSetting
	appName := "SSO 用户中心"
	if err := s.db.First(&appNameSetting, "key = ?", "app_name").Error; err == nil && appNameSetting.Value != "" {
		appName = appNameSetting.Value
	}

	subject := fmt.Sprintf("重置您的密码 - %s", appName)
	
	htmlBody := fmt.Sprintf(`<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>重置密码</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f9fafb; margin: 0; padding: 40px 0;">
    <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.05); overflow: hidden;">
        <div style="background-color: #10b981; padding: 24px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">%s</h1>
        </div>
        <div style="padding: 32px 24px;">
            <p style="margin: 0 0 16px; color: #374151; font-size: 16px;">您好，</p>
            <p style="margin: 0 0 24px; color: #4b5563; font-size: 15px; line-height: 1.6;">我们收到了您重置密码的请求。请点击下方按钮重置您的密码：</p>
            <div style="text-align: center; margin-bottom: 24px;">
                <a href="%s" style="display: inline-block; background-color: #10b981; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: 500; font-size: 16px;">立即重置密码</a>
            </div>
            <p style="margin: 0 0 16px; color: #4b5563; font-size: 14px;">或者复制以下链接到浏览器中打开：<br>
            <a href="%s" style="color: #10b981; word-break: break-all;">%s</a></p>
            <p style="margin: 0 0 16px; color: #4b5563; font-size: 14px;">此链接将在 <strong>30分钟</strong> 后失效。</p>
            <p style="margin: 0; color: #9ca3af; font-size: 13px;">如果您并未请求重置密码，请忽略此邮件。</p>
        </div>
        <div style="background-color: #f9fafb; border-top: 1px solid #e5e7eb; padding: 16px 24px; text-align: center;">
            <p style="margin: 0; color: #9ca3af; font-size: 12px;">© %d %s. 保留所有权利。</p>
        </div>
    </div>
</body>
</html>`, appName, resetLink, resetLink, resetLink, time.Now().Year(), appName)

	encodedSubject := fmt.Sprintf("=?UTF-8?B?%s?=", base64.StdEncoding.EncodeToString([]byte(subject)))
	msg := fmt.Sprintf("From: %s\r\nTo: %s\r\nSubject: %s\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n%s",
		smtpCfg.From, email, encodedSubject, htmlBody)

	auth := smtp.PlainAuth("", smtpCfg.Username, smtpCfg.Password, smtpCfg.Host)
	addr := fmt.Sprintf("%s:%s", smtpCfg.Host, smtpCfg.Port)

	if err := s.sendSMTPMail(addr, auth, smtpCfg.From, []string{email}, []byte(msg), smtpCfg.Host, smtpCfg.Port); err != nil {
		return fmt.Errorf("smtp send reset email: %w", err)
	}

	return nil
}

// sendSMTPMail handles both plain/STARTTLS and implicit SSL/TLS (port 465) for SMTP sending.
func (s *EmailService) sendSMTPMail(addr string, a smtp.Auth, from string, to []string, msg []byte, host, port string) error {
	if port == "465" {
		tlsconfig := &tls.Config{
			InsecureSkipVerify: false,
			ServerName:         host,
		}
		conn, err := tls.Dial("tcp", addr, tlsconfig)
		if err != nil {
			return fmt.Errorf("tls dial: %w", err)
		}
		c, err := smtp.NewClient(conn, host)
		if err != nil {
			return fmt.Errorf("smtp new client: %w", err)
		}
		defer c.Close()

		if a != nil {
			if ok, _ := c.Extension("AUTH"); ok {
				if err = c.Auth(a); err != nil {
					return fmt.Errorf("smtp auth: %w", err)
				}
			}
		}
		if err = c.Mail(from); err != nil {
			return fmt.Errorf("smtp mail from: %w", err)
		}
		for _, rcpt := range to {
			if err = c.Rcpt(rcpt); err != nil {
				return fmt.Errorf("smtp rcpt to: %w", err)
			}
		}
		w, err := c.Data()
		if err != nil {
			return fmt.Errorf("smtp data: %w", err)
		}
		_, err = w.Write(msg)
		if err != nil {
			return fmt.Errorf("smtp write msg: %w", err)
		}
		err = w.Close()
		if err != nil {
			return fmt.Errorf("smtp close data: %w", err)
		}
		return c.Quit()
	}

	return smtp.SendMail(addr, a, from, to, msg)
}
