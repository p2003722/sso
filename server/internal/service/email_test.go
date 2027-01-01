package service

import (
	"bufio"
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"io"
	"math/big"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func assertRFCCompliantEML(t *testing.T, raw []byte, expectFromName, expectFromAddr, expectDomain, expectSubjectSubstr string, expectBodySubstrs []string) {
	t.Helper()

	// 1. 严格禁止裸 8-bit 字节与超长未折行文本
	for i, b := range raw {
		if b >= 128 {
			t.Fatalf("原始 .eml 在字节偏移 %d 处检测到裸 8-bit 字节: 0x%02x", i, b)
		}
	}
	lines := strings.Split(string(raw), "\r\n")
	for idx, line := range lines {
		if len(line) > 998 {
			t.Fatalf("第 %d 行超出 RFC 5322 单行 998 字节上限: len=%d", idx+1, len(line))
		}
	}

	// 2. 使用 net/mail 解析顶层邮件头
	parsed, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("解析 .eml 失败: %v", err)
	}

	rawFrom := parsed.Header.Get("From")
	if expectFromName != "" && !strings.Contains(rawFrom, expectFromAddr) {
		t.Fatalf("From 头缺少邮箱地址 %q: %q", expectFromAddr, rawFrom)
	}
	if !isPureASCII(expectFromName) && !strings.Contains(strings.ToUpper(rawFrom), "=?UTF-8?B?") {
		t.Fatalf("中文 From 显示名必须经 RFC 2047 Base64 编码，实际: %q", rawFrom)
	}
	fromAddr, err := mail.ParseAddress(rawFrom)
	if err != nil {
		t.Fatalf("解析 From 地址失败 (%q): %v", rawFrom, err)
	}
	if fromAddr.Name != expectFromName || fromAddr.Address != expectFromAddr {
		t.Fatalf("From 解码不符: 期望 %q <%s>，实际 %q <%s>", expectFromName, expectFromAddr, fromAddr.Name, fromAddr.Address)
	}

	rawSubject := parsed.Header.Get("Subject")
	if !strings.Contains(rawSubject, "=?UTF-8?") {
		t.Fatalf("中文 Subject 必须经 RFC 2047 编码，实际: %q", rawSubject)
	}
	decodedSubject, err := (&mime.WordDecoder{}).DecodeHeader(rawSubject)
	if err != nil {
		t.Fatalf("解码 Subject 失败 (%q): %v", rawSubject, err)
	}
	if !strings.Contains(decodedSubject, expectSubjectSubstr) {
		t.Fatalf("Subject 期望包含 %q，实际 %q", expectSubjectSubstr, decodedSubject)
	}

	if got := parsed.Header.Get("MIME-Version"); got != "1.0" {
		t.Fatalf("MIME-Version 期望 1.0，实际 %q", got)
	}
	if _, err := parsed.Header.Date(); err != nil {
		t.Fatalf("Date 头缺失或非 RFC 5322 格式 (%q): %v", parsed.Header.Get("Date"), err)
	}
	msgID := parsed.Header.Get("Message-ID")
	if !strings.HasPrefix(msgID, "<") || !strings.HasSuffix(msgID, "@"+expectDomain+">") {
		t.Fatalf("Message-ID 格式或域名不符，期望 <...@%s>，实际 %q", expectDomain, msgID)
	}
	if got := parsed.Header.Get("Auto-Submitted"); got != "auto-generated" {
		t.Fatalf("Auto-Submitted 期望 auto-generated，实际 %q", got)
	}

	// 3. 校验 multipart/alternative 结构与双分片 Content-Transfer-Encoding
	mediaType, params, err := mime.ParseMediaType(parsed.Header.Get("Content-Type"))
	if err != nil {
		t.Fatalf("解析顶层 Content-Type 失败: %v", err)
	}
	if mediaType != "multipart/alternative" || params["boundary"] == "" {
		t.Fatalf("顶层 Content-Type 期望 multipart/alternative 且带 boundary，实际 %q params=%v", mediaType, params)
	}

	mr := multipart.NewReader(parsed.Body, params["boundary"])
	type partInfo struct {
		mediaType string
		charset   string
		cte       string
		decoded   string
	}
	var parts []partInfo
	for {
		p, err := mr.NextRawPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("读取 multipart 分片失败: %v", err)
		}
		pmt, pparams, err := mime.ParseMediaType(p.Header.Get("Content-Type"))
		if err != nil {
			t.Fatalf("解析分片 Content-Type 失败: %v", err)
		}
		cte := strings.ToLower(p.Header.Get("Content-Transfer-Encoding"))
		if cte != "quoted-printable" {
			t.Fatalf("分片 %s 期望 Content-Transfer-Encoding: quoted-printable，实际 %q", pmt, cte)
		}
		decodedBytes, err := io.ReadAll(quotedprintable.NewReader(p))
		if err != nil {
			t.Fatalf("quoted-printable 解码分片 %s 失败: %v", pmt, err)
		}
		parts = append(parts, partInfo{
			mediaType: pmt,
			charset:   strings.ToLower(pparams["charset"]),
			cte:       cte,
			decoded:   string(decodedBytes),
		})
	}

	if len(parts) != 2 {
		t.Fatalf("期望严格包含 2 个分片（text/plain 与 text/html），实际 %d 个", len(parts))
	}
	if parts[0].mediaType != "text/plain" || parts[0].charset != "utf-8" {
		t.Fatalf("第 1 个分片期望 text/plain; charset=UTF-8，实际 %s; charset=%s", parts[0].mediaType, parts[0].charset)
	}
	if parts[1].mediaType != "text/html" || parts[1].charset != "utf-8" {
		t.Fatalf("第 2 个分片期望 text/html; charset=UTF-8，实际 %s; charset=%s", parts[1].mediaType, parts[1].charset)
	}

	for _, kw := range expectBodySubstrs {
		if !strings.Contains(parts[0].decoded, kw) {
			t.Fatalf("text/plain 分片缺少关键字 %q\n内容：\n%s", kw, parts[0].decoded)
		}
		if !strings.Contains(parts[1].decoded, kw) {
			t.Fatalf("text/html 分片缺少关键字 %q\n内容：\n%s", kw, parts[1].decoded)
		}
	}

	// 检查 HTML 精简度、官方 Logo 与安全性（无脚本、无旧版左竖线 AI 提示框）
	htmlLower := strings.ToLower(parts[1].decoded)
	if len(parts[1].decoded) > 6000 {
		t.Fatalf("HTML 分片过于冗余，当前字节数 %d", len(parts[1].decoded))
	}
	if strings.Contains(htmlLower, "<script") {
		t.Fatalf("HTML 分片严禁包含脚本标签")
	}
	if !strings.Contains(parts[1].decoded, "https://sso.example.com/custom/logo.jpg") {
		t.Fatalf("HTML 分片缺少官方 Logo 图片地址")
	}
	if strings.Contains(htmlLower, "border-left:3px") {
		t.Fatalf("HTML 分片不应再包含旧版左竖线提示框样式")
	}
	if !strings.Contains(htmlLower, "color-scheme") || !strings.Contains(htmlLower, "mso-hide:all") {
		t.Fatalf("HTML 分片缺少深色模式声明或隐藏 Preheader 摘要")
	}
}

