package service

import (
	"bytes"
	"crypto/rand"
	"crypto/subtle"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"html"
	"log"
	"math/big"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"net/url"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

const (
	// DefaultMailBrandName 默认发件品牌名（优先取 DB smtp_from_name，其次环境变量 SMTP_FROM_NAME / SITE_NAME）。
	DefaultMailBrandName = "统一身份认证中心"
	// DefaultMailSiteDomain 默认可核验服务域名兜底值（优先取 DB frontend_url 或环境变量 FRONTEND_URL）。
	DefaultMailSiteDomain = "sso.example.com"
)

var (
	// ErrEmailNotConfigured 表示系统尚未配置可用的 SMTP 邮件通道，严禁静默假报发送成功。
	ErrEmailNotConfigured = errors.New("系统尚未配置可用的邮件（SMTP）通道，暂无法发送邮件，请联系管理员在系统设置中配置 SMTP 服务")
	// ErrInvalidEmailTarget 表示目标邮箱地址格式非法。
	ErrInvalidEmailTarget = errors.New("邮箱地址格式无效")
)

func validateSMTPConfig(cfg config.SMTPConfig) error {
	if strings.TrimSpace(cfg.Host) == "" || strings.TrimSpace(cfg.Username) == "" || strings.TrimSpace(cfg.Password) == "" {
		return ErrEmailNotConfigured
	}
	return nil
}

func validateTargetEmail(raw string) (string, error) {
	trimmed := sanitizeHeaderToken(raw)
	if trimmed == "" || !strings.Contains(trimmed, "@") {
		return "", ErrInvalidEmailTarget
	}
	parsed, err := mail.ParseAddress(trimmed)
	if err != nil || !strings.Contains(parsed.Address, "@") || !strings.EqualFold(parsed.Address, trimmed) {
		return "", ErrInvalidEmailTarget
	}
	return parsed.Address, nil
}

// IsConfigured 判断当前是否已完整配置可用的真实 SMTP 邮件通道。
func (s *EmailService) IsConfigured() bool {
	return validateSMTPConfig(s.getSMTPConfig()) == nil
}

// EmailService handles email verification code generation and sending.
type EmailService struct {
	db                 *gorm.DB
	smtp               config.SMTPConfig
	encKey             []byte
	defaultFrontendURL string
	tlsConfigOverride  *tls.Config // 仅用于单元测试注入自签 TLS 校验配置，生产始终为 nil
}

// NewEmailService creates a new EmailService.
func NewEmailService(db *gorm.DB, smtpCfg config.SMTPConfig) *EmailService {
	return &EmailService{
		db:   db,
		smtp: smtpCfg,
	}
}

// SetEncryptionKey 注入敏感配置解密密钥，以兼容解密 ENC: 前缀存储的 smtp_password。
func (s *EmailService) SetEncryptionKey(key []byte) {
	s.encKey = key
}

// SetDefaultFrontendURL 注入默认前端地址，用于推导邮件正文中的可信域名与 EHLO 主机名回落值。
func (s *EmailService) SetDefaultFrontendURL(rawURL string) {
	s.defaultFrontendURL = strings.TrimSpace(rawURL)
}

// SendVerificationCode generates a 6-digit code, stores it, and sends it via email.
// 未配置 SMTP 通道、邮箱格式非法或真实发送失败时均如实返回错误，并回滚刚写入的记录。
func (s *EmailService) SendVerificationCode(email, codeType string) error {
	cleanEmail, err := validateTargetEmail(email)
	if err != nil {
		return err
	}
	email = cleanEmail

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

	smtpCfg := s.getSMTPConfig()
	if err := validateSMTPConfig(smtpCfg); err != nil {
		return err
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
		return fmt.Errorf("保存验证码失败: %w", err)
	}

	// Send email; 回滚失败记录避免用户被 60 秒频控误锁
	if err := s.sendEmail(email, code, codeType); err != nil {
		_ = s.db.Delete(vc).Error
		if errors.Is(err, ErrEmailNotConfigured) {
			return ErrEmailNotConfigured
		}
		log.Printf("[EMAIL] 发送验证码失败（type=%s）: %v", codeType, err)
		return errors.New("发送验证邮件失败，请稍后重试或联系管理员检查 SMTP 服务")
	}
	// 新验证码成功发出后作废同目标同类型的历史未使用旧码，杜绝多码并存降低爆破熵
	_ = s.db.Model(&database.VerificationCode{}).
		Where("target = ? AND type = ? AND used = ? AND id != ?", email, codeType, false, vc.ID).
		Update("used", true).Error

	return nil
}

// VerifyCode checks if a verification code is valid (with attempt cap & atomic consume) and marks it as used.
func (s *EmailService) VerifyCode(target, code, codeType string) error {
	var vc database.VerificationCode
	err := s.db.Where("target = ? AND type = ? AND used = ? AND expires_at > ?",
		target, codeType, false, time.Now()).
		Order("created_at DESC").
		First(&vc).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return ErrInvalidCode
	}
	if err != nil {
		return fmt.Errorf("verify code: %w", err)
	}

	if vc.Attempts >= 5 {
		_ = s.db.Model(&vc).Update("used", true).Error
		return errors.New("验证码已失效，请重新获取")
	}

	if subtle.ConstantTimeCompare([]byte(vc.Code), []byte(code)) != 1 {
		_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
			UpdateColumn("attempts", gorm.Expr("attempts + 1")).Error
		if vc.Attempts+1 >= 5 {
			_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
				Update("used", true).Error
		}
		return ErrInvalidCode
	}

	res := s.db.Model(&database.VerificationCode{}).
		Where("id = ? AND used = ? AND attempts < 5", vc.ID, false).
		Updates(map[string]interface{}{
			"used":     true,
			"attempts": gorm.Expr("attempts + 1"),
		})
	if res.Error != nil {
		return fmt.Errorf("consume code: %w", res.Error)
	}
	if res.RowsAffected == 0 {
		return ErrInvalidCode
	}
	return nil
}

