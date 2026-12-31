package middleware

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

func TestSignatureMiddleware(t *testing.T) {
	signKey := "TEST_SSO_KEY_123456"
	sm := NewSignatureManager(signKey, 60, 120)

	// 模拟下游 handler
	okHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte(`{"success":true}`))
	})

	handler := sm.Middleware(okHandler)

	t.Run("白名单路径免签放行", func(t *testing.T) {
		whitelistedPaths := []string{
			"/health",
			"/llms.txt",
			"/.well-known/openid-configuration",
			"/.well-known/jwks.json",
			"/uploads/avatar_123.png",
			"/api/docs/ai",
			"/api/oauth/authorize",
			"/api/oauth/token",
			"/api/oauth/userinfo",
			"/api/social/github/callback",
			"/api/social/wechat/authorize",
			"/api/social/wechat/link",
			"/api/social/wechat-oa-relay",
			"/api/auth/logout",
			"/api/user/upload-avatar",
			"/api/admin/apps/upload-logo",
			"/api/admin/ip2region/upload",
		}

		for _, p := range whitelistedPaths {
			req := httptest.NewRequest(http.MethodGet, p, nil)
			rr := httptest.NewRecorder()
			handler.ServeHTTP(rr, req)
			if rr.Code != http.StatusOK {
				t.Errorf("Path %s 应被免签放行，但收到状态码: %d", p, rr.Code)
			}
		}
	})

	t.Run("缺少签名头拦截", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", bytes.NewBufferString(`{"username":"admin"}`))
		rr := httptest.NewRecorder()
		handler.ServeHTTP(rr, req)

		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("缺少签名应返回 401，实际返回: %d", rr.Code)
		}
	})

	t.Run("时间戳过期拦截", func(t *testing.T) {
		expiredTs := time.Now().Unix() - 100 // 超过 60 秒容差
		req := httptest.NewRequest(http.MethodGet, "/api/user/profile", nil)
		req.Header.Set("X-Timestamp", strconv.FormatInt(expiredTs, 10))
		req.Header.Set("X-Nonce", "nonce_expired_001")
		req.Header.Set("X-Signature", "some_signature")

		rr := httptest.NewRecorder()
		handler.ServeHTTP(rr, req)

		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("过期请求应返回 401，实际返回: %d", rr.Code)
		}
	})

	t.Run("合法签名通过与Nonce重复重放拦截", func(t *testing.T) {
		tsStr := strconv.FormatInt(time.Now().Unix(), 10)
		nonce := "unique_nonce_12345"
		token := "my_test_jwt_token"
		pathname := "/api/user/profile"
		query := ""
		bodyStr := `{"display_name":"NewName"}`

		// 计算 bodyHash
		bh := sha256.Sum256([]byte(bodyStr))
		bodyHash := hex.EncodeToString(bh[:])

		// 组装 payload
		payload := fmt.Sprintf("%s|%s|%s|%s|%s|%s", tsStr, nonce, token, pathname, query, bodyHash)
		h := hmac.New(sha256.New, []byte(signKey))
		h.Write([]byte(payload))
		signature := hex.EncodeToString(h.Sum(nil))

		// 第一次合法请求
		req1 := httptest.NewRequest(http.MethodPut, pathname, bytes.NewBufferString(bodyStr))
		req1.Header.Set("Authorization", "Bearer "+token)
		req1.Header.Set("X-Timestamp", tsStr)
		req1.Header.Set("X-Nonce", nonce)
		req1.Header.Set("X-Body-Hash", bodyHash)
		req1.Header.Set("X-Signature", signature)

		rr1 := httptest.NewRecorder()
		handler.ServeHTTP(rr1, req1)
		if rr1.Code != http.StatusOK {
			t.Fatalf("合法请求应该返回 200，实际返回: %d, body: %s", rr1.Code, rr1.Body.String())
		}

		// 第二次重放请求（相同 Nonce）
		req2 := httptest.NewRequest(http.MethodPut, pathname, bytes.NewBufferString(bodyStr))
		req2.Header.Set("Authorization", "Bearer "+token)
		req2.Header.Set("X-Timestamp", tsStr)
		req2.Header.Set("X-Nonce", nonce)
		req2.Header.Set("X-Body-Hash", bodyHash)
		req2.Header.Set("X-Signature", signature)

		rr2 := httptest.NewRecorder()
		handler.ServeHTTP(rr2, req2)
		if rr2.Code != http.StatusUnauthorized {
			t.Fatalf("重复 Nonce 应触发重放拦截返回 401，实际返回: %d", rr2.Code)
		}
	})

	t.Run("数据篡改拦截", func(t *testing.T) {
		tsStr := strconv.FormatInt(time.Now().Unix(), 10)
		nonce := "tamper_nonce_99999"
		token := ""
		pathname := "/api/auth/register"
		query := ""
		bodyStr := `{"username":"alice","password":"123"}`

		bh := sha256.Sum256([]byte(bodyStr))
		bodyHash := hex.EncodeToString(bh[:])

		payload := fmt.Sprintf("%s|%s|%s|%s|%s|%s", tsStr, nonce, token, pathname, query, bodyHash)
		h := hmac.New(sha256.New, []byte(signKey))
		h.Write([]byte(payload))
		signature := hex.EncodeToString(h.Sum(nil))

		// 篡改 body 为 `{"username":"hacker","password":"123"}`
		tamperedBody := `{"username":"hacker","password":"123"}`
		req := httptest.NewRequest(http.MethodPost, pathname, bytes.NewBufferString(tamperedBody))
		req.Header.Set("X-Timestamp", tsStr)
		req.Header.Set("X-Nonce", nonce)
		req.Header.Set("X-Body-Hash", bodyHash) // 传入的是原哈希
		req.Header.Set("X-Signature", signature)

		rr := httptest.NewRecorder()
		handler.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("数据被篡改应返回 401，实际返回: %d", rr.Code)
		}
	})

	t.Run("伪造multipart头不能绕过验签", func(t *testing.T) {
		// 历史缺陷回归：曾按 Content-Type 全量放行 multipart，
		// 导致任何请求带一个 multipart/form-data 头即可跳过整条验签链路。
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", bytes.NewBufferString(`{"username":"admin"}`))
		req.Header.Set("Content-Type", "multipart/form-data; boundary=----evil")
		rr := httptest.NewRecorder()
		handler.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("伪造 multipart 头的未签名请求应被 401 拦截，实际返回: %d", rr.Code)
		}
	})

	t.Run("白名单上传路径的multipart仍免签放行", func(t *testing.T) {
		for _, p := range []string{"/api/user/upload-avatar", "/api/admin/apps/upload-logo", "/api/admin/ip2region/upload"} {
			req := httptest.NewRequest(http.MethodPost, p, bytes.NewBufferString("------evil--"))
			req.Header.Set("Content-Type", "multipart/form-data; boundary=----evil")
			rr := httptest.NewRecorder()
			handler.ServeHTTP(rr, req)
			if rr.Code != http.StatusOK {
				t.Errorf("%s 属显式免签白名单，应放行，实际返回: %d", p, rr.Code)
			}
		}
	})
}

