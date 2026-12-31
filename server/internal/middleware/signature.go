package middleware

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// defaultNonceMaxEntries 是 Nonce 缓存的默认容量上限。
// 每条记录约几十字节，10 万条 ≈ 8MB 封顶，防止未认证洪水请求在 TTL 窗口内无限撑大内存。
const defaultNonceMaxEntries = 100000

// SignatureManager 接口安全签名管理器
type SignatureManager struct {
	signKey            string
	timestampTolerance int64 // 时间戳容差，秒
	nonceTTL           int64 // Nonce 保存时效，秒
	nonceMaxEntries    int   // Nonce 缓存容量上限

	nonceMu    sync.RWMutex
	nonceCache map[string]int64 // nonce -> expireAt
	stopCh     chan struct{}
	stopOnce   sync.Once
}

// NewSignatureManager 创建接口安全签名管理器
func NewSignatureManager(signKey string, timestampTolerance, nonceTTL int64) *SignatureManager {
	if signKey == "" {
		signKey = "SSO_PORTAL_SECURE_SIGN_KEY_2026"
	}
	if timestampTolerance <= 0 {
		timestampTolerance = 60
	}
	if nonceTTL <= 0 {
		nonceTTL = 120
	}

	sm := &SignatureManager{
		signKey:            signKey,
		timestampTolerance: timestampTolerance,
		nonceTTL:           nonceTTL,
		nonceMaxEntries:    defaultNonceMaxEntries,
		nonceCache:         make(map[string]int64),
		stopCh:             make(chan struct{}),
	}

	// 定期清理过期 Nonce
	go sm.cleanExpiredNonces()

	return sm
}

// sweepExpiredLocked 清除所有已过期的 Nonce。调用方必须持有写锁。
func (sm *SignatureManager) sweepExpiredLocked(now int64) {
	for nonce, expireAt := range sm.nonceCache {
		if expireAt <= now {
			delete(sm.nonceCache, nonce)
		}
	}
}

// Close 停止后台 Nonce 清理协程。
func (sm *SignatureManager) Close() {
	sm.stopOnce.Do(func() {
		close(sm.stopCh)
	})
}

func (sm *SignatureManager) cleanExpiredNonces() {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-sm.stopCh:
			return
		case <-ticker.C:
			sm.nonceMu.Lock()
			sm.sweepExpiredLocked(time.Now().Unix())
			sm.nonceMu.Unlock()
		}
	}
}

// evictNoncesLocked 在写入新 Nonce 前保证缓存不超上限：
// 先清理过期条目；若极端洪水下仍然超限，随机淘汰（Go map 迭代序即随机），
// 以少量重放防护换取内存有界，且不因攻击流量拒绝合法请求。调用方必须持有写锁。
func (sm *SignatureManager) evictNoncesLocked(now int64) {
	if len(sm.nonceCache) < sm.nonceMaxEntries {
		return
	}
	sm.sweepExpiredLocked(now)
	for nonce := range sm.nonceCache {
		if len(sm.nonceCache) < sm.nonceMaxEntries {
			break
		}
		delete(sm.nonceCache, nonce)
	}
}

func (sm *SignatureManager) recordNonce(nonce string) bool {
	now := time.Now().Unix()
	sm.nonceMu.Lock()
	defer sm.nonceMu.Unlock()

	if exp, exists := sm.nonceCache[nonce]; exists && exp > now {
		return false // Nonce 重复，触发重放拦截
	}

	sm.evictNoncesLocked(now)
	sm.nonceCache[nonce] = now + sm.nonceTTL
	return true
}

func (sm *SignatureManager) computeHMAC(payload string) string {
	h := hmac.New(sha256.New, []byte(sm.signKey))
	h.Write([]byte(payload))
	return hex.EncodeToString(h.Sum(nil))
}

func (sm *SignatureManager) sendError(w http.ResponseWriter, statusCode int, errCode, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(statusCode)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"code":    errCode,
		"error":   message,
		"message": message,
	})
}

