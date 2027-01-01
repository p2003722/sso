package handler

import (
	"context"
	"crypto/subtle"
	"fmt"
	"net"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"sso-server/internal/database"

	"gorm.io/gorm"
)

type ssoMetricsSnapshot struct {
	fetchedAt      time.Time
	goroutines     int
	allocBytes     uint64
	usersTotal     int64
	appsTotal      int64
	portalSessions int64
	appSessions    int64
}

const ssoMetricsSnapshotTTL = 3 * time.Second

// MetricsCollector 零外部依赖的轻量 Prometheus 指标采集器。
type MetricsCollector struct {
	startedAt time.Time
	req2xx    atomic.Uint64
	req3xx    atomic.Uint64
	req4xx    atomic.Uint64
	req5xx    atomic.Uint64
	db        *gorm.DB
	token     string
	snapMu    sync.Mutex
	snap      ssoMetricsSnapshot
}

// NewMetricsCollector 创建 SSO Prometheus 指标采集器。
func NewMetricsCollector(db *gorm.DB) *MetricsCollector {
	return &MetricsCollector{
		startedAt: time.Now(),
		db:        db,
		token:     strings.TrimSpace(os.Getenv("METRICS_TOKEN")),
	}
}

type metricsStatusRecorder struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
}

// Unwrap 暴露底层 ResponseWriter，确保 http.NewResponseController（SetReadDeadline/SetWriteDeadline/Flush）可穿透。
func (r *metricsStatusRecorder) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

func (r *metricsStatusRecorder) WriteHeader(code int) {
	if !r.wroteHeader {
		r.status = code
		r.wroteHeader = true
	}
	r.ResponseWriter.WriteHeader(code)
}

func (r *metricsStatusRecorder) Write(b []byte) (int, error) {
	if !r.wroteHeader {
		r.status = http.StatusOK
		r.wroteHeader = true
	}
	return r.ResponseWriter.Write(b)
}

// Flush 支持 SSE 流式响应透传。
func (r *metricsStatusRecorder) Flush() {
	if f, ok := r.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// Middleware 按状态码分类累计 HTTP 请求数（低基数，防指标爆炸）。
func (m *MetricsCollector) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/metrics" {
			next.ServeHTTP(w, r)
			return
		}
		rec := &metricsStatusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		switch {
		case rec.status >= 500:
			m.req5xx.Add(1)
		case rec.status >= 400:
			m.req4xx.Add(1)
		case rec.status >= 300:
			m.req3xx.Add(1)
		default:
			m.req2xx.Add(1)
		}
	})
}

func isPrivateOrLoopbackIP(raw string) bool {
	s := strings.TrimSpace(raw)
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	}
	s = strings.Trim(s, "[]")
	ip := net.ParseIP(s)
	if ip == nil {
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
}

func hasProxyForwardHeaders(r *http.Request) bool {
	if r == nil {
		return false
	}
	for _, h := range []string{"X-Forwarded-For", "X-Real-IP", "Forwarded", "CF-Connecting-IP", "True-Client-IP"} {
		if strings.TrimSpace(r.Header.Get(h)) != "" {
			return true
		}
	}
	return false
}

