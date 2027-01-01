package service

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"sync"
	"unicode/utf8"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"gorm.io/gorm"
)

// 外观与品牌系统设置键名（支持管理后台热更新，留空/删除后自动回退至环境变量兜底）。
const (
	SettingSiteTitle       = "site_title"
	SettingSiteDescription = "site_description"
	SettingBrandName       = "brand_name"
	SettingSiteSubtitle    = "site_subtitle"
	SettingCopyrightText   = "copyright_text"
	SettingLogoURL         = "logo_url"
	SettingFaviconURL      = "favicon_url"
)

// BrandingKeys 列出全部支持热更新的品牌设置键。
var BrandingKeys = []string{
	SettingSiteTitle,
	SettingSiteDescription,
	SettingBrandName,
	SettingSiteSubtitle,
	SettingCopyrightText,
	SettingLogoURL,
	SettingFaviconURL,
}

// PublicBranding 描述面向前端 SSR 与浏览器公开返回的安全品牌元数据。
type PublicBranding struct {
	SiteTitle       string `json:"site_title"`
	SiteDescription string `json:"site_description"`
	BrandName       string `json:"brand_name"`
	SiteSubtitle    string `json:"site_subtitle"`
	CopyrightText   string `json:"copyright_text"`
	LogoURL         string `json:"logo_url"`
	FaviconURL      string `json:"favicon_url"`
}

func firstNonEmptyEnv(keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	return ""
}

func defaultStr(val, fallback string) string {
	if strings.TrimSpace(val) != "" {
		return strings.TrimSpace(val)
	}
	return fallback
}

// ResolveEnvBranding 读取 .env / 环境变量与中性默认值的兜底品牌配置（不包含数据库覆盖）。
func ResolveEnvBranding(cfg *config.Config) PublicBranding {
	siteNameFallback := ""
	if cfg != nil && strings.TrimSpace(cfg.SiteName) != "" && cfg.SiteName != DefaultMailBrandName {
		siteNameFallback = strings.TrimSpace(cfg.SiteName)
	}
	return PublicBranding{
		SiteTitle:       defaultStr(firstNonEmptyEnv("SITE_TITLE", "NEXT_PUBLIC_SITE_TITLE"), "账号中心"),
		SiteDescription: defaultStr(firstNonEmptyEnv("SITE_DESCRIPTION", "NEXT_PUBLIC_SITE_DESCRIPTION"), "一个账号，尽享所有服务 - 安全便捷的统一身份认证中心"),
		BrandName:       defaultStr(firstNonEmptyEnv("BRAND_NAME", "NEXT_PUBLIC_BRAND_NAME"), defaultStr(siteNameFallback, "SSO 账号")),
		SiteSubtitle:    defaultStr(firstNonEmptyEnv("SITE_SUBTITLE", "NEXT_PUBLIC_SITE_SUBTITLE"), "统一身份认证中心"),
		CopyrightText:   defaultStr(firstNonEmptyEnv("COPYRIGHT_TEXT", "NEXT_PUBLIC_COPYRIGHT"), "© 2026 SSO Portal"),
		LogoURL:         defaultStr(firstNonEmptyEnv("LOGO_URL", "NEXT_PUBLIC_LOGO_URL"), "/logo.svg"),
		FaviconURL:      defaultStr(firstNonEmptyEnv("FAVICON_URL", "NEXT_PUBLIC_FAVICON_URL"), "/favicon.svg"),
	}
}

// IsBrandingKey 判断给定系统设置键是否属于外观与品牌配置。
func IsBrandingKey(key string) bool {
	switch key {
	case SettingSiteTitle,
		SettingSiteDescription,
		SettingBrandName,
		SettingSiteSubtitle,
		SettingCopyrightText,
		SettingLogoURL,
		SettingFaviconURL:
		return true
	default:
		return false
	}
}