// getSMTPConfig retrieves dynamic SMTP configuration from database settings table,
// falling back to environment variables.
func (s *EmailService) getSMTPConfig() config.SMTPConfig {
	cfg := s.smtp
	if s.db == nil {
		return cfg
	}

	var providerSetting, hostSetting, portSetting, userSetting, passSetting, fromSetting, fromNameSetting, heloSetting database.SystemSetting

	if err := s.db.First(&providerSetting, "key = ?", "email_provider").Error; err == nil && providerSetting.Value != "" {
		if providerSetting.Value == "none" {
			// Disable email sending
			cfg.Host = ""
			cfg.Username = ""
			return cfg
		}
	}

	if err := s.db.First(&hostSetting, "key = ?", "smtp_host").Error; err == nil && hostSetting.Value != "" {
		cfg.Host = strings.TrimSpace(hostSetting.Value)
	}
	if err := s.db.First(&portSetting, "key = ?", "smtp_port").Error; err == nil && portSetting.Value != "" {
		cfg.Port = strings.TrimSpace(portSetting.Value)
	}
	if err := s.db.First(&userSetting, "key = ?", "smtp_username").Error; err == nil && userSetting.Value != "" {
		cfg.Username = strings.TrimSpace(userSetting.Value)
	}
	if err := s.db.First(&passSetting, "key = ?", "smtp_password").Error; err == nil && passSetting.Value != "" {
		cfg.Password = DecryptSecretWithKey(s.encKey, passSetting.Value)
	}
	if err := s.db.First(&fromSetting, "key = ?", "smtp_from").Error; err == nil && fromSetting.Value != "" {
		cfg.From = strings.TrimSpace(fromSetting.Value)
	}
	if err := s.db.First(&fromNameSetting, "key = ?", "smtp_from_name").Error; err == nil && strings.TrimSpace(fromNameSetting.Value) != "" {
		cfg.FromName = strings.TrimSpace(fromNameSetting.Value)
	}
	if err := s.db.First(&heloSetting, "key = ?", "smtp_helo_host").Error; err == nil && strings.TrimSpace(heloSetting.Value) != "" {
		cfg.HeloHost = strings.TrimSpace(heloSetting.Value)
	}
	return cfg
}

// sanitizeHeaderToken 清除 CR/LF 字符，防止邮件头注入。
func sanitizeHeaderToken(raw string) string {
	r := strings.NewReplacer("\r", "", "\n", "")
	return strings.TrimSpace(r.Replace(raw))
}

func isPureASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= 128 {
			return false
		}
	}
	return true
}

func (s *EmailService) resolveBrandName(smtpCfg config.SMTPConfig) string {
	// 优先级：DB smtp_from_name > env SMTP_FROM_NAME > DB brand_name > env SITE_NAME > 默认值
	if s.db != nil {
		var fromNameSetting database.SystemSetting
		if err := s.db.First(&fromNameSetting, "key = ?", "smtp_from_name").Error; err == nil {
			if v := sanitizeHeaderToken(fromNameSetting.Value); v != "" {
				return v
			}
		}
	}
	if name := sanitizeHeaderToken(smtpCfg.FromName); name != "" {
		return name
	}
	if s.db != nil {
		var brandSetting database.SystemSetting
		if err := s.db.First(&brandSetting, "key = ?", SettingBrandName).Error; err == nil {
			if v := sanitizeHeaderToken(brandSetting.Value); v != "" {
				return v
			}
		}
	}
	return DefaultMailBrandName
}

func isUsablePublicDomain(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if h == "" || !strings.Contains(h, ".") {
		return false
	}
	if strings.ContainsAny(h, " \t\r\n/\\:@") {
		return false
	}
	if h == "localhost" || h == "localhost.localdomain" || h == "example.com" || strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".invalid") {
		return false
	}
	if net.ParseIP(h) != nil {
		return false
	}
	return true
}

func (s *EmailService) resolveFrontendHost() string {
	candidates := make([]string, 0, 2)
	if s.db != nil {
		var setting database.SystemSetting
		if err := s.db.First(&setting, "key = ?", "frontend_url").Error; err == nil && strings.TrimSpace(setting.Value) != "" {
			candidates = append(candidates, strings.TrimSpace(setting.Value))
		}
	}
	if s.defaultFrontendURL != "" {
		candidates = append(candidates, s.defaultFrontendURL)
	}
	for _, raw := range candidates {
		u, err := url.Parse(raw)
		if err != nil {
			continue
		}
		if host := strings.ToLower(strings.TrimSpace(u.Hostname())); isUsablePublicDomain(host) {
			return host
		}
	}
	return ""
}

func (s *EmailService) resolveSiteDomain(smtpCfg config.SMTPConfig, envelopeFrom string) string {
	if host := s.resolveFrontendHost(); host != "" {
		return host
	}
	if h := sanitizeHeaderToken(smtpCfg.HeloHost); isUsablePublicDomain(h) {
		return strings.ToLower(h)
	}
	if idx := strings.LastIndex(envelopeFrom, "@"); idx > 0 && idx < len(envelopeFrom)-1 {
		local := strings.ToLower(strings.TrimSpace(envelopeFrom[:idx]))
		domain := strings.ToLower(strings.TrimSpace(envelopeFrom[idx+1:]))
		if isUsablePublicDomain(domain) {
			if local == "sso" && !strings.HasPrefix(domain, "sso.") {
				return "sso." + domain
			}
			return domain
		}
	}
	return DefaultMailSiteDomain
}

func (s *EmailService) resolveHeloHost(smtpCfg config.SMTPConfig, envelopeFrom string) string {
	if h := sanitizeHeaderToken(smtpCfg.HeloHost); isUsablePublicDomain(h) {
		return strings.ToLower(h)
	}
	return s.resolveSiteDomain(smtpCfg, envelopeFrom)
}

