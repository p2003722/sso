package netutil

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"time"
)

// defaultFallbackDNSServers 是系统 DNS 返回不可达的 RFC 2544 Fake-IP（198.18.0.0/15）时
// 使用的公共 DNS 回退节点（纯 Go UDP/TCP 解析器，绕过宿主机旁路由 Fake-IP 映射）。
var defaultFallbackDNSServers = []string{
	"223.5.5.5:53",
	"119.29.29.29:53",
}

const (
	fakeIPProbeTimeout = 900 * time.Millisecond
	normalDialTimeout  = 8 * time.Second
	dnsLookupTimeout   = 2 * time.Second
)

// IsBenchmarkFakeIP 判断 IP 是否落入 RFC 2544 基准保留段 / 常见透明代理 Fake-IP 段 198.18.0.0/15。
func IsBenchmarkFakeIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	ip4 := ip.To4()
	if ip4 == nil {
		return false
	}
	return ip4[0] == 198 && (ip4[1] == 18 || ip4[1] == 19)
}

func lookupPublicIPs(ctx context.Context, host string, dnsServers []string) ([]net.IPAddr, error) {
	var lastErr error
	for _, server := range dnsServers {
		resolver := &net.Resolver{
			PreferGo: true,
			Dial: func(dialCtx context.Context, network, _ string) (net.Conn, error) {
				d := net.Dialer{Timeout: dnsLookupTimeout}
				return d.DialContext(dialCtx, network, server)
			},
		}
		lookupCtx, cancel := context.WithTimeout(ctx, dnsLookupTimeout)
		addrs, err := resolver.LookupIPAddr(lookupCtx, host)
		cancel()
		if err != nil {
			lastErr = err
			continue
		}
		var realAddrs []net.IPAddr
		for _, a := range addrs {
			if !IsBenchmarkFakeIP(a.IP) {
				realAddrs = append(realAddrs, a)
			}
		}
		if len(realAddrs) > 0 {
			return realAddrs, nil
		}
		lastErr = fmt.Errorf("DNS %s 未返回 %s 的有效公网 IP", server, host)
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("无法解析 %s 的真实公网 IP", host)
	}
	return nil, lastErr
}

func dialCandidateAddrs(ctx context.Context, addrs []net.IPAddr, port string, perAddrTimeout time.Duration) (net.Conn, error) {
	dialer := &net.Dialer{
		Timeout:   perAddrTimeout,
		KeepAlive: 30 * time.Second,
	}
	var lastErr error
	for _, ipAddr := range addrs {
		target := net.JoinHostPort(ipAddr.IP.String(), port)
		conn, err := dialer.DialContext(ctx, "tcp", target)
		if err == nil {
			return conn, nil
		}
		lastErr = err
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("无可用目标地址（端口 %s）", port)
	}
	return nil, lastErr
}

// NewResilientHTTPClient 构建具备 Fake-IP 死锁自动回退能力的 HTTP 客户端：
// 1. 普通真实公网 IP 零额外延迟直连；
// 2. 当系统 DNS 返回 198.18.0.0/15 Fake-IP 时，先以 900ms 快速试连（兼容透明代理网关环境）；
// 3. 若试连失败，自动通过公共 DNS 查询真实公网 IP 并建立连接。
func NewResilientHTTPClient(timeout time.Duration) *http.Client {
	if timeout <= 0 {
		timeout = 12 * time.Second
	}
	var baseTransport *http.Transport
	if dt, ok := http.DefaultTransport.(*http.Transport); ok {
		baseTransport = dt.Clone()
	} else {
		baseTransport = &http.Transport{}
	}

	baseTransport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			d := &net.Dialer{Timeout: normalDialTimeout, KeepAlive: 30 * time.Second}
			return d.DialContext(ctx, network, addr)
		}

		// 若调用方传入字面量 IP，Fake-IP 采用短超时快速失败，其余正常拨号
		if literalIP := net.ParseIP(host); literalIP != nil {
			to := normalDialTimeout
			if IsBenchmarkFakeIP(literalIP) {
				to = fakeIPProbeTimeout
			}
			d := &net.Dialer{Timeout: to, KeepAlive: 30 * time.Second}
			return d.DialContext(ctx, network, addr)
		}

		addrs, lookupErr := net.DefaultResolver.LookupIPAddr(ctx, host)
		if lookupErr != nil {
			// 系统 DNS 异常时兜底公共 DNS
			realAddrs, fbErr := lookupPublicIPs(ctx, host, defaultFallbackDNSServers)
			if fbErr != nil {
				return nil, lookupErr
			}
			return dialCandidateAddrs(ctx, realAddrs, port, normalDialTimeout)
		}

		var realAddrs []net.IPAddr
		var fakeAddrs []net.IPAddr
		for _, a := range addrs {
			if IsBenchmarkFakeIP(a.IP) {
				fakeAddrs = append(fakeAddrs, a)
			} else {
				realAddrs = append(realAddrs, a)
			}
		}

		// 存在真实 IP 时直接按系统顺序拨号（零额外开销）
		if len(realAddrs) > 0 {
			return dialCandidateAddrs(ctx, realAddrs, port, normalDialTimeout)
		}

		// 仅返回 198.18.0.0/15 Fake-IP：先短超时试连一次，失败即切公共 DNS 真实 IP
		if len(fakeAddrs) > 0 {
			conn, fakeErr := dialCandidateAddrs(ctx, fakeAddrs[:1], port, fakeIPProbeTimeout)
			if fakeErr == nil {
				return conn, nil
			}
			publicAddrs, pubErr := lookupPublicIPs(ctx, host, defaultFallbackDNSServers)
			if pubErr != nil {
				return nil, fmt.Errorf("Fake-IP 拨号失败（%v）且公共 DNS 回退失败（%w）", fakeErr, pubErr)
			}
			return dialCandidateAddrs(ctx, publicAddrs, port, normalDialTimeout)
		}

		return nil, fmt.Errorf("未解析到 %s 的有效地址", host)
	}

	return &http.Client{
		Transport: baseTransport,
		Timeout:   timeout,
	}
}
