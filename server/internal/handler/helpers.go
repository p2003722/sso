package handler

import (
	"log"
	"net"
	"net/http"
	"strings"
	"unicode"

	"sso-server/internal/middleware"
)

// ExtractIP extracts the client IP from the request.
//
// 安全策略委托给 middleware.ClientIP：仅当直连对端命中 TRUSTED_PROXIES 白名单时
// 才采信 X-Real-IP / X-Forwarded-For，否则使用 TCP RemoteAddr，防止伪造头
// 绕过 IP 限流、污染审计日志与异地风控定位。
func ExtractIP(r *http.Request) string {
	return middleware.ClientIP(r)
}

// MaskSecret masks a secret string, showing only the first 4 and last 4 characters.
// Returns the original string if it's too short to meaningfully mask.
func MaskSecret(secret string) string {
	if len(secret) <= 8 {
		return "****"
	}
	return secret[:4] + strings.Repeat("*", len(secret)-8) + secret[len(secret)-4:]
}

// IsMaskedSecretPlaceholder 判断前端回传的密钥字符串是否属于 MaskSecret 生成的脱敏占位符，
// 避免用 strings.Contains(val, "*") 误杀包含真实 '*' 字符的强密码或 API Secret。
func IsMaskedSecretPlaceholder(val string) bool {
	s := strings.TrimSpace(val)
	if s == "****" {
		return true
	}
	if len(s) > 8 {
		mid := s[4 : len(s)-4]
		if len(mid) > 0 && strings.Count(mid, "*") == len(mid) {
			return true
		}
	}
	return false
}

// isValidEmailFormat 校验邮箱基础格式（需包含合法本地名与域名）。
func isValidEmailFormat(email string) bool {
	if len(email) < 3 || len(email) > 254 || strings.ContainsAny(email, " \t\r\n") {
		return false
	}
	at := strings.LastIndex(email, "@")
	if at <= 0 || at >= len(email)-1 {
		return false
	}
	domain := email[at+1:]
	return strings.Contains(domain, ".") && !strings.HasPrefix(domain, ".") && !strings.HasSuffix(domain, ".")
}

// isValidPhoneNumberFormat 校验手机号格式（支持 11 位国内手机号及带区号 E.164）。
func isValidPhoneNumberFormat(phone string) bool {
	p := strings.TrimSpace(phone)
	if len(p) < 7 || len(p) > 20 {
		return false
	}
	for i, r := range p {
		if i == 0 && r == '+' {
			continue
		}
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// hasExactScope 按空格分词精确判断 scope 字符串中是否包含目标权限项。
func hasExactScope(scopeStr, target string) bool {
	for _, s := range strings.Fields(scopeStr) {
		if s == target {
			return true
		}
	}
	return false
}

// ValidatePasswordStrength checks password against security policy:
// min 8 chars, max 128 chars, must contain at least 3 of 4 categories
// (uppercase, lowercase, digit, special character).
func ValidatePasswordStrength(password string) string {
	if len(password) < 8 {
		return "密码长度不能少于8位"
	}
	if len(password) > 128 {
		return "密码长度不能超过128位"
	}

	var hasUpper, hasLower, hasDigit, hasSpecial bool
	for _, ch := range password {
		switch {
		case unicode.IsUpper(ch):
			hasUpper = true
		case unicode.IsLower(ch):
			hasLower = true
		case unicode.IsDigit(ch):
			hasDigit = true
		default:
			hasSpecial = true
		}
	}

	categories := 0
	if hasUpper {
		categories++
	}
	if hasLower {
		categories++
	}
	if hasDigit {
		categories++
	}
	if hasSpecial {
		categories++
	}
	if categories < 3 {
		return "密码需包含大写字母、小写字母、数字、特殊字符中的至少三种"
	}
	return ""
}

// EmailMaskParts 描述邮箱补全验证所需的锁定前缀与域名后缀。
type EmailMaskParts struct {
	Prefix string `json:"prefix"`
	Suffix string `json:"suffix"`
}

// PhoneMaskParts 描述手机号补全验证所需的锁定前缀、尾号后缀与待补全位数。
type PhoneMaskParts struct {
	Prefix     string `json:"prefix"`
	Suffix     string `json:"suffix"`
	MissingLen int    `json:"missing_len"`
}

// BuildEmailMaskParts 将绑定邮箱拆分为锁定前缀与 @域名 后缀，供前端补全验证框渲染。
func BuildEmailMaskParts(email string) *EmailMaskParts {
	email = strings.TrimSpace(email)
	parts := strings.Split(email, "@")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return nil
	}
	nameRunes := []rune(parts[0])
	suffix := "@" + parts[1]
	switch {
	case len(nameRunes) > 2:
		return &EmailMaskParts{
			Prefix: string(nameRunes[:2]),
			Suffix: suffix,
		}
	case len(nameRunes) == 2:
		return &EmailMaskParts{
			Prefix: string(nameRunes[:1]),
			Suffix: suffix,
		}
	default:
		return &EmailMaskParts{
			Prefix: "",
			Suffix: suffix,
		}
	}
}

// BuildPhoneMaskParts 将绑定手机号拆分为锁定前缀、尾号后缀与中间缺失位数（默认保留中间 4 位补全）。
func BuildPhoneMaskParts(phone string) *PhoneMaskParts {
	phone = strings.TrimSpace(phone)
	if phone == "" {
		return nil
	}
	runes := []rune(phone)
	switch {
	case len(runes) >= 8:
		return &PhoneMaskParts{
			Prefix:     string(runes[:len(runes)-8]),
			Suffix:     string(runes[len(runes)-4:]),
			MissingLen: 4,
		}
	case len(runes) >= 5:
		return &PhoneMaskParts{
			Prefix:     string(runes[:1]),
			Suffix:     string(runes[len(runes)-2:]),
			MissingLen: len(runes) - 3,
		}
	default:
		return &PhoneMaskParts{
			Prefix:     "",
			Suffix:     "",
			MissingLen: len(runes),
		}
	}
}

// MaskEmail masks an email string, showing only the first 2 characters of the name and the domain.
func MaskEmail(email string) string {
	parts := strings.Split(email, "@")
	if len(parts) != 2 {
		return email
	}
	name, domain := parts[0], parts[1]
	if len(name) <= 2 {
		if len(name) > 0 {
			return name[:1] + "***@" + domain
		}
		return "***@" + domain
	}
	return name[:2] + "***@" + domain
}

// MaskPhone masks a phone number, preserving prefix and the last 4 digits.
func MaskPhone(phone string) string {
	if p := BuildPhoneMaskParts(phone); p != nil && p.MissingLen > 0 {
		return p.Prefix + strings.Repeat("*", p.MissingLen) + p.Suffix
	}
	return phone
}

// MaskIP 对 IP 地址进行隐私脱敏展示（IPv4 保留前两段，IPv6 保留前两块）。
func MaskIP(rawIP string) string {
	ipStr := strings.TrimSpace(rawIP)
	if ipStr == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(ipStr); err == nil {
		ipStr = host
	}
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return "***"
	}
	if v4 := ip.To4(); v4 != nil {
		return v4.String()[:strings.Index(v4.String(), ".")+1] + strings.Split(v4.String(), ".")[1] + ".*.*"
	}
	parts := strings.Split(ip.String(), ":")
	if len(parts) >= 2 {
		return parts[0] + ":" + parts[1] + ":*:*"
	}
	return "***"
}