func resolveSenderIdentity(rawFrom, brandName string) (fromHeader string, envelopeFrom string, senderDomain string, err error) {
	cleaned := sanitizeHeaderToken(rawFrom)
	if cleaned == "" {
		return "", "", "", errors.New("发件人邮箱地址未配置")
	}
	parsed, err := mail.ParseAddress(cleaned)
	if err != nil {
		return "", "", "", fmt.Errorf("解析发件人地址失败: %w", err)
	}
	envelopeFrom = strings.TrimSpace(parsed.Address)
	displayName := sanitizeHeaderToken(parsed.Name)
	if displayName == "" {
		displayName = sanitizeHeaderToken(brandName)
	}
	if displayName == "" {
		displayName = DefaultMailBrandName
	}

	if idx := strings.LastIndex(envelopeFrom, "@"); idx > 0 && idx < len(envelopeFrom)-1 {
		d := strings.ToLower(strings.TrimSpace(envelopeFrom[idx+1:]))
		if d != "" && !strings.ContainsAny(d, " \t\r\n") {
			senderDomain = d
		}
	}
	if senderDomain == "" {
		senderDomain = "example.com"
	}

	if isPureASCII(displayName) {
		fromHeader = (&mail.Address{Name: displayName, Address: envelopeFrom}).String()
	} else {
		// RFC 2047 UTF-8 Base64 编码词元，不加双引号以便 Outlook/Gmail/net/mail 无损还原中文显示名
		fromHeader = fmt.Sprintf("%s <%s>", mime.BEncoding.Encode("UTF-8", displayName), envelopeFrom)
	}
	return fromHeader, envelopeFrom, senderDomain, nil
}

func generateMessageID(senderDomain string, now time.Time) string {
	randBytes := make([]byte, 12)
	if _, err := rand.Read(randBytes); err != nil {
		return fmt.Sprintf("<%d.%s@%s>", now.UTC().UnixNano(), strings.ReplaceAll(uuid.New().String(), "-", ""), senderDomain)
	}
	return fmt.Sprintf("<%d.%s@%s>", now.UTC().UnixNano(), hex.EncodeToString(randBytes), senderDomain)
}

func normalizeCRLF(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	return strings.ReplaceAll(s, "\n", "\r\n")
}

// composeMultipartAlternativeMessage 构造严格符合 RFC 5322 / RFC 2045 / RFC 2047 的
// multipart/alternative 邮件报文（text/plain 在前，text/html 在后，双分片均使用 quoted-printable）。
func composeMultipartAlternativeMessage(fromHeader, senderDomain, toAddr, subject, plainText, htmlText string, now time.Time) ([]byte, string, error) {
	cleanedTo := sanitizeHeaderToken(toAddr)
	parsedTo, err := mail.ParseAddress(cleanedTo)
	if err != nil {
		return nil, "", fmt.Errorf("解析收件人地址失败: %w", err)
	}
	envelopeTo := strings.TrimSpace(parsedTo.Address)
	toHeader := (&mail.Address{Address: envelopeTo}).String()

	encodedSubject := mime.BEncoding.Encode("UTF-8", sanitizeHeaderToken(subject))
	msgID := generateMessageID(senderDomain, now)
	dateHeader := now.Format(time.RFC1123Z)

	var bodyBuf bytes.Buffer
	mw := multipart.NewWriter(&bodyBuf)

	// 分片 1：text/plain（纯文本版本置前，遵循 RFC 2046 §5.1.4 推荐顺序）
	plainHeader := make(textproto.MIMEHeader)
	plainHeader.Set("Content-Type", "text/plain; charset=UTF-8")
	plainHeader.Set("Content-Transfer-Encoding", "quoted-printable")
	pw, err := mw.CreatePart(plainHeader)
	if err != nil {
		return nil, "", fmt.Errorf("创建 text/plain 分片失败: %w", err)
	}
	qpw := quotedprintable.NewWriter(pw)
	if _, err := qpw.Write([]byte(normalizeCRLF(plainText))); err != nil {
		return nil, "", fmt.Errorf("写入 text/plain 内容失败: %w", err)
	}
	if err := qpw.Close(); err != nil {
		return nil, "", fmt.Errorf("结束 text/plain 编码失败: %w", err)
	}

	// 分片 2：text/html（精简内联样式版本）
	htmlHeader := make(textproto.MIMEHeader)
	htmlHeader.Set("Content-Type", "text/html; charset=UTF-8")
	htmlHeader.Set("Content-Transfer-Encoding", "quoted-printable")
	hw, err := mw.CreatePart(htmlHeader)
	if err != nil {
		return nil, "", fmt.Errorf("创建 text/html 分片失败: %w", err)
	}
	qph := quotedprintable.NewWriter(hw)
	if _, err := qph.Write([]byte(normalizeCRLF(htmlText))); err != nil {
		return nil, "", fmt.Errorf("写入 text/html 内容失败: %w", err)
	}
	if err := qph.Close(); err != nil {
		return nil, "", fmt.Errorf("结束 text/html 编码失败: %w", err)
	}

	if err := mw.Close(); err != nil {
		return nil, "", fmt.Errorf("关闭 multipart 报文失败: %w", err)
	}

	var msgBuf bytes.Buffer
	headers := []struct {
		key string
		val string
	}{
		{"Date", dateHeader},
		{"From", fromHeader},
		{"To", toHeader},
		{"Subject", encodedSubject},
		{"Message-ID", msgID},
		{"MIME-Version", "1.0"},
		{"Auto-Submitted", "auto-generated"},
		{"X-Auto-Response-Suppress", "All"},
		{"Content-Type", fmt.Sprintf("multipart/alternative; boundary=\"%s\"", mw.Boundary())},
	}
	for _, h := range headers {
		fmt.Fprintf(&msgBuf, "%s: %s\r\n", h.key, h.val)
	}
	msgBuf.WriteString("\r\n")
	msgBuf.Write(bodyBuf.Bytes())

	return msgBuf.Bytes(), envelopeTo, nil
}

