package handler

import (
	"bufio"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"sso-server/internal/config"
	"sso-server/internal/service"

	"gorm.io/gorm"
)

// newMockSMTPConfig 在本地回环启动一个最小化 SMTP 服务，供发码单测验证真实发送链路。
func newMockSMTPConfig(t *testing.T) config.SMTPConfig {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("启动本地 mock SMTP 失败: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				rw := bufio.NewReadWriter(bufio.NewReader(c), bufio.NewWriter(c))
				_, _ = rw.WriteString("220 mock.local ESMTP\r\n")
				_ = rw.Flush()
				inData := false
				for {
					line, err := rw.ReadString('\n')
					if err != nil {
						return
					}
					if inData {
						if line == ".\r\n" || line == ".\n" {
							inData = false
							_, _ = rw.WriteString("250 OK\r\n")
							_ = rw.Flush()
						}
						continue
					}
					upper := strings.ToUpper(strings.TrimSpace(line))
					switch {
					case strings.HasPrefix(upper, "EHLO") || strings.HasPrefix(upper, "HELO"):
						_, _ = rw.WriteString("250 mock.local\r\n")
					case strings.HasPrefix(upper, "MAIL FROM"), strings.HasPrefix(upper, "RCPT TO"):
						_, _ = rw.WriteString("250 OK\r\n")
					case upper == "DATA":
						inData = true
						_, _ = rw.WriteString("354 End data with <CR><LF>.<CR><LF>\r\n")
					case upper == "QUIT":
						_, _ = rw.WriteString("221 Bye\r\n")
						_ = rw.Flush()
						return
					default:
						_, _ = rw.WriteString("250 OK\r\n")
					}
					_ = rw.Flush()
				}
			}(conn)
		}
	}()

	_, port, _ := net.SplitHostPort(ln.Addr().String())
	return config.SMTPConfig{
		Host:     "127.0.0.1",
		Port:     port,
		Username: "sso@example.com",
		Password: "mock-password",
		From:     "sso@example.com",
	}
}

// newMockSMSService 构造指向本地 httptest 阿里云短信 mock 网关的 SMSService。
func newMockSMSService(t *testing.T, db *gorm.DB) *service.SMSService {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"Code":"OK","Message":"OK","RequestId":"mock-req-id"}`))
	}))
	t.Cleanup(srv.Close)

	svc := service.NewSMSService(db, config.SMSConfig{
		Provider:      service.SMSProviderAliyunSMS,
		AccessKey:     "mock-ak",
		AccessSecret:  "mock-sk",
		SignName:      "MockSign",
		TemplateCode:  "SMS_MOCK_01",
		ExpireMinutes: 5,
	})
	svc.SetEndpoints(srv.URL, srv.URL)
	return svc
}
