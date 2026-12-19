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

func resetTrustedProxyConfig() {
	SetTrustedProxies(nil)
	SetTrustedIPHeaders(nil)
	SetTrustedProxyHops(0)
}

func TestClientIP_TrustedProxyHopsStripsDynamicCDN(t *testing.T) {
	SetTrustedProxies([]string{"10.0.0.0/8", "127.0.0.1/32"})
	SetTrustedProxyHops(1)
	defer resetTrustedProxyConfig()

	r := newReq("10.0.0.2:443", map[string]string{
		"X-Forwarded-For": "203.0.113.10, 198.51.100.27",
	})
	if got := ClientIP(r); got != "203.0.113.10" {
		t.Fatalf("应跳过 1 层动态 CDN 回源节点并提取真实客户端 IP，得到 %q", got)
	}
}

func TestClientIP_TrustedProxyHopsResistsXFFSpoofing(t *testing.T) {
	SetTrustedProxies([]string{"10.0.0.0/8"})
	SetTrustedProxyHops(1)
	defer resetTrustedProxyConfig()

	spoofed := newReq("10.0.0.2:8080", map[string]string{
		"X-Forwarded-For": "192.0.2.1, 203.0.113.10, 198.51.100.37",
	})
	if got := ClientIP(spoofed); got != "203.0.113.10" {
		t.Fatalf("应忽略客户端伪造的 XFF 前缀，得到 %q", got)
	}

	garbage := newReq("10.0.0.2:8080", map[string]string{
		"X-Forwarded-For": "garbage, 203.0.113.10, 198.51.100.37",
	})
	if got := ClientIP(garbage); got != "203.0.113.10" {
		t.Fatalf("应过滤非法 XFF 条目并准确提取真实客户端 IP，得到 %q", got)
	}
}

func TestClientIP_TrustedProxyHopsPreservesDirectInternalTraffic(t *testing.T) {
	SetTrustedProxies([]string{"10.0.0.0/8"})
	SetTrustedProxyHops(1)
	defer resetTrustedProxyConfig()

	r := newReq("10.0.0.2:8080", map[string]string{
		"X-Forwarded-For": "192.168.1.50",
	})
	if got := ClientIP(r); got != "192.168.1.50" {
		t.Fatalf("未经过 CDN 且 XFF 链长不足跳过时应保底返回单跳客户端 IP，得到 %q", got)
	}
}

func TestClientIP_TrustedProxyHopsWithMultiLayerInternalProxies(t *testing.T) {
	SetTrustedProxies([]string{"127.0.0.1/32", "10.0.0.0/8"})
	SetTrustedProxyHops(1)
	defer resetTrustedProxyConfig()

	r := newReq("127.0.0.1:8080", map[string]string{
		"X-Forwarded-For": "203.0.113.10, 198.51.100.27, 10.0.0.2",
	})
	if got := ClientIP(r); got != "203.0.113.10" {
		t.Fatalf("应先剥离可信代理再跳过 1 跳动态 CDN，得到 %q", got)
	}
}

func TestClientIP_TrustedIPHeadersPriorityAndFallback(t *testing.T) {
	SetTrustedProxies([]string{"10.0.0.0/8", "127.0.0.1/32"})
	SetTrustedIPHeaders([]string{"Ali-Real-Client-IP", "CF-Connecting-IP"})
	SetTrustedProxyHops(1)
	defer resetTrustedProxyConfig()

	// 1. 可信代理携带专用真实 IP 头时优先采用
	r1 := newReq("10.0.0.2:8080", map[string]string{
		"Ali-Real-Client-IP": "203.0.113.20",
		"CF-Connecting-IP":   "192.0.2.99",
		"X-Forwarded-For":    "192.0.2.1, 198.51.100.27",
	})
	if got := ClientIP(r1); got != "203.0.113.20" {
		t.Fatalf("可信代理应优先采信高优先级专用真实 IP 头，得到 %q", got)
	}

	// 2. 专用头缺失时回落到 XFF（仍遵循 hops 剥离）
	r2 := newReq("10.0.0.2:8080", map[string]string{
		"X-Forwarded-For": "203.0.113.21, 198.51.100.27",
	})
	if got := ClientIP(r2); got != "203.0.113.21" {
		t.Fatalf("无专用头时应回落到 XFF 并按跳数剥离，得到 %q", got)
	}

	// 3. 专用头内容非合法 IP 时应跳过并回落到 XFF
	r3 := newReq("10.0.0.2:8080", map[string]string{
		"Ali-Real-Client-IP": "not-an-ip",
		"X-Forwarded-For":    "203.0.113.22, 198.51.100.27",
	})
	if got := ClientIP(r3); got != "203.0.113.22" {
		t.Fatalf("专用头为非法 IP 时应跳过并回落到 XFF，得到 %q", got)
	}

	// 4. 非可信 RemoteAddr 携带伪造专用头时必须忽略
	r4 := newReq("203.0.113.50:54321", map[string]string{
		"Ali-Real-Client-IP": "192.0.2.88",
		"CF-Connecting-IP":   "192.0.2.89",
	})
	if got := ClientIP(r4); got != "203.0.113.50" {
		t.Fatalf("非可信直连来源必须忽略伪造专用真实 IP 头，得到 %q", got)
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