// resolveLogoURL 解析邮件页眉展示的品牌 Logo 公网地址，优先读取 DB smtp_logo_url，其次环境变量 SMTP_LOGO_URL。
func (s *EmailService) resolveLogoURL(siteDomain string) string {
	val := ""
	if s.db != nil {
		var setting database.SystemSetting
		if err := s.db.First(&setting, "key = ?", "smtp_logo_url").Error; err == nil {
			val = sanitizeHeaderToken(setting.Value)
		}
	}
	if val == "" {
		val = sanitizeHeaderToken(s.smtp.LogoURL)
	}
	if strings.HasPrefix(val, "https://") || strings.HasPrefix(val, "http://") {
		return val
	}
	if strings.HasPrefix(val, "/") {
		return fmt.Sprintf("https://%s%s", siteDomain, val)
	}
	return fmt.Sprintf("https://%s/custom/logo.jpg", siteDomain)
}

type mailSceneMeta struct {
	sceneTitle string
	actionDesc string
	isDanger   bool
}

// resolveVerificationSceneMeta 按验证码业务类型返回场景标题、动作说明与高危标记。
func resolveVerificationSceneMeta(codeType string) mailSceneMeta {
	switch strings.TrimSpace(codeType) {
	case "email_login":
		return mailSceneMeta{
			sceneTitle: "邮箱登录验证",
			actionDesc: "使用邮箱验证码登录账号",
		}
	case "2fa_email":
		return mailSceneMeta{
			sceneTitle: "两步安全验证",
			actionDesc: "完成登录或敏感操作的两步验证",
		}
	case "email_register_verify":
		return mailSceneMeta{
			sceneTitle: "注册邮箱验证",
			actionDesc: "验证新注册账号的电子邮箱",
		}
	case "email_verify":
		return mailSceneMeta{
			sceneTitle: "绑定安全邮箱",
			actionDesc: "绑定或更新账号的安全电子邮箱",
		}
	case "email_bind_2fa":
		return mailSceneMeta{
			sceneTitle: "启用两步验证",
			actionDesc: "绑定安全邮箱并启用两步验证",
		}
	case "reset_email":
		return mailSceneMeta{
			sceneTitle: "重置账号密码",
			actionDesc: "核验身份以重置账号登录密码",
		}
	case "email_cancel":
		return mailSceneMeta{
			sceneTitle: "账号注销确认",
			actionDesc: "核验身份以确认账号注销申请",
			isDanger:   true,
		}
	default:
		return mailSceneMeta{
			sceneTitle: "账号安全验证",
			actionDesc: "完成当前账号的安全身份核验",
		}
	}
}

// describeVerificationScene 按验证码业务类型返回清晰的中文场景名称与说明。
func describeVerificationScene(codeType string) (sceneTitle string, actionDesc string) {
	meta := resolveVerificationSceneMeta(codeType)
	return meta.sceneTitle, meta.actionDesc
}

var mailCSTZone = time.FixedZone("CST", 8*3600)

func formatRequestTimeCST(now time.Time) string {
	return now.In(mailCSTZone).Format("2006-01-02 15:04 (UTC+8)")
}

func extractPlainRecipientEmail(to string) string {
	parsed, err := mail.ParseAddress(sanitizeHeaderToken(to))
	if err != nil {
		return sanitizeHeaderToken(to)
	}
	return strings.TrimSpace(parsed.Address)
}

func truncateRunes(s string, max int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= max {
		return string(r)
	}
	return string(r[:max]) + "..."
}

// renderMinimalEmailHTML 渲染 Apple × Google 风格的极简纯白官方事务邮件信纸。
func renderMinimalEmailHTML(pageTitle, preheader, brandName, logoURL, contentHTML, metaLine string) string {
	escTitle := html.EscapeString(pageTitle)
	escPreheader := html.EscapeString(preheader)
	escBrand := html.EscapeString(brandName)
	escLogo := html.EscapeString(logoURL)
	escMeta := html.EscapeString(metaLine)
	// 纯 ASCII 实体填充防止收件箱预览将页眉文字拼接到 Preheader 之后
	preheaderPad := strings.Repeat("&#847;&zwnj;&nbsp;", 18)

	return fmt.Sprintf(
		`<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">`+
			`<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">`+
			`<title>%s</title>`+
			`<style>`+
			`@media only screen and (max-width:520px){`+
			`.mail-outer{padding:24px 18px 36px!important;}`+
			`.mail-h1{font-size:21px!important;}`+
			`.mail-code{font-size:28px!important;letter-spacing:6px!important;padding-left:6px!important;}`+
			`}`+
			`@media (prefers-color-scheme:dark){`+
			`body,.mail-bg{background-color:#141416!important;color:#f5f5f7!important;}`+
			`.mail-ink-1{color:#f5f5f7!important;}`+
			`.mail-ink-2{color:#d2d2d7!important;}`+
			`.mail-muted{color:#86868b!important;}`+
			`.mail-code-box{background-color:#222326!important;}`+
			`.mail-code{color:#f5f5f7!important;}`+
			`.mail-divider{border-color:#2c2c2e!important;}`+
			`.mail-link{color:#4da3ff!important;}`+
			`.mail-danger{color:#ff6961!important;}`+
			`}`+
			`</style></head>`+
			`<body class="mail-bg" style="margin:0;padding:0;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;color:#1d1d1f;-webkit-font-smoothing:antialiased;">`+
			`<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#ffffff;">%s%s</div>`+
			`<table role="presentation" class="mail-bg" width="100%%" cellspacing="0" cellpadding="0" border="0" style="background-color:#ffffff;margin:0;padding:0;">`+
			`<tr><td class="mail-outer" align="center" style="padding:36px 20px 44px;">`+
			`<table role="presentation" width="100%%" cellspacing="0" cellpadding="0" border="0" style="max-width:520px;margin:0 auto;text-align:left;">`+
			`<tr><td style="padding:0;">`+
			`<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>`+
			`<td valign="middle"><img src="%s" width="36" height="36" alt="%s" style="display:block;width:36px;height:36px;border-radius:9px;object-fit:cover;border:0;outline:none;text-decoration:none;"></td>`+
			`<td class="mail-ink-1" valign="middle" style="padding-left:12px;font-size:15px;font-weight:600;color:#1d1d1f;letter-spacing:-0.01em;line-height:1.25;">%s</td>`+
			`</tr></table>`+
			`</td></tr>`+
			`<tr><td style="padding:0;">%s</td></tr>`+
			`<tr><td class="mail-divider" style="padding:32px 0 0;"><div style="border-top:1px solid #e5e5ea;padding-top:18px;font-size:12px;line-height:1.7;color:#86868b;">`+
			`<p class="mail-muted" style="margin:0;">%s</p>`+
			`<p class="mail-muted" style="margin:4px 0 0;">此邮件由 %s 系统自动发送，请勿直接回复。</p>`+
			`</div></td></tr>`+
			`</table>`+
			`</td></tr></table>`+
			`</body></html>`,
		escTitle,
		escPreheader, preheaderPad,
		escLogo, escBrand, escBrand,
		contentHTML,
		escMeta,
		escBrand,
	)
}