func TestBuildVerificationEmail_EMLRFCCompliance(t *testing.T) {
	svc := NewEmailService(nil, config.SMTPConfig{})
	svc.SetDefaultFrontendURL("https://sso.example.com")
	fixedNow := time.Date(2026, 12, 27, 23, 45, 0, 0, time.FixedZone("CST", 8*3600))

	cfg := config.SMTPConfig{
		Host:     "smtp.example.com",
		Port:     "465",
		Username: "sso@example.com",
		From:     "sso@example.com",
	}

	// 1. 默认两步安全验证验证码邮件
	raw, envFrom, envTo, ehloHost, err := svc.BuildVerificationEmailMessage(cfg, "user@outlook.com", "839204", "2fa_email", fixedNow)
	if err != nil {
		t.Fatalf("构造验证码邮件失败: %v", err)
	}
	if envFrom != "sso@example.com" || envTo != "user@outlook.com" {
		t.Fatalf("信封地址错误: from=%q to=%q", envFrom, envTo)
	}
	if ehloHost != "sso.example.com" {
		t.Fatalf("EHLO 主机名期望 sso.example.com，实际 %q", ehloHost)
	}
	assertRFCCompliantEML(t, raw, DefaultMailBrandName, "sso@example.com", "example.com", "两步安全验证", []string{
		DefaultMailBrandName,
		"sso.example.com",
		"两步安全验证",
		"839204",
		"user@outlook.com",
		"2026-12-27 23:45 (UTC+8)",
		"10 分钟",
		"忽略本邮件",
	})
	t.Logf("生成验证码 .eml 长度: %d 字节，EHLO=%s\n--- .eml 样例 ---\n%s", len(raw), ehloHost, string(raw))

	// 2. 自定义 SMTP_FROM_NAME 与 SMTP_HELO_HOST，且验证邮箱登录场景
	customCfg := config.SMTPConfig{
		Host:     "smtp.example.com",
		Port:     "465",
		Username: "sso@example.com",
		From:     "sso@example.com",
		FromName: "Example SSO",
		HeloHost: "mail.example.com",
	}
	raw2, _, _, ehlo2, err := svc.BuildVerificationEmailMessage(customCfg, "user@outlook.com", "104592", "email_login", fixedNow)
	if err != nil {
		t.Fatalf("构造自定义品牌邮件失败: %v", err)
	}
	if ehlo2 != "mail.example.com" {
		t.Fatalf("自定义 EHLO 主机名期望 mail.example.com，实际 %q", ehlo2)
	}
	assertRFCCompliantEML(t, raw2, "Example SSO", "sso@example.com", "example.com", "邮箱登录验证", []string{
		"Example SSO",
		"sso.example.com",
		"邮箱登录验证",
		"104592",
	})

	// 3. 已带显示名的 From 字符串
	namedFromCfg := config.SMTPConfig{
		Host:     "smtp.example.com",
		Port:     "465",
		Username: "sso@example.com",
		From:     "\"Example Auth\" <sso@example.com>",
	}
	raw3, envFrom3, _, _, err := svc.BuildVerificationEmailMessage(namedFromCfg, "user@outlook.com", "667788", "reset_email", fixedNow)
	if err != nil {
		t.Fatalf("构造带英文显示名邮件失败: %v", err)
	}
	if envFrom3 != "sso@example.com" {
		t.Fatalf("信封发件地址应剥离显示名，实际 %q", envFrom3)
	}
	parsed3, err := mail.ReadMessage(bytes.NewReader(raw3))
	if err != nil {
		t.Fatalf("解析 raw3 失败: %v", err)
	}
	addr3, err := mail.ParseAddress(parsed3.Header.Get("From"))
	if err != nil || addr3.Name != "Example Auth" || addr3.Address != "sso@example.com" {
		t.Fatalf("英文显示名 From 解析异常: addr=%v err=%v", addr3, err)
	}

	// 4. 密码重置邮件与通用通知邮件同样合规
	resetRaw, _, _, _, err := svc.BuildPasswordResetEmailMessage(cfg, "user@outlook.com", "https://sso.example.com/auth/reset-password?token=abc123", fixedNow)
	if err != nil {
		t.Fatalf("构造密码重置邮件失败: %v", err)
	}
	assertRFCCompliantEML(t, resetRaw, DefaultMailBrandName, "sso@example.com", "example.com", "重置账号密码", []string{
		DefaultMailBrandName,
		"sso.example.com",
		"user@outlook.com",
		"2026-12-27 23:45 (UTC+8)",
		"https://sso.example.com/auth/reset-password?token=abc123",
		"30 分钟",
	})

	notifyRaw, _, _, _, err := svc.BuildNotificationEmailMessage(cfg, "user@outlook.com", "【安全确认】测试应用 请求代您操作", "确认码：556677\n15 分钟内有效", fixedNow)
	if err != nil {
		t.Fatalf("构造通知邮件失败: %v", err)
	}
	assertRFCCompliantEML(t, notifyRaw, DefaultMailBrandName, "sso@example.com", "example.com", "安全确认", []string{
		DefaultMailBrandName,
		"sso.example.com",
		"user@outlook.com",
		"2026-12-27 23:45 (UTC+8)",
		"556677",
	})

	// 5. 高危注销确认邮件需渲染克制暗红冷静期警示
	cancelRaw, _, _, _, err := svc.BuildVerificationEmailMessage(cfg, "user@outlook.com", "918273", "email_cancel", fixedNow)
	if err != nil {
		t.Fatalf("构造注销确认邮件失败: %v", err)
	}
	assertRFCCompliantEML(t, cancelRaw, DefaultMailBrandName, "sso@example.com", "example.com", "账号注销确认", []string{
		DefaultMailBrandName,
		"sso.example.com",
		"账号注销确认",
		"918273",
		"user@outlook.com",
		"2026-12-27 23:45 (UTC+8)",
		"10 分钟",
		"忽略本邮件",
	})
	cancelParsed, err := mail.ReadMessage(bytes.NewReader(cancelRaw))
	if err != nil {
		t.Fatalf("解析 cancelRaw 失败: %v", err)
	}
	_, cancelParams, _ := mime.ParseMediaType(cancelParsed.Header.Get("Content-Type"))
	cancelMR := multipart.NewReader(cancelParsed.Body, cancelParams["boundary"])
	_, _ = cancelMR.NextRawPart() // 跳过 text/plain
	cancelHTMLPart, err := cancelMR.NextRawPart()
	if err != nil {
		t.Fatalf("读取注销邮件 HTML 分片失败: %v", err)
	}
	cancelHTMLBytes, err := io.ReadAll(quotedprintable.NewReader(cancelHTMLPart))
	if err != nil {
		t.Fatalf("解码注销邮件 HTML 分片失败: %v", err)
	}
	cancelHTML := string(cancelHTMLBytes)
	if !strings.Contains(cancelHTML, "#b3261e") || !strings.Contains(cancelHTML, "24 小时注销冷静期") {
		t.Fatalf("注销确认邮件缺少暗红警示色 #b3261e 或「24 小时注销冷静期」提示")
	}
}