// TestNonceCacheBounded 验证洪水式唯一 Nonce 不会无限撑大缓存（内存有界），
// 且刚记录的 Nonce 重放拦截不受淘汰影响。
func TestNonceCacheBounded(t *testing.T) {
	sm := NewSignatureManager("TEST_KEY", 60, 120)
	sm.nonceMaxEntries = 100 // 缩小上限便于测试

	for i := 0; i < 1000; i++ {
		if !sm.recordNonce(fmt.Sprintf("flood_nonce_%d", i)) {
			t.Fatalf("全新 nonce flood_nonce_%d 应被接受", i)
		}
	}

	sm.nonceMu.RLock()
	size := len(sm.nonceCache)
	sm.nonceMu.RUnlock()
	if size > 100 {
		t.Fatalf("缓存应被限制在 100 条以内，实际 %d 条", size)
	}

	// 最后写入的 nonce 必然仍在缓存中（淘汰发生在写入前），重放必须被拦截
	if sm.recordNonce("flood_nonce_999") {
		t.Error("刚记录的 nonce 重复提交应判定为重放")
	}
}

// TestNonceExpiryAllowsReuse 验证 TTL 过期后的 Nonce 可再次使用（过期条目被正确回收）。
func TestNonceExpiryAllowsReuse(t *testing.T) {
	sm := NewSignatureManager("TEST_KEY", 60, 1) // TTL 1 秒

	if !sm.recordNonce("reuse_nonce") {
		t.Fatal("首次提交应被接受")
	}
	if sm.recordNonce("reuse_nonce") {
		t.Error("TTL 内重复提交应判定为重放")
	}
	time.Sleep(1100 * time.Millisecond)
	if !sm.recordNonce("reuse_nonce") {
		t.Error("过期后同名 nonce 应可复用")
	}
}