// BuildVerificationEmailMessage 构造验证码邮件原始 .eml 报文、信封发/收件地址及 EHLO 主机名。
func (s *EmailService) BuildVerificationEmailMessage(smtpCfg config.SMTPConfig, to, code, codeType string, now time.Time) (msg []byte, envelopeFrom, envelopeTo, ehloHost string, err error) {
	brandName := s.resolveBrandName(smtpCfg)
	fromHeader, envelopeFrom, senderDomain, err := resolveSenderIdentity(smtpCfg.From, brandName)
	if err != nil {
		return nil, "", "", "", err
	}
	siteDomain := s.resolveSiteDomain(smtpCfg, envelopeFrom)
	logoURL := s.resolveLogoURL(siteDomain)
	ehloHost = s.resolveHeloHost(smtpCfg, envelopeFrom)
	meta := resolveVerificationSceneMeta(codeType)
	targetEmail := extractPlainRecipientEmail(to)
	requestTime := formatRequestTimeCST(now)

	subject := fmt.Sprintf("%s - %s验证码", brandName, meta.sceneTitle)
	preheader := fmt.Sprintf("您的%s验证码为 %s（10 分钟内有效）。", meta.sceneTitle, code)
	plainBody := fmt.Sprintf(
		"%s (%s)\n\n"+
			"%s\n\n"+
			"您好，\n\n"+
			"您的账号 %s 正在 %s 请求「%s」（用于%s）。请在页面中输入下方验证码以继续：\n\n"+
			"%s\n\n"+
			"该验证码 10 分钟内有效，请勿向任何人转发或透露。\n"+
			"如果您本人并未发起此操作，请直接忽略本邮件；在验证完成前，您的账号不会发生任何变更。\n\n"+
			"---\n"+
			"请求时间：%s · 服务域名：%s\n"+
			"此邮件由 %s 系统自动发送，请勿直接回复。\n",
		brandName, siteDomain,
		meta.sceneTitle,
		targetEmail, siteDomain, meta.sceneTitle, meta.actionDesc,
		code,
		requestTime, siteDomain,
		brandName,
	)

	var expireParagraph string
	if meta.isDanger {
		expireParagraph = `<p class="mail-danger" style="margin:0 0 12px;font-size:14px;line-height:1.65;color:#b3261e;">此验证码将在 10 分钟后失效。确认提交后账号将立即停用并进入 24 小时注销冷静期，请谨慎操作并勿向他人透露。</p>`
	} else {
		expireParagraph = `<p class="mail-ink-2" style="margin:0 0 12px;font-size:14px;line-height:1.65;color:#424245;">此验证码将在 10 分钟后失效，且仅限本次操作使用。为保障账号安全，请勿将其转发或透露给他人。</p>`
	}

	contentHTML := fmt.Sprintf(
		`<h1 class="mail-h1 mail-ink-1" style="margin:28px 0 14px;font-size:24px;font-weight:600;color:#1d1d1f;letter-spacing:-0.02em;line-height:1.3;">%s</h1>`+
			`<p class="mail-ink-2" style="margin:0 0 12px;font-size:15px;line-height:1.65;color:#424245;">您好，</p>`+
			`<p class="mail-ink-2" style="margin:0 0 24px;font-size:15px;line-height:1.65;color:#424245;">您的账号 <strong class="mail-ink-1" style="color:#1d1d1f;font-weight:600;word-break:break-all;">%s</strong> 正在 %s 请求「%s」。请在页面中输入下方验证码以继续：</p>`+
			`<table role="presentation" width="100%%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 24px;">`+
			`<tr><td class="mail-code-box" align="center" style="padding:22px 24px;background-color:#f5f5f7;border-radius:8px;">`+
			`<span class="mail-code" style="display:inline-block;padding-left:8px;font-family:'SF Mono',ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:34px;font-weight:700;letter-spacing:8px;color:#1d1d1f;line-height:1.2;font-variant-numeric:tabular-nums;">%s</span>`+
			`</td></tr></table>`+
			`%s`+
			`<p class="mail-muted" style="margin:0;font-size:13.5px;line-height:1.65;color:#6e6e73;">如果您本人并未发起此操作，请直接忽略本邮件；在验证完成前，您的账号不会发生任何变更。</p>`,
		html.EscapeString(meta.sceneTitle),
		html.EscapeString(targetEmail), html.EscapeString(siteDomain), html.EscapeString(meta.sceneTitle),
		html.EscapeString(code),
		expireParagraph,
	)
	metaLine := fmt.Sprintf("请求时间：%s · 服务域名：%s", requestTime, siteDomain)
	htmlBody := renderMinimalEmailHTML(subject, preheader, brandName, logoURL, contentHTML, metaLine)

	msg, envelopeTo, err = composeMultipartAlternativeMessage(fromHeader, senderDomain, to, subject, plainBody, htmlBody, now)
	if err != nil {
		return nil, "", "", "", err
	}
	return msg, envelopeFrom, envelopeTo, ehloHost, nil
}