func makeSelfSignedTLSCert(t *testing.T, dnsName string) (tls.Certificate, *x509.CertPool) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("生成测试 ECDSA 密钥失败: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: dnsName},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     []string{dnsName},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("签发自签测试证书失败: %v", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("解析自签证书失败: %v", err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	return tls.Certificate{
		Certificate: [][]byte{der},
		PrivateKey:  priv,
	}, pool
}

func startMockSMTPServer(t *testing.T, tlsCert *tls.Certificate) (addr string, getCaptured func() (cmds []string, data []byte)) {
	t.Helper()
	var ln net.Listener
	var err error
	if tlsCert != nil {
		ln, err = tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{*tlsCert}})
	} else {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	}
	if err != nil {
		t.Fatalf("启动 Mock SMTP 服务失败: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	var mu sync.Mutex
	var cmds []string
	var dataBuf bytes.Buffer
	done := make(chan struct{})

	go func() {
		defer close(done)
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()

		bw := bufio.NewWriter(conn)
		br := bufio.NewReader(conn)
		writeLine := func(s string) {
			_, _ = bw.WriteString(s + "\r\n")
			_ = bw.Flush()
		}
		writeLine("220 mock.example.com ESMTP Ready")

		inData := false
		for {
			line, err := br.ReadString('\n')
			if err != nil {
				return
			}
			if inData {
				if line == ".\r\n" || line == ".\n" {
					inData = false
					writeLine("250 2.0.0 Ok: queued")
					continue
				}
				mu.Lock()
				if strings.HasPrefix(line, "..") {
					line = line[1:]
				}
				dataBuf.WriteString(line)
				mu.Unlock()
				continue
			}

			trimmed := strings.TrimRight(line, "\r\n")
			mu.Lock()
			cmds = append(cmds, trimmed)
			mu.Unlock()
			upper := strings.ToUpper(trimmed)

			switch {
			case strings.HasPrefix(upper, "EHLO "):
				writeLine("250-mock.example.com")
				writeLine("250-AUTH PLAIN")
				writeLine("250 OK")
			case strings.HasPrefix(upper, "AUTH PLAIN"):
				writeLine("235 2.7.0 Authentication successful")
			case strings.HasPrefix(upper, "MAIL FROM:"):
				writeLine("250 2.1.0 Ok")
			case strings.HasPrefix(upper, "RCPT TO:"):
				writeLine("250 2.1.5 Ok")
			case upper == "DATA":
				inData = true
				writeLine("354 End data with <CR><LF>.<CR><LF>")
			case upper == "QUIT":
				writeLine("221 2.0.0 Bye")
				return
			default:
				writeLine("250 Ok")
			}
		}
	}()

	return ln.Addr().String(), func() ([]string, []byte) {
		select {
		case <-done:
		case <-time.After(3 * time.Second):
		}
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), cmds...), append([]byte(nil), dataBuf.Bytes()...)
	}
}

