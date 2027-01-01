package service

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
)

// multiLevelPublicSuffixes 记录常见双级公共后缀，防止管理员或脚本误配 *.com.cn / *.github.io 等过宽泛域名回调。
var multiLevelPublicSuffixes = map[string]struct{}{
	"com.cn":        {},
	"net.cn":        {},
	"org.cn":        {},
	"gov.cn":        {},
	"edu.cn":        {},
	"ac.cn":         {},
	"co.uk":         {},
	"org.uk":        {},
	"ac.uk":         {},
	"co.jp":         {},
	"ne.jp":         {},
	"or.jp":         {},
	"com.hk":        {},
	"edu.hk":        {},
	"org.hk":        {},
	"com.tw":        {},
	"org.tw":        {},
	"com.au":        {},
	"net.au":        {},
	"org.au":        {},
	"co.kr":         {},
	"com.sg":        {},
	"com.my":        {},
	"co.nz":         {},
	"com.br":        {},
	"github.io":     {},
	"gitlab.io":     {},
	"pages.dev":     {},
	"workers.dev":   {},
	"vercel.app":    {},
	"netlify.app":   {},
	"herokuapp.com": {},
}

// IsWildcardRedirectPattern 判断回调地址模板是否包含通配符 *。
func IsWildcardRedirectPattern(raw string) bool {
	return strings.Contains(raw, "*")
}

func hasControlOrSpace(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c <= 0x20 || c == 0x7f {
			return true
		}
	}
	return false
}

func isValidDNSLabel(label string) bool {
	if len(label) == 0 || len(label) > 63 {
		return false
	}
	if label[0] == '-' || label[len(label)-1] == '-' {
		return false
	}
	for i := 0; i < len(label); i++ {
		c := label[i]
		isLower := c >= 'a' && c <= 'z'
		isDigit := c >= '0' && c <= '9'
		if !isLower && !isDigit && c != '-' {
			return false
		}
	}
	return true
}

func hasDotDotPathSegment(u *url.URL) bool {
	for _, p := range []string{u.Path, u.RawPath} {
		if p == "" {
			continue
		}
		for _, seg := range strings.Split(p, "/") {
			if seg == ".." {
				return true
			}
		}
	}
	return false
}

