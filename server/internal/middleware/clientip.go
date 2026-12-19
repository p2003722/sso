package middleware

import (
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// trustedProxies 保存可信反向代理的 CIDR 白名单。
// 仅当 TCP 直连对端（RemoteAddr）命中白名单时，才采信 X-Real-IP / X-Forwarded-For；
// 否则一律使用 RemoteAddr，防止攻击者伪造头绕过 IP 限流与审计定位。
var (
	trustedMu      sync.RWMutex
	trustedProxies []*net.IPNet
)

// SetTrustedProxies 解析并设置可信代理 CIDR 列表（如 "127.0.0.1/32,10.0.0.0/8"）。
// 非法条目会被忽略；空列表表示不信任任何代理头。应在进程启动时调用一次。
func SetTrustedProxies(cidrs []string) {
	parsed := make([]*net.IPNet, 0, len(cidrs))
	for _, c := range cidrs {
		c = strings.TrimSpace(c)
		if c == "" {
			continue
		}
		// 支持裸 IP 简写（自动补 /32 或 /128）
		if !strings.Contains(c, "/") {
			if ip := net.ParseIP(c); ip != nil {
				bits := 32
				if ip.To4() == nil {
					bits = 128
				}
				c = ip.String() + "/" + strconv.Itoa(bits)
			}
		}
		_, ipnet, err := net.ParseCIDR(c)
		if err != nil {
			continue
		}
		parsed = append(parsed, ipnet)
	}
	trustedMu.Lock()
	trustedProxies = parsed
	trustedMu.Unlock()
}

// remoteIP 从 RemoteAddr 中剥离端口，返回纯 IP 字符串。
func remoteIP(r *http.Request) string {
	addr := r.RemoteAddr
	if host, _, err := net.SplitHostPort(addr); err == nil {
		return host
	}
	// 兼容 IPv6 裸地址（无端口）
	if idx := strings.LastIndexByte(addr, ':'); idx != -1 && !strings.Contains(addr, "]") {
		return addr[:idx]
	}
	return addr
}

// isTrustedProxy 判断直连对端是否为可信代理。
func isTrustedProxy(ipStr string) bool {
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return false
	}
	trustedMu.RLock()
	defer trustedMu.RUnlock()
	for _, n := range trustedProxies {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

// ClientIP 返回请求的真实客户端 IP。
//
// 安全策略：
//   - 直连对端不是可信代理 → 只用 RemoteAddr（忽略一切转发头）。
//   - 直连对端是可信代理 → 从 X-Forwarded-For 最右向左剥离可信代理，取第一个不可信 IP；
//     无 XFF 时回落到 X-Real-IP；仍无则使用 RemoteAddr。
func ClientIP(r *http.Request) string {
	remote := remoteIP(r)
	if !isTrustedProxy(remote) {
		return remote
	}

	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		for i := len(parts) - 1; i >= 0; i-- {
			candidate := strings.TrimSpace(parts[i])
			if candidate == "" {
				continue
			}
			if !isTrustedProxy(candidate) {
				return candidate
			}
		}
	}
	if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
		return xri
	}
	return remote
}