func TestSendSMTPMail_ImplicitTLS465AndPlain_NoLocalhostEHLO(t *testing.T) {
	// 1. 隐式 TLS（465 语义）握手验证
	cert, pool := makeSelfSignedTLSCert(t, "smtp.example.com")
	tlsAddr, getTLS := startMockSMTPServer(t, &cert)

	svc := NewEmailService(nil, config.SMTPConfig{
		Host:     "smtp.example.com",
		Port:     "465",
		Username: "sso@example.com",
		Password: "secret",
		From:     "sso@example.com",
	})
	svc.SetDefaultFrontendURL("https://sso.example.com")
	svc.tlsConfigOverride = &tls.Config{
		RootCAs:    pool,
		ServerName: "smtp.example.com",
		MinVersion: tls.VersionTLS12,
	}

	msg, envFrom, envTo, ehloHost, err := svc.BuildVerificationEmailMessage(svc.smtp, "test@outlook.com", "246810", "2fa_email", time.Now())
	if err != nil {
		t.Fatalf("构造测试邮件失败: %v", err)
	}
	if err := svc.sendSMTPMail(tlsAddr, nil, envFrom, []string{envTo}, msg, "smtp.example.com", "465", ehloHost); err != nil {
		t.Fatalf("隐式 TLS 发送失败: %v", err)
	}
	cmds, data := getTLS()
	if len(cmds) == 0 || cmds[0] != "EHLO sso.example.com" {
		t.Fatalf("465 TLS 首条命令期望 EHLO sso.example.com，实际 cmds=%v", cmds)
	}
	for _, cmd := range cmds {
		if strings.Contains(strings.ToLower(cmd), "localhost") {
			t.Fatalf("SMTP 握手严禁出现 localhost: %v", cmds)
		}
	}
	if !containsCmd(cmds, "MAIL FROM:<sso@example.com>") || !containsCmd(cmds, "RCPT TO:<test@outlook.com>") {
		t.Fatalf("信封命令不符合预期: %v", cmds)
	}
	assertRFCCompliantEML(t, data, DefaultMailBrandName, "sso@example.com", "example.com", "两步安全验证", []string{"246810", "sso.example.com"})

	// 2. 非 465 普通路径（587 语义，同样不得发 EHLO localhost）
	plainAddr, getPlain := startMockSMTPServer(t, nil)
	if err := svc.sendSMTPMail(plainAddr, nil, envFrom, []string{envTo}, msg, "smtp.example.com", "587", ehloHost); err != nil {
		t.Fatalf("587 路径发送失败: %v", err)
	}
	plainCmds, _ := getPlain()
	if len(plainCmds) == 0 || plainCmds[0] != "EHLO sso.example.com" {
		t.Fatalf("587 首条命令期望 EHLO sso.example.com，实际 cmds=%v", plainCmds)
	}

	// 3. 当调用方误传 localhost 作为 ehloHost 时，底层必须兜底纠正为非 localhost 域名
	guardAddr, getGuard := startMockSMTPServer(t, nil)
	if err := svc.sendSMTPMail(guardAddr, nil, envFrom, []string{envTo}, msg, "smtp.example.com", "587", "localhost"); err != nil {
		t.Fatalf("兜底 EHLO 测试发送失败: %v", err)
	}
	guardCmds, _ := getGuard()
	if len(guardCmds) == 0 || guardCmds[0] != "EHLO "+DefaultMailSiteDomain {
		t.Fatalf("localhost 兜底期望 EHLO %s，实际 cmds=%v", DefaultMailSiteDomain, guardCmds)
	}
}