// sanitizeError prevents raw internal error messages from leaking to API clients.
// Known safe error messages (predefined Chinese messages) are returned as-is.
// Unknown errors are logged server-side and replaced with a generic message.
func sanitizeError(err error) string {
	if err == nil {
		return ""
	}
	errMsg := err.Error()

	// 防账号枚举攻击 (Username Enumeration Protection)：将存在性与密码错误统一收敛为通用提示
	if errMsg == "用户不存在" || errMsg == "密码错误" || errMsg == "密码错误或用户不存在" {
		return "用户名或密码错误"
	}

	knownErrors := map[string]bool{
		"用户名或密码错误":             true,
		"用户名已存在":               true,
		"邮箱已注册":                true,
		"手机号已注册":               true,
		"账户已被锁定":               true,
		"验证码错误或已过期":             true,
		"验证码已失效，请重新获取":          true,
		"不能使用最近使用过的密码":          true,
		"验证码发送过于频繁":             true,
		"令牌已过期":                true,
		"无效的令牌":                true,
		"验证码无效或已过期":             true,
		"无效或已过期的重置链接":           true,
		"该第三方账号已被绑定到其他用户":       true,
		"无效的重置会话令牌":             true,
		"重置会话令牌已过期，请重新发起":       true,
		"标识符不能为空":               true,
		"该账户没有绑定已验证的邮箱、手机或验证器，无法重置密码": true,
		"账号正在等待注销":              true,
		"账号已被禁用":               true,
		"账号已被临时锁定，请稍后再试":        true,
	}
	if knownErrors[errMsg] {
		return errMsg
	}
	// 拦截含底层数据库/网络/上游堆栈特征的错误字符串，避免因附带中文前缀而穿透泄露
	lower := strings.ToLower(errMsg)
	unsafeMarkers := []string{
		"sql logic error", "sqlite", "gorm:", "no such column", "constraint failed",
		"unique constraint", "dial tcp", "tls:", "eof", "connection refused",
		"connection reset", "i/o timeout", "context deadline exceeded",
		"stack trace", "goroutine ", "panic:", "http://", "https://", "status 50",
		"status 40", "smtp ", "x509:", "record not found",
	}
	for _, m := range unsafeMarkers {
		if strings.Contains(lower, m) {
			log.Printf("[ERROR] %v", err)
			return "操作失败，请稍后重试"
		}
	}
	// 仅对简洁、无换行且含中文的业务提示放行
	if !strings.ContainsAny(errMsg, "\r\n") && len([]rune(errMsg)) <= 80 {
		for _, r := range errMsg {
			if r >= 0x4e00 && r <= 0x9fff {
				return errMsg
			}
		}
	}
	// Unknown/unsafe error message — log it and return generic response
	log.Printf("[ERROR] %v", err)
	return "操作失败，请稍后重试"
}

// FormatAvatarURL ensures the avatar URL is a complete absolute URL (e.g. https://sso.example.com/uploads/...)
func FormatAvatarURL(rawURL, baseURL string) string {
	if rawURL == "" {
		return ""
	}
	if strings.HasPrefix(rawURL, "http://") || strings.HasPrefix(rawURL, "https://") {
		return rawURL
	}
	baseURL = strings.TrimRight(baseURL, "/")
	if baseURL == "" {
		baseURL = "http://localhost:3000"
	}
	if !strings.HasPrefix(rawURL, "/") {
		rawURL = "/" + rawURL
	}
	return baseURL + rawURL
}