// parseWildcardRedirectPattern 解析并校验 http(s)://*.<base-domain>[:port][/path][?query] 形式的泛域名回调模板。
func parseWildcardRedirectPattern(raw string) (parsed *url.URL, baseDomain string, err error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || hasControlOrSpace(trimmed) || strings.Contains(trimmed, `\`) {
		return nil, "", fmt.Errorf("非法的泛域名回调地址: %s", raw)
	}

	lower := strings.ToLower(trimmed)
	var prefixLen int
	switch {
	case strings.HasPrefix(lower, "https://*."):
		prefixLen = len("https://*.")
	case strings.HasPrefix(lower, "http://*."):
		prefixLen = len("http://*.")
	default:
		return nil, "", fmt.Errorf("泛域名回调地址仅支持 http://*. 或 https://*. 子域前缀: %s", raw)
	}

	rest := trimmed[prefixLen:]
	// 整个 URL 中只允许子域前缀处出现一次 *
	if strings.Contains(rest, "*") {
		return nil, "", fmt.Errorf("泛域名回调地址仅允许子域前缀包含一个通配符 '*': %s", raw)
	}

	synthetic := trimmed[:prefixLen-2] + "wildcard-check." + rest
	u, err := url.Parse(synthetic)
	if err != nil || u.Host == "" || u.User != nil || u.Fragment != "" {
		return nil, "", fmt.Errorf("泛域名回调地址格式非法: %s", raw)
	}

	// synthetic = scheme://wildcard-check.<baseDomain>...
	host := strings.ToLower(u.Hostname())
	if !strings.HasPrefix(host, "wildcard-check.") {
		return nil, "", fmt.Errorf("泛域名回调地址基础域名非法: %s", raw)
	}
	baseDomain = strings.TrimPrefix(host, "wildcard-check.")
	if baseDomain == "" || baseDomain == "localhost" || len(baseDomain) > 253 {
		return nil, "", fmt.Errorf("泛域名回调地址基础域名非法: %s", raw)
	}
	if net.ParseIP(baseDomain) != nil {
		return nil, "", fmt.Errorf("泛域名回调地址不支持 IP 地址: %s", raw)
	}

	labels := strings.Split(baseDomain, ".")
	if len(labels) < 2 {
		return nil, "", fmt.Errorf("泛域名回调地址禁止通配顶级域名: %s", raw)
	}
	for _, lb := range labels {
		if !isValidDNSLabel(lb) {
			return nil, "", fmt.Errorf("泛域名回调地址基础域名包含非法标签: %s", raw)
		}
	}
	lastTwo := labels[len(labels)-2] + "." + labels[len(labels)-1]
	if _, isPublic := multiLevelPublicSuffixes[lastTwo]; isPublic && len(labels) < 3 {
		return nil, "", fmt.Errorf("泛域名回调地址禁止通配公共后缀域名: %s", raw)
	}

	return u, baseDomain, nil
}

// ValidateRegisteredRedirectURI 校验单条待注册的回调地址（allowWildcard 控制是否允许泛域名）。
func ValidateRegisteredRedirectURI(raw string, allowWildcard bool) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || hasControlOrSpace(trimmed) || strings.Contains(trimmed, `\`) {
		return fmt.Errorf("非法的回调地址: %s", raw)
	}

	if IsWildcardRedirectPattern(trimmed) {
		if !allowWildcard {
			return errors.New("动态注册客户端不允许使用泛域名回调地址")
		}
		_, _, err := parseWildcardRedirectPattern(trimmed)
		return err
	}

	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme == "" || u.User != nil || u.Fragment != "" {
		return fmt.Errorf("非法的回调地址: %s", raw)
	}
	scheme := strings.ToLower(u.Scheme)
	switch scheme {
	case "javascript", "data", "vbscript", "file", "blob", "about":
		return fmt.Errorf("禁止注册危险伪协议回调地址: %s", raw)
	}
	if (scheme == "http" || scheme == "https") && u.Host == "" {
		return fmt.Errorf("非法的回调地址: %s", raw)
	}
	return nil
}

// ValidateRegisteredRedirectURIs 规范化并校验应用回调地址列表（去空、去重）。
func ValidateRegisteredRedirectURIs(uris []string, allowWildcard bool) ([]string, error) {
	seen := make(map[string]struct{}, len(uris))
	cleaned := make([]string, 0, len(uris))
	for _, raw := range uris {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		if err := ValidateRegisteredRedirectURI(trimmed, allowWildcard); err != nil {
			return nil, err
		}
		if _, ok := seen[trimmed]; !ok {
			seen[trimmed] = struct{}{}
			cleaned = append(cleaned, trimmed)
		}
	}
	if len(cleaned) == 0 {
		return nil, errors.New("必须填写至少一个回调地址 (Redirect URI)")
	}
	return cleaned, nil
}

func matchesWildcardHost(reqHostname, baseDomain string) bool {
	host := strings.ToLower(reqHostname)
	if host == "" || len(host) > 253 {
		return false
	}
	suffix := "." + baseDomain
	if !strings.HasSuffix(host, suffix) {
		return false
	}
	sub := strings.TrimSuffix(host, suffix)
	if sub == "" {
		return false
	}
	for _, lb := range strings.Split(sub, ".") {
		if !isValidDNSLabel(lb) {
			return false
		}
	}
	return true
}

// MatchRedirectURIPattern 校验候选回调地址是否匹配已注册的精确或泛域名模板。
func MatchRedirectURIPattern(pattern, candidate string, isLax bool) bool {
	pattern = strings.TrimSpace(pattern)
	candidate = strings.TrimSpace(candidate)
	if pattern == "" || candidate == "" || strings.Contains(candidate, "*") || hasControlOrSpace(candidate) || strings.Contains(candidate, `\`) {
		return false
	}

	reqURL, err := url.Parse(candidate)
	if err != nil || reqURL.Scheme == "" || reqURL.User != nil || reqURL.Fragment != "" {
		return false
	}
	reqScheme := strings.ToLower(reqURL.Scheme)
	if (reqScheme == "http" || reqScheme == "https") && hasDotDotPathSegment(reqURL) {
		return false
	}

	if !IsWildcardRedirectPattern(pattern) {
		if pattern == candidate {
			return true
		}
		if isLax && (reqScheme == "http" || reqScheme == "https") && reqURL.Host != "" {
			regURL, err := url.Parse(pattern)
			if err == nil && regURL.Host != "" && regURL.User == nil && strings.EqualFold(regURL.Host, reqURL.Host) {
				return true
			}
		}
		return false
	}

	if reqScheme != "http" && reqScheme != "https" {
		return false
	}
	patURL, baseDomain, err := parseWildcardRedirectPattern(pattern)
	if err != nil {
		return false
	}

	patScheme := strings.ToLower(patURL.Scheme)
	// 严格模式要求协议一致；即使宽松模式下，注册为 https://*. 也严禁降级为明文 http://
	if !isLax {
		if patScheme != reqScheme {
			return false
		}
	} else if patScheme == "https" && reqScheme != "https" {
		return false
	}

	if patURL.Port() != reqURL.Port() {
		return false
	}
	if !matchesWildcardHost(reqURL.Hostname(), baseDomain) {
		return false
	}

	if !isLax {
		if patURL.Path != reqURL.Path || patURL.RawQuery != reqURL.RawQuery {
			return false
		}
	}
	return true
}

// MatchRedirectOriginPattern 按 Origin 语义校验 targetURI（用于 OIDC 单点登出回跳与微信服务号 OAuth 中继）。
func MatchRedirectOriginPattern(pattern, targetURI string) bool {
	pattern = strings.TrimSpace(pattern)
	targetURI = strings.TrimSpace(targetURI)
	if pattern == "" || targetURI == "" || strings.Contains(targetURI, "*") || hasControlOrSpace(targetURI) || strings.Contains(targetURI, `\`) {
		return false
	}

	targetURL, err := url.Parse(targetURI)
	if err != nil || targetURL.Host == "" || targetURL.User != nil {
		return false
	}
	targetScheme := strings.ToLower(targetURL.Scheme)
	if targetScheme != "http" && targetScheme != "https" {
		return false
	}

	if !IsWildcardRedirectPattern(pattern) {
		patURL, err := url.Parse(pattern)
		if err != nil || patURL.Host == "" || patURL.User != nil {
			return false
		}
		patScheme := strings.ToLower(patURL.Scheme)
		if patScheme != "http" && patScheme != "https" {
			return false
		}
		return patScheme == targetScheme && strings.EqualFold(patURL.Host, targetURL.Host)
	}

	patURL, baseDomain, err := parseWildcardRedirectPattern(pattern)
	if err != nil {
		return false
	}
	if !strings.EqualFold(patURL.Scheme, targetScheme) {
		return false
	}
	if patURL.Port() != targetURL.Port() {
		return false
	}
	return matchesWildcardHost(targetURL.Hostname(), baseDomain)
}

// FirstConcreteRedirectURI 从应用 redirect_uris JSON 中提取第一条非泛域名具体地址。
// 若全部为空或全为泛域名模板，返回空串。
func FirstConcreteRedirectURI(urisJSON string) string {
	var uris []string
	if err := json.Unmarshal([]byte(urisJSON), &uris); err != nil {
		return ""
	}
	for _, raw := range uris {
		trimmed := strings.TrimSpace(raw)
		if trimmed != "" && !IsWildcardRedirectPattern(trimmed) {
			return trimmed
		}
	}
	return ""
}