func containsCmd(cmds []string, target string) bool {
	for _, c := range cmds {
		if strings.EqualFold(c, target) {
			return true
		}
	}
	return false
}

func setupEmailTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	dbFile := filepath.Join(t.TempDir(), "email_test.db")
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

func TestEmailRejectsUnconfiguredSMTP(t *testing.T) {
	db := setupEmailTestDB(t)
	svc := NewEmailService(db, config.SMTPConfig{})

	if svc.IsConfigured() {
		t.Fatal("未配置 SMTP 时期望 IsConfigured() 为 false")
	}
	if err := svc.SendVerificationCode("user@example.com", "email_bind"); err != ErrEmailNotConfigured {
		t.Fatalf("SendVerificationCode 期望 ErrEmailNotConfigured，实际: %v", err)
	}
	if err := svc.SendRawEmail("user@example.com", "测试", "内容"); err != ErrEmailNotConfigured {
		t.Fatalf("SendRawEmail 期望 ErrEmailNotConfigured，实际: %v", err)
	}
	if err := svc.SendPasswordResetEmail("user@example.com", "tok_123", "https://sso.example.com"); err != ErrEmailNotConfigured {
		t.Fatalf("SendPasswordResetEmail 期望 ErrEmailNotConfigured，实际: %v", err)
	}

	// 数据库显式关闭邮件通道时同样拦截
	db.Create(&database.SystemSetting{Key: "email_provider", Value: "none"})
	svcWithEnv := NewEmailService(db, config.SMTPConfig{Host: "smtp.example.com", Port: "465", Username: "u", Password: "p"})
	if err := svcWithEnv.SendVerificationCode("user@example.com", "email_bind"); err != ErrEmailNotConfigured {
		t.Fatalf("email_provider=none 时期望 ErrEmailNotConfigured，实际: %v", err)
	}

	var count int64
	db.Model(&database.VerificationCode{}).Count(&count)
	if count != 0 {
		t.Fatalf("未配置 SMTP 时期望不写入验证码记录，实际写入 %d 条", count)
	}
}

func TestEmailSendVerificationCodeRollbackOnSMTPError(t *testing.T) {
	db := setupEmailTestDB(t)

	// 申请一个立即关闭的本地端口，确保拨号稳定失败
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("申请临时端口失败: %v", err)
	}
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	_ = ln.Close()

	svc := NewEmailService(db, config.SMTPConfig{
		Host:     "127.0.0.1",
		Port:     port,
		Username: "sso@example.com",
		Password: "secret",
		From:     "sso@example.com",
	})

	if err := svc.SendVerificationCode("invalid-email", "email_bind"); err != ErrInvalidEmailTarget {
		t.Fatalf("非法邮箱期望返回 ErrInvalidEmailTarget，实际: %v", err)
	}

	if err := svc.SendVerificationCode("user@example.com", "email_bind"); err == nil {
		t.Fatal("SMTP 不可达时期望返回错误")
	}

	var count int64
	db.Model(&database.VerificationCode{}).Count(&count)
	if count != 0 {
		t.Fatalf("SMTP 发送失败后应回滚验证码记录，实际残留 %d 条", count)
	}
}