// BuildPasswordResetEmailMessage 构造密码重置邮件原始 .eml 报文。
func (s *EmailService) BuildPasswordResetEmailMessage(smtpCfg config.SMTPConfig, to, resetLink string, now time.Time) (msg []byte, envelopeFrom, envelopeTo, ehloHost string, err error) {
	brandName := s.resolveBrandName(smtpCfg)
	fromHeader, envelopeFrom, senderDomain, err := resolveSenderIdentity(smtpCfg.From, brandName)
	if err != nil {
		return nil, "", "", "", err
	}
	siteDomain := s.resolveSiteDomain(smtpCfg, envelopeFrom)
	logoURL := s.resolveLogoURL(siteDomain)
	ehloHost = s.resolveHeloHost(smtpCfg, envelopeFrom)
	targetEmail := extractPlainRecipientEmail(to)
	requestTime := formatRequestTimeCST(now)

	subject := fmt.Sprintf("%s - 重置账号密码", brandName)
	preheader := "点击邮件中的链接以重置您的账号密码（30 分钟内有效）。"
	plainBody := fmt.Sprintf(
		"%s (%s)\n\n"+
			"重置账号密码\n\n"+
			"您好，\n\n"+
			"我们收到了为账号 %s 重置密码的请求。请在浏览器中打开以下链接完成设置：\n\n"+
			"%s\n\n"+
			"该链接将在 30 分钟后失效，且仅可使用一次。如非本人操作，请直接忽略本邮件，您的当前密码不会发生任何变更。\n\n"+
			"---\n"+
			"请求时间：%s · 服务域名：%s\n"+
			"此邮件由 %s 系统自动发送，请勿直接回复。\n",
		brandName, siteDomain,
		targetEmail,
		resetLink,
		requestTime, siteDomain,
		brandName,
	)

	escLink := html.EscapeString(resetLink)
	contentHTML := fmt.Sprintf(
		`<h1 class="mail-h1 mail-ink-1" style="margin:28px 0 14px;font-size:24px;font-weight:600;color:#1d1d1f;letter-spacing:-0.02em;line-height:1.3;">重置账号密码</h1>`+
			`<p class="mail-ink-2" style="margin:0 0 12px;font-size:15px;line-height:1.65;color:#424245;">您好，</p>`+
			`<p class="mail-ink-2" style="margin:0 0 24px;font-size:15px;line-height:1.65;color:#424245;">我们收到了为账号 <strong class="mail-ink-1" style="color:#1d1d1f;font-weight:600;word-break:break-all;">%s</strong> 重置密码的请求。点击下方按钮即可设置新的登录密码：</p>`+
			`<p style="margin:0 0 24px;"><a href="%s" style="display:inline-block;padding:12px 24px;background-color:#0b57d0;color:#ffffff;text-decoration:none;border-radius:8px;font-size:14.5px;font-weight:500;line-height:1.25;">立即重置密码</a></p>`+
			`<p class="mail-muted" style="margin:0 0 20px;font-size:13px;line-height:1.65;color:#6e6e73;word-break:break-all;">如果按钮无法打开，请复制以下链接到浏览器中访问：<br><a class="mail-link" href="%s" style="color:#0b57d0;text-decoration:underline;font-family:'SF Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;">%s</a></p>`+
			`<p class="mail-muted" style="margin:0;font-size:13.5px;line-height:1.65;color:#6e6e73;">该链接将在 30 分钟后失效，且仅可使用一次。如非本人操作，请直接忽略本邮件，您的当前密码不会发生任何变更。</p>`,
		html.EscapeString(targetEmail),
		escLink,
		escLink, escLink,
	)
	metaLine := fmt.Sprintf("请求时间：%s · 服务域名：%s", requestTime, siteDomain)
	htmlBody := renderMinimalEmailHTML(subject, preheader, brandName, logoURL, contentHTML, metaLine)

	msg, envelopeTo, err = composeMultipartAlternativeMessage(fromHeader, senderDomain, to, subject, plainBody, htmlBody, now)
	if err != nil {
		return nil, "", "", "", err
	}
	return msg, envelopeFrom, envelopeTo, ehloHost, nil
}

// BuildNotificationEmailMessage 构造通用系统通知邮件原始 .eml 报文（multipart/alternative）。
func (s *EmailService) BuildNotificationEmailMessage(smtpCfg config.SMTPConfig, to, subject, body string, now time.Time) (msg []byte, envelopeFrom, envelopeTo, ehloHost string, err error) {
	return s.buildNotificationEmailMessageWithLogo(smtpCfg, to, subject, body, "", now)
}

