package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func newReq(remoteAddr string, headers map[string]string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.RemoteAddr = remoteAddr
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	return r
}

func TestClientIP_UntrustedProxyIgnoresHeaders(t *testing.T) {
	SetTrustedProxies(nil) // 不信任任何代理
	r := newReq("203.0.113.50:54321", map[string]string{
		"X-Real-IP":       "8.8.8.8",
		"X-Forwarded-For": "1.2.3.4, 5.6.7.8",
	})
	if got := ClientIP(r); got != "203.0.113.50" {
		t.Fatalf("非可信代理来源应使用 RemoteAddr，得到 %q", got)
	}
}

func TestClientIP_TrustedProxyUsesXFFRightmostUntrusted(t *testing.T) {
	SetTrustedProxies([]string{"10.0.0.0/8", "127.0.0.1"})
	defer SetTrustedProxies(nil)

	r := newReq("10.0.0.1:80", map[string]string{
		"X-Forwarded-For": "203.0.113.7, 10.0.0.9",
	})
	if got := ClientIP(r); got != "203.0.113.7" {
		t.Fatalf("应从 XFF 右侧剥离可信代理取真实客户端，得到 %q", got)
	}
}

func TestClientIP_TrustedProxyFallbackXRealIP(t *testing.T) {
	SetTrustedProxies([]string{"127.0.0.1/32"})
	defer SetTrustedProxies(nil)

	r := newReq("127.0.0.1:9999", map[string]string{
		"X-Real-IP": "203.0.113.9",
	})
	if got := ClientIP(r); got != "203.0.113.9" {
		t.Fatalf("无 XFF 时应回落 X-Real-IP，得到 %q", got)
	}
}

func TestClientIP_IPv6RemoteAddr(t *testing.T) {
	SetTrustedProxies(nil)
	r := newReq("[2001:db8::1]:443", nil)
	if got := ClientIP(r); got != "2001:db8::1" {
		t.Fatalf("IPv6 RemoteAddr 剥离端口错误，得到 %q", got)
	}
}

func TestClientIP_IPv4MappedIPv6TrustedProxy(t *testing.T) {
	SetTrustedProxies([]string{"127.0.0.1/32", "10.0.10.1/32", "172.31.0.2/32"})
	defer SetTrustedProxies(nil)

	r := newReq("[::ffff:127.0.0.1]:54321", map[string]string{
		"X-Forwarded-For": "203.0.113.88, 10.0.10.1, ::ffff:172.31.0.2",
	})
	if got := ClientIP(r); got != "203.0.113.88" {
		t.Fatalf("IPv4-mapped IPv6 可信代理应剥离并识别真实客户端 IP，得到 %q", got)
	}
}

func TestClientIP_TrustedProxyIgnoresTrustedXRealIP(t *testing.T) {
	SetTrustedProxies([]string{"127.0.0.1/32", "10.0.10.1/32"})
	defer SetTrustedProxies(nil)

	r := newReq("127.0.0.1:8080", map[string]string{
		"X-Real-IP": "10.0.10.1",
	})
	if got := ClientIP(r); got != "127.0.0.1" {
		t.Fatalf("X-Real-IP 若本身为可信代理不应被误当成客户端源 IP，得到 %q", got)
	}
}

func TestRateLimiter_SlidingWindowBlocksBurst(t *testing.T) {
	SetTrustedProxies(nil)
	rl := NewRateLimiter(func() int { return 5 }, time.Minute)

	h := rl.Limit(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	pass, blocked := 0, 0
	for i := 0; i < 10; i++ {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, newReq("198.51.100.1:1000", nil))
		if rec.Code == http.StatusTooManyRequests {
			blocked++
		} else {
			pass++
		}
	}
	if pass != 5 || blocked != 5 {
		t.Fatalf("限流窗口内应放行 5 拦截 5，实际 pass=%d blocked=%d", pass, blocked)
	}
}