// ServeHTTP 输出标准 Prometheus text/plain; version=0.0.4 指标。
// 若配置了 METRICS_TOKEN 则要求 Bearer 令牌鉴权；
// 未配置时采取 Fail-Closed：拒绝携带任何代理转发头的请求，且仅允许直连回环或私有内网 IP 访问。
func (m *MetricsCollector) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if m.token != "" {
		auth := strings.TrimSpace(r.Header.Get("Authorization"))
		const prefix = "Bearer "
		if !strings.HasPrefix(auth, prefix) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		provided := strings.TrimSpace(strings.TrimPrefix(auth, prefix))
		if subtle.ConstantTimeCompare([]byte(provided), []byte(m.token)) != 1 {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
	} else {
		if hasProxyForwardHeaders(r) || !isPrivateOrLoopbackIP(r.RemoteAddr) {
			http.Error(w, "forbidden: metrics endpoint is restricted to direct internal network unless METRICS_TOKEN is set", http.StatusForbidden)
			return
		}
	}

	uptime := time.Since(m.startedAt).Seconds()
	snap := m.loadSnapshot(r.Context())

	var b strings.Builder
	b.WriteString("# HELP sso_up SSO 服务健康状态（1 表示正常）。\n")
	b.WriteString("# TYPE sso_up gauge\n")
	b.WriteString("sso_up 1\n")

	b.WriteString("# HELP sso_uptime_seconds SSO 服务已运行时长（秒）。\n")
	b.WriteString("# TYPE sso_uptime_seconds gauge\n")
	fmt.Fprintf(&b, "sso_uptime_seconds %.2f\n", uptime)

	b.WriteString("# HELP sso_http_requests_total 按状态码分类累计的 HTTP 请求总数。\n")
	b.WriteString("# TYPE sso_http_requests_total counter\n")
	fmt.Fprintf(&b, "sso_http_requests_total{status_class=\"2xx\"} %d\n", m.req2xx.Load())
	fmt.Fprintf(&b, "sso_http_requests_total{status_class=\"3xx\"} %d\n", m.req3xx.Load())
	fmt.Fprintf(&b, "sso_http_requests_total{status_class=\"4xx\"} %d\n", m.req4xx.Load())
	fmt.Fprintf(&b, "sso_http_requests_total{status_class=\"5xx\"} %d\n", m.req5xx.Load())

	b.WriteString("# HELP go_goroutines 当前活跃 Goroutine 数量。\n")
	b.WriteString("# TYPE go_goroutines gauge\n")
	fmt.Fprintf(&b, "go_goroutines %d\n", snap.goroutines)

	b.WriteString("# HELP go_memstats_alloc_bytes 当前堆内存已分配字节数。\n")
	b.WriteString("# TYPE go_memstats_alloc_bytes gauge\n")
	fmt.Fprintf(&b, "go_memstats_alloc_bytes %d\n", snap.allocBytes)

	b.WriteString("# HELP sso_users_total 注册用户总数。\n")
	b.WriteString("# TYPE sso_users_total gauge\n")
	fmt.Fprintf(&b, "sso_users_total %d\n", snap.usersTotal)

	b.WriteString("# HELP sso_applications_total 已接入 OAuth 应用总数。\n")
	b.WriteString("# TYPE sso_applications_total gauge\n")
	fmt.Fprintf(&b, "sso_applications_total %d\n", snap.appsTotal)

	b.WriteString("# HELP sso_active_sessions_total 当前有效活跃会话数。\n")
	b.WriteString("# TYPE sso_active_sessions_total gauge\n")
	fmt.Fprintf(&b, "sso_active_sessions_total{type=\"portal\"} %d\n", snap.portalSessions)
	fmt.Fprintf(&b, "sso_active_sessions_total{type=\"app\"} %d\n", snap.appSessions)

	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(b.String()))
}

// loadSnapshot 使用 3 秒轻量缓存保护 runtime.ReadMemStats (STW) 与 SQLite COUNT 查询。
func (m *MetricsCollector) loadSnapshot(ctx context.Context) ssoMetricsSnapshot {
	m.snapMu.Lock()
	defer m.snapMu.Unlock()
	if !m.snap.fetchedAt.IsZero() && time.Since(m.snap.fetchedAt) < ssoMetricsSnapshotTTL {
		return m.snap
	}
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	next := ssoMetricsSnapshot{
		fetchedAt:  time.Now(),
		goroutines: runtime.NumGoroutine(),
		allocBytes: mem.Alloc,
	}
	if m.db != nil {
		qctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		db := m.db.WithContext(qctx)
		now := time.Now()
		db.Model(&database.User{}).Count(&next.usersTotal)
		db.Model(&database.Application{}).Count(&next.appsTotal)
		db.Model(&database.Session{}).Where("expires_at > ? AND (session_type = '' OR session_type = 'portal')", now).Count(&next.portalSessions)
		db.Model(&database.Session{}).Where("expires_at > ? AND session_type = 'app'", now).Count(&next.appSessions)
	}
	m.snap = next
	return next
}
