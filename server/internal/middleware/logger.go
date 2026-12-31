package middleware

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"runtime/debug"
	"strings"
	"time"
)

// responseWriter wraps http.ResponseWriter to capture the status code and byte count.
type responseWriter struct {
	http.ResponseWriter
	statusCode int
	bytes      int
	written    bool
}

func newResponseWriter(w http.ResponseWriter) *responseWriter {
	return &responseWriter{ResponseWriter: w, statusCode: http.StatusOK}
}

// Unwrap 暴露底层 ResponseWriter，使 http.NewResponseController
// （SetReadDeadline / SetWriteDeadline / Flush 等）能够穿透包装层生效。
func (rw *responseWriter) Unwrap() http.ResponseWriter {
	return rw.ResponseWriter
}

func (rw *responseWriter) WriteHeader(code int) {
	if !rw.written {
		rw.statusCode = code
		rw.written = true
	}
	rw.ResponseWriter.WriteHeader(code)
}

func (rw *responseWriter) Write(b []byte) (int, error) {
	if !rw.written {
		rw.statusCode = http.StatusOK
		rw.written = true
	}
	n, err := rw.ResponseWriter.Write(b)
	rw.bytes += n
	return n, err
}

// Flush 支持 SSE / 流式响应透传（实现 http.Flusher）。
func (rw *responseWriter) Flush() {
	if f, ok := rw.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// ---------- Request ID ----------

type ctxKey int

const requestIDKey ctxKey = iota

// RequestIDHeader 是回写请求 ID 的响应头名称。
const RequestIDHeader = "X-Request-ID"

// newRequestID 生成 16 字节随机 hex 请求 ID。
func newRequestID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "0000000000000000"
	}
	return hex.EncodeToString(b)
}

// RequestID 为每个请求注入唯一 ID：优先复用上游传入的合法 X-Request-ID
// （仅限可信代理场景透传），否则生成新的；写入 context 并回显响应头，
// 便于日志串联与问题排查。
func RequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get(RequestIDHeader)
		if len(id) == 0 || len(id) > 64 {
			id = newRequestID()
		}
		w.Header().Set(RequestIDHeader, id)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), requestIDKey, id)))
	})
}

// GetRequestID 从 context 中提取请求 ID（无则返回 "-"）。
func GetRequestID(ctx context.Context) string {
	if id, ok := ctx.Value(requestIDKey).(string); ok && id != "" {
		return id
	}
	return "-"
}

// ---------- Structured Logger ----------

var logger *slog.Logger

func init() {
	logger = slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)
}

// redactQuery 对访问日志中的敏感 query 参数统一打码，防止令牌明文落盘。
func redactQuery(rawQuery string) string {
	if rawQuery == "" {
		return ""
	}
	vals, err := url.ParseQuery(rawQuery)
	if err != nil {
		return "[redacted]"
	}
	changed := false
	for k := range vals {
		switch strings.ToLower(k) {
		case "token", "access_token", "id_token", "id_token_hint", "refresh_token",
			"temp_token", "consent_token", "code", "secret", "client_secret",
			"password", "verify_token", "ticket", "state":
			vals.Set(k, "***")
			changed = true
		}
	}
	if !changed {
		return rawQuery
	}
	return vals.Encode()
}

// writeJSONError 输出标准 application/json 中文错误响应。
func writeJSONError(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(body))
}

// Logger 输出结构化 JSON 访问日志：request_id、method、path、query（已脱敏）、
// status、耗时、响应字节数与真实客户端 IP（可信代理感知）。
func Logger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rw := newResponseWriter(w)

		next.ServeHTTP(rw, r)

		logger.Info("http_request",
			slog.String("request_id", GetRequestID(r.Context())),
			slog.String("method", r.Method),
			slog.String("path", r.URL.Path),
			slog.String("query", redactQuery(r.URL.RawQuery)),
			slog.Int("status", rw.statusCode),
			slog.Int("bytes", rw.bytes),
			slog.String("ip", ClientIP(r)),
			slog.Duration("duration", time.Since(start).Round(time.Microsecond)),
		)
	})
}

// Recoverer returns middleware that recovers from panics and returns 500.
func Recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if err := recover(); err != nil {
				logger.Error("panic",
					slog.String("request_id", GetRequestID(r.Context())),
					slog.String("method", r.Method),
					slog.String("path", r.URL.Path),
					slog.Any("error", err),
					slog.String("stack", string(debug.Stack())),
				)
				writeJSONError(w, http.StatusInternalServerError, `{"error":"服务器内部错误，请稍后重试"}`)
			}
		}()
		next.ServeHTTP(w, r)
	})
}
