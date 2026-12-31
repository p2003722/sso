package middleware

import (
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// trustedProxies 保存可信反向代理的 CIDR 白名单。
// 仅当 TCP 直连对端（RemoteAddr）命中白名单时，才采信受信任的源 IP 头 / X-Forwarded-For / X-Real-IP；
// 否则一律使用 RemoteAddr，防止攻击者伪造头绕过 IP 限流与审计定位。
var (
	trustedMu        sync.RWMutex
	trustedProxies   []*net.IPNet
	trustedIPHeaders []string
	trustedProxyHops int
)

// SetTrustedIPHeaders 设置受信任的专用真实客户端 IP 请求头列表（按优先级从高到低）。
// 例如 CDN 开启边缘强制覆写后的 "Ali-Real-Client-IP"、"CF-Connecting-IP"。
// 仅当 TCP 直连对端命中 TRUSTED_PROXIES 时才会读取这些头。
func SetTrustedIPHeaders(headers []string) {
	seen := make(map[string]struct{}, len(headers))
	normalized := make([]string, 0, len(headers))
	for _, h := range headers {
		h = strings.TrimSpace(h)
		if h == "" {
			continue
		}
		key := http.CanonicalHeaderKey(h)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		normalized = append(normalized, key)
	}
	trustedMu.Lock()
	trustedIPHeaders = normalized
	trustedMu.Unlock()
}

// SetTrustedProxyHops 设置剥离已知可信代理后，还需从 X-Forwarded-For 右侧额外跳过的动态代理跳数。
// 适用于回源 IP 池不固定且位于源站边界之前的 CDN/边缘节点（如设置 1 表示跳过最右侧 1 跳动态回源 IP）。
// 负数会被规范化为 0。
func SetTrustedProxyHops(hops int) {
	if hops < 0 {
		hops = 0
	}
	trustedMu.Lock()
	trustedProxyHops = hops
	trustedMu.Unlock()
}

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

// normalizeIP 清洗 IP 字符串：去空白、剥离端口，并将 IPv4-mapped IPv6（如 ::ffff:127.0.0.1）
// 归一化为标准 IPv4 字符串，确保 CIDR 白名单比对准确。
func normalizeIP(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	} else if idx := strings.LastIndexByte(s, ':'); idx != -1 && !strings.Contains(s, "]") && strings.Count(s, ":") == 1 {
		// 兼容未加方括号的 IPv4:port 形式
		s = s[:idx]
	}
	s = strings.Trim(s, "[]")
	if ip := net.ParseIP(s); ip != nil {
		if ip4 := ip.To4(); ip4 != nil {
			return ip4.String()
		}
		return ip.String()
	}
	return s
}

// remoteIP 从 RemoteAddr 中剥离端口并规范化，返回纯 IP 字符串。
func remoteIP(r *http.Request) string {
	return normalizeIP(r.RemoteAddr)
}

// IsTrustedProxy 判断直连 TCP 对端是否为配置中的可信反向代理。
func IsTrustedProxy(r *http.Request) bool {
	if r == nil {
		return false
	}
	return isTrustedProxy(remoteIP(r))
}

// isTrustedProxy 判断直连对端是否为可信代理。
func isTrustedProxy(ipStr string) bool {
	ip := net.ParseIP(normalizeIP(ipStr))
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
//   - 直连对端是可信代理：
//     1. 优先按配置顺序读取受信任的专用真实 IP 请求头（需为合法 IP 且非可信代理）；
//     2. 否则解析 X-Forwarded-For，过滤非法项后从最右向左剥离可信代理，
//        若配置了 TRUSTED_PROXY_HOPS 且剩余链条足够长，再额外向左跳过对应跳数（并跳过碰巧命中的可信代理）；
//     3. 无有效 XFF 时回落到 X-Real-IP（需为合法 IP 且非可信代理）；
//     4. 仍无则兜底返回 RemoteAddr。
func ClientIP(r *http.Request) string {
	remote := remoteIP(r)
	if !isTrustedProxy(remote) {
		return remote
	}

	trustedMu.RLock()
	headers := trustedIPHeaders
	hops := trustedProxyHops
	trustedMu.RUnlock()

	for _, h := range headers {
		candidate := normalizeIP(r.Header.Get(h))
		if candidate != "" && net.ParseIP(candidate) != nil && !isTrustedProxy(candidate) {
			return candidate
		}
	}

	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		chain := make([]string, 0, len(parts))
		for _, p := range parts {
			candidate := normalizeIP(p)
			if candidate == "" || net.ParseIP(candidate) == nil {
				continue
			}
			chain = append(chain, candidate)
		}

		end := len(chain) - 1
		for end >= 0 && isTrustedProxy(chain[end]) {
			end--
		}
		if end >= 0 {
			if hops > 0 && end-hops >= 0 {
				target := end - hops
				for target >= 0 && isTrustedProxy(chain[target]) {
					target--
				}
				if target >= 0 {
					return chain[target]
				}
			}
			return chain[end]
		}
	}
	if xri := normalizeIP(r.Header.Get("X-Real-IP")); xri != "" && net.ParseIP(xri) != nil && !isTrustedProxy(xri) {
		return xri
	}
	return remote
}
