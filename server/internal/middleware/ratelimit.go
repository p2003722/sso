package middleware

import (
	"net/http"
	"sync"
	"time"
)

// RateLimiter 是基于 IP 的加权滑动窗口限流器。
//
// 算法说明（weighted sliding window）：
//   - 每个 IP 维护当前窗口计数 curr 与上一窗口计数 prev；
//   - 估算值 = prev * (1 - 窗口内经过时间比例) + curr；
//   - 消除固定窗口在边界处可突发 2 倍流量的问题。
//
// 注意：状态保存在进程内存中，仅适用于单实例部署；
// 多实例场景需引入 Redis 等外部共享存储。
type RateLimiter struct {
	mu       sync.Mutex
	visitors map[string]*visitor
	rateFunc func() int    // dynamic max requests
	window   time.Duration // per window
	stopCh   chan struct{}
	stopOnce sync.Once
}

type visitor struct {
	prevCount   int       // 上一完整窗口计数
	currCount   int       // 当前窗口计数
	currStartAt time.Time // 当前窗口起点
	resetAt     time.Time // 当前窗口终点（用于清理）
}

// NewRateLimiter creates a new rate limiter with the given rate (requests) per window.
func NewRateLimiter(rateFunc func() int, window time.Duration) *RateLimiter {
	rl := &RateLimiter{
		visitors: make(map[string]*visitor),
		rateFunc: rateFunc,
		window:   window,
		stopCh:   make(chan struct{}),
	}

	// Background cleanup every minute
	go rl.cleanup()

	return rl
}

// Limit returns middleware that rate-limits requests by IP.
func (rl *RateLimiter) Limit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ip := ClientIP(r)

		rl.mu.Lock()
		now := time.Now()
		limit := rl.rateFunc()

		v, exists := rl.visitors[ip]
		if !exists {
			rl.visitors[ip] = &visitor{
				currCount:   1,
				currStartAt: now,
				resetAt:     now.Add(rl.window),
			}
			rl.mu.Unlock()
			next.ServeHTTP(w, r)
			return
		}

		// 滚动窗口：当前窗口已过期 → prev = curr（若刚好跨一个窗口）并开新窗口
		if !now.Before(v.resetAt) {
			if now.Sub(v.resetAt) < rl.window {
				v.prevCount = v.currCount
			} else {
				v.prevCount = 0
			}
			v.currCount = 0
			v.currStartAt = now
			v.resetAt = now.Add(rl.window)
		}

		// 加权估算：上一窗口按剩余重叠比例折算
		elapsed := now.Sub(v.currStartAt)
		if elapsed > rl.window {
			elapsed = rl.window
		}
		prevWeight := 1.0 - float64(elapsed)/float64(rl.window)
		estimated := float64(v.prevCount)*prevWeight + float64(v.currCount)

		if estimated >= float64(limit) {
			rl.mu.Unlock()
			writeJSONError(w, http.StatusTooManyRequests, `{"code":"RATE_LIMITED","error":"请求过于频繁，请稍后再试"}`)
			return
		}

		v.currCount++
		rl.mu.Unlock()
		next.ServeHTTP(w, r)
	})
}

// Close 停止后台清理协程，避免长期泄露。
func (rl *RateLimiter) Close() {
	rl.stopOnce.Do(func() {
		close(rl.stopCh)
	})
}

func (rl *RateLimiter) cleanup() {
	ticker := time.NewTicker(1 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-rl.stopCh:
			return
		case <-ticker.C:
			rl.mu.Lock()
			now := time.Now()
			for ip, v := range rl.visitors {
				// 保留两个窗口内的记录（prev 计数仍有贡献），过期两个窗口才删除
				if now.Sub(v.resetAt) > rl.window {
					delete(rl.visitors, ip)
				}
			}
			rl.mu.Unlock()
		}
	}
}

// extractIP extracts the client IP from the request for rate limiting.
//
// Deprecated: 使用 ClientIP（可信代理感知版本），保留此别名以兼容既有调用。
func extractIP(r *http.Request) string {
	return ClientIP(r)
}