// SanitizeBrandingAssetURL 校验品牌图片/图标地址（允许空串、站内绝对路径或 http/https URL）。
func SanitizeBrandingAssetURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if strings.ContainsAny(trimmed, "\r\n\t \\") {
		return "", errors.New("品牌资源地址不得包含空白字符或反斜杠")
	}
	if strings.HasPrefix(trimmed, "/") {
		if strings.HasPrefix(trimmed, "//") {
			return "", errors.New("品牌资源路径不支持协议相对地址 //")
		}
		if len(trimmed) > 300 {
			return "", errors.New("品牌资源路径过长（最多 300 字符）")
		}
		return trimmed, nil
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return "", errors.New("品牌资源地址必须是合法的站内路径（以 / 开头）或 http/https URL")
	}
	if len(trimmed) > 500 {
		return "", errors.New("品牌资源 URL 过长（最多 500 字符）")
	}
	return trimmed, nil
}

// ValidateBrandingText 清洗控制字符并校验品牌文案长度。
func ValidateBrandingText(key, raw string) (string, error) {
	cleaned := strings.NewReplacer("\r", "", "\n", "", "\t", " ").Replace(raw)
	cleaned = strings.TrimSpace(cleaned)
	maxRunes := 80
	label := key
	switch key {
	case SettingSiteTitle:
		label = "站点标题"
	case SettingBrandName:
		label = "品牌简称"
	case SettingSiteSubtitle:
		label = "页脚副标题"
	case SettingSiteDescription:
		label = "站点描述"
		maxRunes = 240
	case SettingCopyrightText:
		label = "页脚版权文案"
		maxRunes = 240
	}
	if utf8.RuneCountInString(cleaned) > maxRunes {
		return "", fmt.Errorf("%s长度不能超过 %d 个字符", label, maxRunes)
	}
	return cleaned, nil
}

// BrandingCache 提供并发安全的公开品牌配置内存缓存（后台保存时立即失效刷新）。
type BrandingCache struct {
	mu     sync.RWMutex
	loaded bool
	value  PublicBranding
}

// NewBrandingCache 创建新的品牌配置缓存。
func NewBrandingCache() *BrandingCache {
	return &BrandingCache{}
}

// Invalidate 清空内存缓存，下次读取将重新回源数据库。
func (c *BrandingCache) Invalidate() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.loaded = false
	c.mu.Unlock()
}

// Get 获取生效中的公开品牌配置（DB 非空值 > 环境变量 > 默认值）。
func (c *BrandingCache) Get(db *gorm.DB, cfg *config.Config) PublicBranding {
	if c != nil {
		c.mu.RLock()
		if c.loaded {
			v := c.value
			c.mu.RUnlock()
			return v
		}
		c.mu.RUnlock()
	}

	out := ResolveEnvBranding(cfg)
	if db != nil {
		var rows []database.SystemSetting
		if err := db.Where("key IN ?", BrandingKeys).Find(&rows).Error; err == nil {
			m := make(map[string]string, len(rows))
			for _, r := range rows {
				m[r.Key] = strings.TrimSpace(r.Value)
			}
			if v := m[SettingSiteTitle]; v != "" {
				out.SiteTitle = v
			}
			if v := m[SettingSiteDescription]; v != "" {
				out.SiteDescription = v
			}
			if v := m[SettingBrandName]; v != "" {
				out.BrandName = v
			}
			if v, ok := m[SettingSiteSubtitle]; ok && v != "" {
				out.SiteSubtitle = v
			}
			if v := m[SettingCopyrightText]; v != "" {
				out.CopyrightText = v
			}
			if v := m[SettingLogoURL]; v != "" {
				out.LogoURL = v
			}
			if v := m[SettingFaviconURL]; v != "" {
				out.FaviconURL = v
			}
		}
	}

	if c != nil {
		c.mu.Lock()
		c.value = out
		c.loaded = true
		c.mu.Unlock()
	}
	return out
}