func (s *EmailService) buildNotificationEmailMessageWithLogo(smtpCfg config.SMTPConfig, to, subject, body, logoOverride string, now time.Time) (msg []byte, envelopeFrom, envelopeTo, ehloHost string, err error) {
	brandName := s.resolveBrandName(smtpCfg)
	fromHeader, envelopeFrom, senderDomain, err := resolveSenderIdentity(smtpCfg.From, brandName)
	if err != nil {
		return nil, "", "", "", err
	}
	siteDomain := s.resolveSiteDomain(smtpCfg, envelopeFrom)
	logoURL := strings.TrimSpace(logoOverride)
	if logoURL == "" {
		logoURL = s.resolveLogoURL(siteDomain)
	}
	ehloHost = s.resolveHeloHost(smtpCfg, envelopeFrom)
	targetEmail := extractPlainRecipientEmail(to)
	requestTime := formatRequestTimeCST(now)

	cleanSubject := sanitizeHeaderToken(subject)
	trimmedBody := strings.TrimSpace(body)
	firstLine := strings.SplitN(strings.ReplaceAll(trimmedBody, "\r\n", "\n"), "\n", 2)[0]
	preheader := truncateRunes(firstLine, 60)
	if preheader == "" {
		preheader = cleanSubject
	}

	plainBody := fmt.Sprintf(
		"%s (%s)\n\n%s\n\n---\n目标账号：%s · 通知时间：%s · 服务域名：%s\n此邮件由 %s 系统自动发送，请勿直接回复。\n",
		brandName, siteDomain,
		trimmedBody,
		targetEmail, requestTime, siteDomain,
		brandName,
	)

	escBody := strings.ReplaceAll(html.EscapeString(trimmedBody), "\n", "<br>")
	contentHTML := fmt.Sprintf(
		`<h1 class="mail-h1 mail-ink-1" style="margin:28px 0 14px;font-size:22px;font-weight:600;color:#1d1d1f;letter-spacing:-0.02em;line-height:1.3;">%s</h1>`+
			`<p class="mail-ink-2" style="margin:0;font-size:15px;line-height:1.75;color:#424245;">%s</p>`,
		html.EscapeString(cleanSubject),
		escBody,
	)
	metaLine := fmt.Sprintf("目标账号：%s · 通知时间：%s · 服务域名：%s", targetEmail, requestTime, siteDomain)
	htmlBody := renderMinimalEmailHTML(cleanSubject, preheader, brandName, logoURL, contentHTML, metaLine)

	msg, envelopeTo, err = composeMultipartAlternativeMessage(fromHeader, senderDomain, to, cleanSubject, plainBody, htmlBody, now)
	if err != nil {
		return nil, "", "", "", err
	}
	return msg, envelopeFrom, envelopeTo, ehloHost, nil
}

func (s *EmailService) sendEmail(to, code, codeType string) error {
	smtpCfg := s.getSMTPConfig()
	if err := validateSMTPConfig(smtpCfg); err != nil {
		return err
	}

	msg, envelopeFrom, envelopeTo, ehloHost, err := s.BuildVerificationEmailMessage(smtpCfg, to, code, codeType, time.Now())
	if err != nil {
		return fmt.Errorf("构造验证邮件失败: %w", err)
	}

	auth := smtp.PlainAuth("", smtpCfg.Username, smtpCfg.Password, smtpCfg.Host)
	addr := net.JoinHostPort(smtpCfg.Host, smtpCfg.Port)

	if err := s.sendSMTPMail(addr, auth, envelopeFrom, []string{envelopeTo}, msg, smtpCfg.Host, smtpCfg.Port, ehloHost); err != nil {
		return fmt.Errorf("SMTP 发送失败: %w", err)
	}

	return nil
}

