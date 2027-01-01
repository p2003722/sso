package database

import (
	"database/sql"
	"net/url"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"
)

const runtimeCacheTTL = 5 * time.Second

type cachedSettingEntry struct {
	value     string
	found     bool
	expiresAt time.Time
}

type cachedCORSEntry struct {
	origins   []string
	expiresAt time.Time
}

type dbRuntimeCache struct {
	mu       sync.RWMutex
	settings map[string]cachedSettingEntry
	cors     cachedCORSEntry
}

var (
	runtimeCachesMu sync.RWMutex
	runtimeCaches   = make(map[*sql.DB]*dbRuntimeCache)
)

func getDBCache(db *gorm.DB) *dbRuntimeCache {
	if db == nil {
		return nil
	}
	sqlDB, err := db.DB()
	if err != nil || sqlDB == nil {
		return nil
	}
	runtimeCachesMu.RLock()
	c, ok := runtimeCaches[sqlDB]
	runtimeCachesMu.RUnlock()
	if ok {
		return c
	}
	runtimeCachesMu.Lock()
	defer runtimeCachesMu.Unlock()
	if c, ok = runtimeCaches[sqlDB]; ok {
		return c
	}
	c = &dbRuntimeCache{
		settings: make(map[string]cachedSettingEntry),
	}
	runtimeCaches[sqlDB] = c
	return c
}

// InvalidateRuntimeCaches 清空指定数据库实例对应的系统设置与 CORS 白名单内存缓存。
func InvalidateRuntimeCaches(db *gorm.DB) {
	if db == nil {
		return
	}
	sqlDB, err := db.DB()
	if err != nil || sqlDB == nil {
		return
	}
	runtimeCachesMu.RLock()
	c, ok := runtimeCaches[sqlDB]
	runtimeCachesMu.RUnlock()
	if !ok {
		return
	}
	c.mu.Lock()
	c.settings = make(map[string]cachedSettingEntry)
	c.cors = cachedCORSEntry{}
	c.mu.Unlock()
}

// getCachedSetting 读取带 TTL 缓存（含未命中负缓存）的系统设置。
func getCachedSetting(db *gorm.DB, key string) (string, bool) {
	if db == nil {
		return "", false
	}
	now := time.Now()
	c := getDBCache(db)
	if c != nil {
		c.mu.RLock()
		entry, ok := c.settings[key]
		c.mu.RUnlock()
		if ok && now.Before(entry.expiresAt) {
			return entry.value, entry.found
		}
	}

	var setting SystemSetting
	err := db.First(&setting, "key = ?", key).Error
	found := err == nil && setting.Value != ""
	val := ""
	if found {
		val = setting.Value
	}

	if c != nil {
		c.mu.Lock()
		c.settings[key] = cachedSettingEntry{
			value:     val,
			found:     found,
			expiresAt: now.Add(runtimeCacheTTL),
		}
		c.mu.Unlock()
	}
	return val, found
}

// GetCachedAppCORSOrigins 返回非动态注册应用的 HomepageURL CORS 来源列表（带 5 秒 TTL 缓存，写操作自动失效）。
func GetCachedAppCORSOrigins(db *gorm.DB) []string {
	if db == nil {
		return nil
	}
	now := time.Now()
	c := getDBCache(db)
	if c != nil {
		c.mu.RLock()
		if !c.cors.expiresAt.IsZero() && now.Before(c.cors.expiresAt) {
			out := make([]string, len(c.cors.origins))
			copy(out, c.cors.origins)
			c.mu.RUnlock()
			return out
		}
		c.mu.RUnlock()
	}

	var apps []Application
	var list []string
	seen := make(map[string]struct{})
	if err := db.Select("homepage_url").Where("homepage_url != '' AND is_dynamic = ?", false).Find(&apps).Error; err == nil {
		for _, app := range apps {
			if u, err := url.Parse(strings.TrimSpace(app.HomepageURL)); err == nil && u.Scheme != "" && u.Host != "" {
				origin := u.Scheme + "://" + u.Host
				if _, exists := seen[origin]; !exists {
					seen[origin] = struct{}{}
					list = append(list, origin)
				}
			}
		}
	}

	if c != nil {
		c.mu.Lock()
		c.cors = cachedCORSEntry{
			origins:   list,
			expiresAt: now.Add(runtimeCacheTTL),
		}
		c.mu.Unlock()
	}

	out := make([]string, len(list))
	copy(out, list)
	return out
}
