package service

import (
	"bytes"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"html"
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
	// DefaultMailBrandName 默认发件品牌名（避免泛化的「SSO 用户中心」文案触发反垃圾策略）。
	DefaultMailBrandName = "蒜香飞行矮堇瓜"
	// DefaultMailSiteDomain 默认可核验服务域名兜底值。
	DefaultMailSiteDomain = "sso.pengyg.top"
)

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
	if name := sanitizeHeaderToken(smtpCfg.FromName); name != "" {
		return name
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
		senderDomain = "pengyg.top"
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

// describeVerificationScene 按验证码业务类型返回清晰的中文场景名称与说明。
func describeVerificationScene(codeType string) (sceneTitle string, actionDesc string) {
	switch strings.TrimSpace(codeType) {
	case "email_login":
		return "邮箱登录验证", "使用邮箱验证码登录账号"
	case "2fa_email":
		return "两步安全验证", "完成账号登录或敏感操作的两步安全验证"
	case "email_register_verify":
		return "注册邮箱验证", "验证新注册账号所绑定的电子邮箱"
	case "email_verify":
		return "绑定安全邮箱", "绑定或更新账号的安全电子邮箱"
	case "email_bind_2fa":
		return "启用两步验证", "绑定安全邮箱并开启两步验证保护"
	case "reset_email":
		return "重置账号密码", "核验身份以重置账号登录密码"
	case "email_cancel":
		return "账号注销确认", "核验身份以确认账号注销申请"
	default:
		return "账号安全验证", "完成当前账号的安全身份核验"
	}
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

// renderEnterpriseEmailHTML 渲染统一的大厂事务安全邮件信纸（纯 table 布局 + 零外部图片，兼容 Outlook Word 引擎）。
func renderEnterpriseEmailHTML(pageTitle, brandName, siteDomain, contentHTML string) string {
	escTitle := html.EscapeString(pageTitle)
	escBrand := html.EscapeString(brandName)
	escDomain := html.EscapeString(siteDomain)
	return fmt.Sprintf(
		`<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>%s</title></head>`+
			`<body style="margin:0;padding:0;background-color:#f6f8fc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;color:#1f2937;">`+
			`<table role="presentation" width="100%%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f6f8fc;margin:0;padding:32px 16px;">`+
			`<tr><td align="center">`+
			`<table role="presentation" width="100%%" cellspacing="0" cellpadding="0" border="0" style="max-width:520px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:16px;">`+
			`<tr><td style="padding:32px 32px 28px;">`+
			`<table role="presentation" width="100%%" cellspacing="0" cellpadding="0" border="0" style="padding-bottom:20px;border-bottom:1px solid #eef2f6;">`+
			`<tr>`+
			`<td align="left" valign="middle"><table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>`+
			`<td width="30" height="30" align="center" valign="middle" style="width:30px;height:30px;border-radius:8px;background-color:#0b57d0;color:#ffffff;font-size:14px;font-weight:700;line-height:30px;">S</td>`+
			`<td style="padding-left:10px;font-size:16px;font-weight:600;color:#0f172a;line-height:1.2;">%s</td>`+
			`</tr></table></td>`+
			`<td align="right" valign="middle"><span style="display:inline-block;padding:3px 10px;background-color:#f1f5f9;border-radius:999px;font-size:12px;color:#475569;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;">%s</span></td>`+
			`</tr></table>`+
			`%s`+
			`<p style="margin:22px 0 0;padding-top:16px;border-top:1px solid #eef2f6;font-size:12px;line-height:1.6;color:#64748b;">此邮件由 %s (%s) 系统自动发送，请勿直接回复。</p>`+
			`</td></tr></table>`+
			`</td></tr></table>`+
			`</body></html>`,
		escTitle,
		escBrand, escDomain,
		contentHTML,
		escBrand, escDomain,
	)
}

func renderSecuritySummaryHTML(rows []struct {
	label string
	value string
}) string {
	var b strings.Builder
	b.WriteString(`<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 18px;background-color:#fcfdff;border-top:1px solid #eef2f6;border-bottom:1px solid #eef2f6;font-size:13px;line-height:1.6;">`)
	for i, row := range rows {
		padTop := "5px"
		padBot := "5px"
		if i == 0 {
			padTop = "11px"
		}
		if i == len(rows)-1 {
			padBot = "11px"
		}
		fmt.Fprintf(
			&b,
			`<tr><td width="76" valign="top" style="padding:%s 8px %s 2px;color:#64748b;white-space:nowrap;">%s</td><td valign="top" style="padding:%s 2px %s 0;color:#0f172a;font-weight:500;word-break:break-all;">%s</td></tr>`,
			padTop, padBot, html.EscapeString(row.label),
			padTop, padBot, html.EscapeString(row.value),
		)
	}
	b.WriteString(`</table>`)
	return b.String()
}

// BuildVerificationEmailMessage 构造验证码邮件原始 .eml 报文、信封发/收件地址及 EHLO 主机名。
func (s *EmailService) BuildVerificationEmailMessage(smtpCfg config.SMTPConfig, to, code, codeType string, now time.Time) (msg []byte, envelopeFrom, envelopeTo, ehloHost string, err error) {
	brandName := s.resolveBrandName(smtpCfg)
	fromHeader, envelopeFrom, senderDomain, err := resolveSenderIdentity(smtpCfg.From, brandName)
	if err != nil {
		return nil, "", "", "", err
	}
	siteDomain := s.resolveSiteDomain(smtpCfg, envelopeFrom)
	ehloHost = s.resolveHeloHost(smtpCfg, envelopeFrom)
	sceneTitle, actionDesc := describeVerificationScene(codeType)
	targetEmail := extractPlainRecipientEmail(to)
	requestTime := formatRequestTimeCST(now)

	subject := fmt.Sprintf("%s - %s验证码", brandName, sceneTitle)
	plainBody := fmt.Sprintf(
		"%s (%s)\n\n"+
			"%s\n\n"+
			"您好，\n\n"+
			"我们收到了您在 %s (%s) 发起的「%s」请求（用于%s）。\n"+
			"您的 6 位一次性安全验证码为：\n\n"+
			"%s\n\n"+
			"该验证码 10 分钟内有效，请勿向任何人泄露或转发。\n\n"+
			"请求摘要：\n"+
			"- 操作场景：%s（%s）\n"+
			"- 目标账号：%s\n"+
			"- 请求时间：%s\n"+
			"- 服务域名：%s\n\n"+
			"工作人员绝不会主动向您索取验证码。如果您本人并未发起此操作，请直接忽略本邮件；在验证完成前，您的账号不会发生任何变更。\n\n"+
			"---\n"+
			"此邮件由 %s (%s) 系统自动发送，请勿直接回复。\n",
		brandName, siteDomain,
		sceneTitle,
		brandName, siteDomain, sceneTitle, actionDesc,
		code,
		sceneTitle, actionDesc,
		targetEmail,
		requestTime,
		siteDomain,
		brandName, siteDomain,
	)

	summaryHTML := renderSecuritySummaryHTML([]struct {
		label string
		value string
	}{
		{"操作场景", fmt.Sprintf("%s（%s）", sceneTitle, actionDesc)},
		{"目标账号", targetEmail},
		{"请求时间", requestTime},
		{"服务域名", siteDomain},
	})
	contentHTML := fmt.Sprintf(
		`<h1 style="margin:24px 0 10px;font-size:21px;font-weight:600;color:#0f172a;line-height:1.35;">%s</h1>`+
			`<p style="margin:0 0 20px;font-size:14.5px;line-height:1.7;color:#334155;">您好，我们收到了您在 %s (%s) 发起的「<strong>%s</strong>」请求，用于%s。请使用下方一次性安全验证码完成核验：</p>`+
			`<div style="margin:0 0 22px;padding:22px 20px;background-color:#f8fafc;border:1px solid #dbe4f0;border-radius:12px;text-align:center;">`+
			`<p style="margin:0 0 8px;font-size:12px;font-weight:500;color:#64748b;">一次性安全验证码</p>`+
			`<p style="margin:0;padding-left:10px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace;font-size:34px;font-weight:700;letter-spacing:10px;color:#0b57d0;line-height:1.25;">%s</p>`+
			`<p style="margin:10px 0 0;font-size:12px;color:#64748b;">10 分钟内有效 &middot; 请勿向任何人透露</p>`+
			`</div>`+
			`%s`+
			`<p style="margin:0;font-size:13px;line-height:1.65;color:#64748b;">工作人员绝不会主动向您索取验证码。如非本人操作，请直接忽略本邮件；在验证完成前，您的账号不会发生任何变更。</p>`,
		html.EscapeString(sceneTitle),
		html.EscapeString(brandName), html.EscapeString(siteDomain), html.EscapeString(sceneTitle), html.EscapeString(actionDesc),
		html.EscapeString(code),
		summaryHTML,
	)
	htmlBody := renderEnterpriseEmailHTML(subject, brandName, siteDomain, contentHTML)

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
	ehloHost = s.resolveHeloHost(smtpCfg, envelopeFrom)
	targetEmail := extractPlainRecipientEmail(to)
	requestTime := formatRequestTimeCST(now)

	subject := fmt.Sprintf("%s - 重置账号密码", brandName)
	plainBody := fmt.Sprintf(
		"%s (%s)\n\n"+
			"重置账号密码\n\n"+
			"您好，\n\n"+
			"我们收到了您在 %s (%s) 发起的重置账号密码请求。请在浏览器中打开以下链接完成密码重置：\n\n"+
			"%s\n\n"+
			"该链接将在 30 分钟后失效，且仅可使用一次。请勿将此链接转发给他人。\n\n"+
			"请求摘要：\n"+
			"- 目标账号：%s\n"+
			"- 请求时间：%s\n"+
			"- 服务域名：%s\n\n"+
			"如果您本人并未请求重置密码，请直接忽略本邮件，您的当前密码仍保持不变。\n\n"+
			"---\n"+
			"此邮件由 %s (%s) 系统自动发送，请勿直接回复。\n",
		brandName, siteDomain,
		brandName, siteDomain,
		resetLink,
		targetEmail,
		requestTime,
		siteDomain,
		brandName, siteDomain,
	)

	summaryHTML := renderSecuritySummaryHTML([]struct {
		label string
		value string
	}{
		{"操作场景", "重置账号密码"},
		{"目标账号", targetEmail},
		{"请求时间", requestTime},
		{"服务域名", siteDomain},
	})
	escLink := html.EscapeString(resetLink)
	contentHTML := fmt.Sprintf(
		`<h1 style="margin:24px 0 10px;font-size:21px;font-weight:600;color:#0f172a;line-height:1.35;">重置账号密码</h1>`+
			`<p style="margin:0 0 22px;font-size:14.5px;line-height:1.7;color:#334155;">您好，我们收到了您在 %s (%s) 发起的重置账号密码请求。请点击下方按钮设置新的登录密码：</p>`+
			`<p style="margin:0 0 22px;text-align:center;"><a href="%s" style="display:inline-block;padding:12px 28px;background-color:#0b57d0;color:#ffffff;text-decoration:none;border-radius:999px;font-size:14.5px;font-weight:500;">立即重置密码</a></p>`+
			`<p style="margin:0 0 18px;font-size:13px;line-height:1.65;color:#475569;word-break:break-all;">若按钮无法点击，请复制以下链接到浏览器打开：<br><a href="%s" style="color:#0b57d0;">%s</a></p>`+
			`%s`+
			`<p style="margin:0;font-size:13px;line-height:1.65;color:#64748b;">该链接将在 <strong>30 分钟</strong> 后失效，且仅可使用一次。如非本人操作，请直接忽略本邮件，您的当前密码仍保持不变。</p>`,
		html.EscapeString(brandName), html.EscapeString(siteDomain),
		escLink,
		escLink, escLink,
		summaryHTML,
	)
	htmlBody := renderEnterpriseEmailHTML(subject, brandName, siteDomain, contentHTML)

	msg, envelopeTo, err = composeMultipartAlternativeMessage(fromHeader, senderDomain, to, subject, plainBody, htmlBody, now)
	if err != nil {
		return nil, "", "", "", err
	}
	return msg, envelopeFrom, envelopeTo, ehloHost, nil
}

// BuildNotificationEmailMessage 构造通用系统通知邮件原始 .eml 报文（multipart/alternative）。
func (s *EmailService) BuildNotificationEmailMessage(smtpCfg config.SMTPConfig, to, subject, body string, now time.Time) (msg []byte, envelopeFrom, envelopeTo, ehloHost string, err error) {
	brandName := s.resolveBrandName(smtpCfg)
	fromHeader, envelopeFrom, senderDomain, err := resolveSenderIdentity(smtpCfg.From, brandName)
	if err != nil {
		return nil, "", "", "", err
	}
	siteDomain := s.resolveSiteDomain(smtpCfg, envelopeFrom)
	ehloHost = s.resolveHeloHost(smtpCfg, envelopeFrom)
	targetEmail := extractPlainRecipientEmail(to)
	requestTime := formatRequestTimeCST(now)

	cleanSubject := sanitizeHeaderToken(subject)
	trimmedBody := strings.TrimSpace(body)
	plainBody := fmt.Sprintf(
		"%s (%s)\n\n%s\n\n请求摘要：\n- 目标账号：%s\n- 通知时间：%s\n- 服务域名：%s\n\n---\n此邮件由 %s (%s) 系统自动发送，请勿直接回复。\n",
		brandName, siteDomain,
		trimmedBody,
		targetEmail, requestTime, siteDomain,
		brandName, siteDomain,
	)

	summaryHTML := renderSecuritySummaryHTML([]struct {
		label string
		value string
	}{
		{"目标账号", targetEmail},
		{"通知时间", requestTime},
		{"服务域名", siteDomain},
	})
	escBody := strings.ReplaceAll(html.EscapeString(trimmedBody), "\n", "<br>")
	contentHTML := fmt.Sprintf(
		`<h1 style="margin:24px 0 12px;font-size:20px;font-weight:600;color:#0f172a;line-height:1.35;">%s</h1>`+
			`<div style="margin:0 0 20px;padding:16px 18px;background-color:#f8fafc;border:1px solid #dbe4f0;border-radius:12px;font-size:14.5px;line-height:1.7;color:#334155;">%s</div>`+
			`%s`,
		html.EscapeString(cleanSubject),
		escBody,
		summaryHTML,
	)
	htmlBody := renderEnterpriseEmailHTML(cleanSubject, brandName, siteDomain, contentHTML)

	msg, envelopeTo, err = composeMultipartAlternativeMessage(fromHeader, senderDomain, to, cleanSubject, plainBody, htmlBody, now)
	if err != nil {
		return nil, "", "", "", err
	}
	return msg, envelopeFrom, envelopeTo, ehloHost, nil
}

func (s *EmailService) sendEmail(to, code, codeType string) error {
	smtpCfg := s.getSMTPConfig()
	if smtpCfg.Host == "" || smtpCfg.Username == "" {
		// SMTP not configured; log the code instead of failing
		fmt.Printf("[EMAIL] Verification code for %s (%s): %s\n", to, codeType, code)
		return nil
	}

	msg, envelopeFrom, envelopeTo, ehloHost, err := s.BuildVerificationEmailMessage(smtpCfg, to, code, codeType, time.Now())
	if err != nil {
		return fmt.Errorf("build verification email: %w", err)
	}

	auth := smtp.PlainAuth("", smtpCfg.Username, smtpCfg.Password, smtpCfg.Host)
	addr := net.JoinHostPort(smtpCfg.Host, smtpCfg.Port)

	if err := s.sendSMTPMail(addr, auth, envelopeFrom, []string{envelopeTo}, msg, smtpCfg.Host, smtpCfg.Port, ehloHost); err != nil {
		return fmt.Errorf("smtp send: %w", err)
	}

	return nil
}

// SendRawEmail 发送系统通知邮件（自定义主题与正文，自动封装为合规 multipart/alternative）。
// 供 Agent 委托确认等无固定模板的场景使用；SMTP 未配置时降级为日志输出。
func (s *EmailService) SendRawEmail(to, subject, body string) error {
	smtpCfg := s.getSMTPConfig()
	if smtpCfg.Host == "" || smtpCfg.Username == "" {
		fmt.Printf("[EMAIL] Raw mail to %s | subject=%s\n%s\n", to, subject, body)
		return nil
	}

	msg, envelopeFrom, envelopeTo, ehloHost, err := s.BuildNotificationEmailMessage(smtpCfg, to, subject, body, time.Now())
	if err != nil {
		return fmt.Errorf("build raw email: %w", err)
	}

	auth := smtp.PlainAuth("", smtpCfg.Username, smtpCfg.Password, smtpCfg.Host)
	addr := net.JoinHostPort(smtpCfg.Host, smtpCfg.Port)
	if err := s.sendSMTPMail(addr, auth, envelopeFrom, []string{envelopeTo}, msg, smtpCfg.Host, smtpCfg.Port, ehloHost); err != nil {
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
	resetLink := strings.TrimRight(frontendURL, "/") + "/auth/reset-password?token=" + resetToken
	smtpCfg := s.getSMTPConfig()

	if smtpCfg.Host == "" || smtpCfg.Username == "" {
		fmt.Printf("[EMAIL] Password reset link for %s: %s\n", email, resetLink)
		return nil
	}

	msg, envelopeFrom, envelopeTo, ehloHost, err := s.BuildPasswordResetEmailMessage(smtpCfg, email, resetLink, time.Now())
	if err != nil {
		return fmt.Errorf("build reset email: %w", err)
	}

	auth := smtp.PlainAuth("", smtpCfg.Username, smtpCfg.Password, smtpCfg.Host)
	addr := net.JoinHostPort(smtpCfg.Host, smtpCfg.Port)

	if err := s.sendSMTPMail(addr, auth, envelopeFrom, []string{envelopeTo}, msg, smtpCfg.Host, smtpCfg.Port, ehloHost); err != nil {
		return fmt.Errorf("smtp send reset email: %w", err)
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