// SendRawEmail 发送系统通知邮件（自定义主题与正文，自动封装为合规 multipart/alternative）。
// 未配置 SMTP 时明确返回 ErrEmailNotConfigured，不再静默假报成功。
func (s *EmailService) SendRawEmail(to, subject, body string) error {
	cleanEmail, err := validateTargetEmail(to)
	if err != nil {
		return err
	}
	smtpCfg := s.getSMTPConfig()
	if err := validateSMTPConfig(smtpCfg); err != nil {
		return err
	}

	msg, envelopeFrom, envelopeTo, ehloHost, err := s.BuildNotificationEmailMessage(smtpCfg, cleanEmail, subject, body, time.Now())
	if err != nil {
		return fmt.Errorf("构造通知邮件失败: %w", err)
	}

	auth := smtp.PlainAuth("", smtpCfg.Username, smtpCfg.Password, smtpCfg.Host)
	addr := net.JoinHostPort(smtpCfg.Host, smtpCfg.Port)
	if err := s.sendSMTPMail(addr, auth, envelopeFrom, []string{envelopeTo}, msg, smtpCfg.Host, smtpCfg.Port, ehloHost); err != nil {
		log.Printf("[EMAIL] 发送通知邮件失败: %v", err)
		return errors.New("发送通知邮件失败，请稍后重试或联系管理员检查 SMTP 服务")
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
	cleanEmail, err := validateTargetEmail(email)
	if err != nil {
		return err
	}
	resetLink := strings.TrimRight(frontendURL, "/") + "/reset-password?token=" + resetToken
	smtpCfg := s.getSMTPConfig()
	if err := validateSMTPConfig(smtpCfg); err != nil {
		return err
	}

	msg, envelopeFrom, envelopeTo, ehloHost, err := s.BuildPasswordResetEmailMessage(smtpCfg, cleanEmail, resetLink, time.Now())
	if err != nil {
		return fmt.Errorf("构造密码重置邮件失败: %w", err)
	}

	auth := smtp.PlainAuth("", smtpCfg.Username, smtpCfg.Password, smtpCfg.Host)
	addr := net.JoinHostPort(smtpCfg.Host, smtpCfg.Port)

	if err := s.sendSMTPMail(addr, auth, envelopeFrom, []string{envelopeTo}, msg, smtpCfg.Host, smtpCfg.Port, ehloHost); err != nil {
		log.Printf("[EMAIL] 发送密码重置邮件失败: %v", err)
		return errors.New("发送密码重置邮件失败，请稍后重试或联系管理员检查 SMTP 服务")
	}

	return nil
}

// TestEmailParams 描述管理端在线发送测试邮件所需的临时参数。
type TestEmailParams struct {
	To       string
	Host     string
	Port     string
	Username string
	Password string
	From     string
	FromName string
	HeloHost string
	LogoURL  string
}

// SendTestEmail 使用表单参数向指定收件人真实发送一封测试邮件（密码留空或含掩码时沿用已保存密钥）。
func (s *EmailService) SendTestEmail(params TestEmailParams) error {
	toAddr := sanitizeHeaderToken(params.To)
	if toAddr == "" {
		return errors.New("请填写测试收件邮箱")
	}
	if _, err := mail.ParseAddress(toAddr); err != nil {
		return errors.New("测试收件邮箱格式无效")
	}

	smtpCfg := s.getSMTPConfig()
	if v := sanitizeHeaderToken(params.Host); v != "" {
		smtpCfg.Host = v
	}
	if v := sanitizeHeaderToken(params.Port); v != "" {
		smtpCfg.Port = v
	}
	if smtpCfg.Port == "" {
		smtpCfg.Port = "587"
	}
	if v := sanitizeHeaderToken(params.Username); v != "" {
		smtpCfg.Username = v
	}
	trimmedPass := strings.TrimSpace(params.Password)
	if trimmedPass != "" && !strings.Contains(trimmedPass, "*") {
		smtpCfg.Password = trimmedPass
	}
	if v := sanitizeHeaderToken(params.From); v != "" {
		smtpCfg.From = v
	}
	if v := sanitizeHeaderToken(params.FromName); v != "" {
		smtpCfg.FromName = v
	}
	if v := sanitizeHeaderToken(params.HeloHost); v != "" {
		lowerHelo := strings.ToLower(v)
		if lowerHelo == "localhost" || lowerHelo == "localhost.localdomain" || lowerHelo == "127.0.0.1" || lowerHelo == "::1" {
			return errors.New("SMTP EHLO 主机名不能为 localhost 或本地回环地址")
		}
		smtpCfg.HeloHost = v
	}

	logoURL := sanitizeHeaderToken(params.LogoURL)
	if logoURL != "" {
		u, err := url.Parse(logoURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return errors.New("邮件 Logo 地址必须是合法的 http/https URL")
		}
	}

	if smtpCfg.Host == "" {
		return errors.New("请先填写 SMTP 服务器地址")
	}
	if smtpCfg.Username == "" {
		return errors.New("请先填写 SMTP 认证账号")
	}
	if smtpCfg.Password == "" {
		return errors.New("请先填写 SMTP 密码或授权码")
	}
	if smtpCfg.From == "" {
		return errors.New("请先填写发件人邮箱地址")
	}

	body := "这是一封来自 SSO 后台系统设置的 SMTP 连通性测试邮件。\n如果您能正常收到此邮件，说明当前的服务器地址、端口、加密协议及发件人身份配置均已正确生效。"
	msg, envelopeFrom, envelopeTo, ehloHost, err := s.buildNotificationEmailMessageWithLogo(smtpCfg, toAddr, "SMTP 连通性测试邮件", body, logoURL, time.Now())
	if err != nil {
		return fmt.Errorf("构造测试邮件失败: %w", err)
	}

	auth := smtp.PlainAuth("", smtpCfg.Username, smtpCfg.Password, smtpCfg.Host)
	addr := net.JoinHostPort(smtpCfg.Host, smtpCfg.Port)
	if err := s.sendSMTPMail(addr, auth, envelopeFrom, []string{envelopeTo}, msg, smtpCfg.Host, smtpCfg.Port, ehloHost); err != nil {
		return fmt.Errorf("SMTP 测试发送失败: %w", err)
	}
	return nil
}

// sendSMTPMail 统一处理 465 隐式 SSL/TLS 与 587/25 STARTTLS 建连，
// 显式使用合法服务域名发送 EHLO（禁止回落至 localhost）并设置连接超时。
func (s *EmailService) sendSMTPMail(addr string, a smtp.Auth, envelopeFrom string, to []string, msg []byte, host, port, ehloHost string) error {
	if !isUsablePublicDomain(ehloHost) {
		ehloHost = DefaultMailSiteDomain
	}

	var tlsCfg *tls.Config
	if s.tlsConfigOverride != nil {
		tlsCfg = s.tlsConfigOverride.Clone()
		if tlsCfg.ServerName == "" {
			tlsCfg.ServerName = host
		}
	} else {
		tlsCfg = &tls.Config{
			InsecureSkipVerify: false,
			ServerName:         host,
			MinVersion:         tls.VersionTLS12,
		}
	}

	dialer := &net.Dialer{Timeout: 15 * time.Second}
	var conn net.Conn
	var err error
	if port == "465" {
		conn, err = tls.DialWithDialer(dialer, "tcp", addr, tlsCfg)
		if err != nil {
			return fmt.Errorf("tls dial: %w", err)
		}
	} else {
		conn, err = dialer.Dial("tcp", addr)
		if err != nil {
			return fmt.Errorf("tcp dial: %w", err)
		}
	}
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))

	c, err := smtp.NewClient(conn, host)
	if err != nil {
		_ = conn.Close()
		return fmt.Errorf("smtp new client: %w", err)
	}
	defer c.Close()

	// 显式声明服务域名 EHLO，杜绝 net/smtp 默认发送 EHLO localhost
	if err = c.Hello(ehloHost); err != nil {
		return fmt.Errorf("smtp ehlo (%s): %w", ehloHost, err)
	}

	if port != "465" {
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err = c.StartTLS(tlsCfg); err != nil {
				return fmt.Errorf("smtp starttls: %w", err)
			}
		}
	}

	if a != nil {
		if ok, _ := c.Extension("AUTH"); ok {
			if err = c.Auth(a); err != nil {
				return fmt.Errorf("smtp auth: %w", err)
			}
		}
	}
	if err = c.Mail(envelopeFrom); err != nil {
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
	if _, err = w.Write(msg); err != nil {
		return fmt.Errorf("smtp write msg: %w", err)
	}
	if err = w.Close(); err != nil {
		return fmt.Errorf("smtp close data: %w", err)
	}
	_ = c.Quit()
	return nil
}