// Middleware 接口安全验签拦截器
func (sm *SignatureManager) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 1. 放行 OPTIONS 预检请求
		if r.Method == http.MethodOptions {
			next.ServeHTTP(w, r)
			return
		}

		path := r.URL.Path

		// 2. 白名单放行规则（开放标准、公开资源及大文件上传）
		if sm.isWhitelisted(path, r) {
			next.ServeHTTP(w, r)
			return
		}

		// 仅对 /api/* 业务接口强制验签
		if !strings.HasPrefix(path, "/api") {
			next.ServeHTTP(w, r)
			return
		}

		// 3. 提取必须携带的安全 Headers
		tsStr := r.Header.Get("X-Timestamp")
		nonce := r.Header.Get("X-Nonce")
		signature := r.Header.Get("X-Signature")
		bodyHashHeader := r.Header.Get("X-Body-Hash")

		if tsStr == "" || nonce == "" || signature == "" {
			sm.sendError(w, http.StatusUnauthorized, "MISSING_SIGNATURE", "请求缺少安全签名 Header (X-Timestamp, X-Nonce, X-Signature)")
			return
		}

		// 4. 时间戳漂移校验（防过期）
		ts, err := strconv.ParseInt(tsStr, 10, 64)
		if err != nil {
			sm.sendError(w, http.StatusUnauthorized, "INVALID_TIMESTAMP", "时间戳格式错误")
			return
		}

		now := time.Now().Unix()
		if math.Abs(float64(now-ts)) > float64(sm.timestampTolerance) {
			sm.sendError(w, http.StatusUnauthorized, "REQUEST_EXPIRED", fmt.Sprintf("请求已过期，客户端时钟偏差过大 (容差 %d 秒)", sm.timestampTolerance))
			return
		}

		// 5. 先读取并校验请求体上限（防 OOM），再计算 Body Hash（防篡改）
		var bodyBytes []byte
		if r.Body != nil {
			bodyBytes, err = io.ReadAll(r.Body)
			if err != nil {
				var maxBytesErr *http.MaxBytesError
				if errors.As(err, &maxBytesErr) {
					sm.sendError(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "请求体过大，超出大小限制")
					return
				}
				sm.sendError(w, http.StatusBadRequest, "BODY_READ_ERROR", "读取请求体失败")
				return
			}
			// 放回 Body 供后续 Handler 正常读取
			r.Body = io.NopCloser(bytes.NewBuffer(bodyBytes))
		}

		expectedBodyHash := ""
		if len(bodyBytes) > 0 {
			hashBytes := sha256.Sum256(bodyBytes)
			expectedBodyHash = hex.EncodeToString(hashBytes[:])
		}

		if bodyHashHeader != "" && !strings.EqualFold(bodyHashHeader, expectedBodyHash) {
			sm.sendError(w, http.StatusUnauthorized, "BODY_TAMPERED", "请求体哈希不匹配，数据可能已被篡改")
			return
		}

		// 6. 提取 Token (剥离 Bearer 前缀，如未登录传空字符串)
		cleanToken := ""
		authHeader := r.Header.Get("Authorization")
		if authHeader != "" {
			if strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
				cleanToken = strings.TrimSpace(authHeader[7:])
			} else {
				cleanToken = strings.TrimSpace(authHeader)
			}
		}

		// 7. 规范化 Query 参数 (按键名 ASCII 字典序升序拼接)
		sortedQuery := sm.buildSortedQuery(r.URL.Query())

		// 8. 组装待签名串 Payload: timestamp|nonce|token|pathname|sortedQuery|bodyHash
		payload := fmt.Sprintf("%s|%s|%s|%s|%s|%s",
			tsStr,
			nonce,
			cleanToken,
			path,
			sortedQuery,
			expectedBodyHash,
		)

		expectedSignature := sm.computeHMAC(payload)

		// 9. 常量时间安全比对防时序攻击
		if !hmac.Equal([]byte(strings.ToLower(signature)), []byte(strings.ToLower(expectedSignature))) {
			sm.sendError(w, http.StatusUnauthorized, "SIGNATURE_MISMATCH", "API 签名校验失败，拒绝未授权访问")
			return
		}

		// 10. HMAC 验签通过后再记录 Nonce 防重放（防未授权流量打满缓存驱逐合法请求）
		if !sm.recordNonce(nonce) {
			sm.sendError(w, http.StatusUnauthorized, "NONCE_REPLAY", "检测到重放请求 (Nonce 已被使用)")
			return
		}

		// 验签通过，继续向下处理业务
		next.ServeHTTP(w, r)
	})
}

// isWhitelisted 检查请求是否在公开标准豁免白名单中
func (sm *SignatureManager) isWhitelisted(path string, r *http.Request) bool {
	// 系统监控与静态文件
	if path == "/health" || path == "/llms.txt" || strings.HasSuffix(path, ".txt") {
		return true
	}
	// OIDC Discovery & JWKS
	if strings.HasPrefix(path, "/.well-known/") {
		return true
	}
	// 用户头像等静态上传资源
	if strings.HasPrefix(path, "/uploads/") {
		return true
	}
	// 开发者与 AI 文档
	if strings.HasPrefix(path, "/api/docs/") {
		return true
	}
	// OAuth 2.0 / OpenID Connect 国际标准公开协议端点（供第三方应用集成）
	if strings.HasPrefix(path, "/api/oauth/") {
		return true
	}
	// Agent 委托授权端点：由第三方 AI Agent 以 client 凭证直接调用，不携带内部签名头
	if strings.HasPrefix(path, "/api/agent-auth/") {
		return true
	}
	// 第三方社交登录浏览器重定向授权、绑定、回调与服务号 OAuth 中继（来自微信/GitHub等第三方平台直接 302 跳转）
	if path == "/api/social/wechat-oa-relay" || (strings.HasPrefix(path, "/api/social/") && (strings.HasSuffix(path, "/authorize") || strings.HasSuffix(path, "/callback") || strings.HasSuffix(path, "/link"))) {
		return true
	}
	// OIDC RP-Initiated 登出重定向端点
	if path == "/api/auth/logout" {
		return true
	}
	// 大文件/头像/Logo/数据库文件上传（multipart/form-data 流式传输，由登录 Session/Token 保护，免签名防内存激增与摘要不匹配）。
	// 注意：只豁免这三个显式路径，绝不按 Content-Type 全量放行——
	// 否则任何请求伪造一个 multipart/form-data 头即可绕过整条验签链路。
	if path == "/api/user/upload-avatar" || path == "/api/admin/apps/upload-logo" || path == "/api/admin/ip2region/upload" {
		return true
	}

	return false
}

func (sm *SignatureManager) buildSortedQuery(queryParams url.Values) string {
	if len(queryParams) == 0 {
		return ""
	}

	keys := make([]string, 0, len(queryParams))
	for k := range queryParams {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	var parts []string
	for _, k := range keys {
		vals := queryParams[k]
		for _, v := range vals {
			parts = append(parts, fmt.Sprintf("%s=%s", k, v))
		}
	}
	return strings.Join(parts, "&")
}
