package handler

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	"sso-server/internal/database"
	"sso-server/internal/service"
)

func normalizeRelayOrigin(raw string) (origin string, parsed *url.URL, ok bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.ContainsAny(trimmed, "\r\n\t ") {
		return "", nil, false
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" || u.User != nil {
		return "", nil, false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", nil, false
	}
	return scheme + "://" + strings.ToLower(u.Host), u, true
}

func splitRelayURIList(raw string) []string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	if strings.HasPrefix(trimmed, "[") {
		var list []string
		if err := json.Unmarshal([]byte(trimmed), &list); err == nil {
			return list
		}
	}
	return strings.FieldsFunc(trimmed, func(r rune) bool {
		return r == ',' || r == '\n' || r == '\r' || r == ';'
	})
}

func (h *SocialHandler) isTrustedRelayTarget(origin, rawTarget string) bool {
	origins := make(map[string]struct{})
	add := func(raw string) {
		if o, _, ok := normalizeRelayOrigin(raw); ok {
			origins[o] = struct{}{}
		}
	}

	if h.cfg != nil {
		add(h.cfg.PayGate.BaseURL)
		add(h.cfg.FrontendURL)
	}
	if h.db != nil {
		var settingRows []database.SystemSetting
		if err := h.db.Where("key IN ?", []string{service.SettingPayGateBaseURL, "frontend_url"}).Find(&settingRows).Error; err == nil {
			for _, row := range settingRows {
				add(row.Value)
			}
		}
	}
	if _, ok := origins[origin]; ok {
		return true
	}
	if h.db == nil {
		return false
	}

	var apps []database.Application
	if err := h.db.Select("redirect_uris", "homepage_url").Where("is_dynamic = ?", false).Find(&apps).Error; err == nil {
		for _, app := range apps {
			if o, _, ok := normalizeRelayOrigin(app.HomepageURL); ok && o == origin {
				return true
			}
			for _, uri := range splitRelayURIList(app.RedirectURIs) {
				if service.MatchRedirectOriginPattern(uri, rawTarget) {
					return true
				}
			}
		}
	}
	return false
}

func isAllowedDevHTTPHost(host string) bool {
	lower := strings.ToLower(host)
	return lower == "localhost" || strings.HasPrefix(lower, "localhost:") ||
		lower == "127.0.0.1" || strings.HasPrefix(lower, "127.0.0.1:")
}

// WeChatOARelay handles GET /api/social/wechat-oa-relay.
// 供已满额的微信服务号网页授权域名场景复用 SSO 域名做安全 OAuth 回调中继。
// 严格校验 target 归属可信应用 Origin 或泛域名回调白名单，杜绝开放重定向漏洞。
func (h *SocialHandler) WeChatOARelay(w http.ResponseWriter, r *http.Request) {
	backURL := ""
	if h.cfg != nil {
		backURL = strings.TrimRight(h.cfg.FrontendURL, "/")
	}
	if h.db != nil {
		backURL = strings.TrimRight(database.GetSetting(h.db, "frontend_url", backURL), "/")
	}
	rawTarget := strings.TrimSpace(r.URL.Query().Get("target"))
	origin, parsed, ok := normalizeRelayOrigin(rawTarget)
	if !ok {
		renderBrowserErrorPage(w, http.StatusBadRequest, "回调地址无效", "中继目标地址格式非法，请从原始应用重新发起登录。", backURL)
		return
	}

	isDev := h.cfg != nil && strings.EqualFold(h.cfg.AppEnv, "development")
	if strings.EqualFold(parsed.Scheme, "http") && !(isDev && isAllowedDevHTTPHost(parsed.Host)) {
		renderBrowserErrorPage(w, http.StatusBadRequest, "协议不受支持", "中继目标地址必须使用 HTTPS 安全协议。", backURL)
		return
	}

	if !h.isTrustedRelayTarget(origin, rawTarget) {
		renderBrowserErrorPage(w, http.StatusBadRequest, "目标域名未授权", "该中继目标地址未在可信应用白名单内，已拦截本次跳转。", backURL)
		return
	}

	q := parsed.Query()
	if code := strings.TrimSpace(r.URL.Query().Get("code")); code != "" {
		q.Set("code", code)
	}
	if state := strings.TrimSpace(r.URL.Query().Get("state")); state != "" {
		q.Set("state", state)
	}
	parsed.RawQuery = q.Encode()

	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	http.Redirect(w, r, parsed.String(), http.StatusFound)
}
