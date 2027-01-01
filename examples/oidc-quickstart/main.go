package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// 零外部依赖的 SSO OIDC + PKCE (S256) 最小可运行接入示例。
// 演示流程：生成 state + PKCE -> 跳 SSO 授权 -> 回调换票 -> 读取 UserInfo (含 groups) -> 单点登出。
type flowState struct {
	verifier  string
	createdAt time.Time
}

const stateTTL = 10 * time.Minute

var (
	mu     sync.Mutex
	states = map[string]flowState{}
)

func pruneExpiredStatesLocked(now time.Time) {
	for k, v := range states {
		if now.Sub(v.createdAt) > stateTTL {
			delete(states, k)
		}
	}
}

func randBase64URL(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func pkceS256(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func main() {
	ssoBase := strings.TrimRight(envOr("SSO_BASE_URL", "http://127.0.0.1:3000"), "/")
	clientID := os.Getenv("SSO_CLIENT_ID")
	clientSecret := os.Getenv("SSO_CLIENT_SECRET")
	redirectURI := envOr("REDIRECT_URI", "http://127.0.0.1:9090/callback")
	listenAddr := envOr("LISTEN_ADDR", "127.0.0.1:9090")

	if clientID == "" {
		log.Fatal("请先设置环境变量 SSO_CLIENT_ID（以及机密客户端的 SSO_CLIENT_SECRET）")
	}

	http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, `<!doctype html><html lang="zh-CN"><body style="font-family:sans-serif;padding:40px">
<h2>SSO OIDC + PKCE 快速接入示例</h2>
<p>SSO 地址：<code>%s</code></p>
<p><a href="/login">点击使用 SSO 登录</a></p>
</body></html>`, html.EscapeString(ssoBase))
	})

	http.HandleFunc("/login", func(w http.ResponseWriter, r *http.Request) {
		state := randBase64URL(16)
		verifier := randBase64URL(32)
		challenge := pkceS256(verifier)

		now := time.Now()
		mu.Lock()
		pruneExpiredStatesLocked(now)
		states[state] = flowState{verifier: verifier, createdAt: now}
		mu.Unlock()

		q := url.Values{}
		q.Set("response_type", "code")
		q.Set("client_id", clientID)
		q.Set("redirect_uri", redirectURI)
		q.Set("scope", "openid profile email groups")
		q.Set("state", state)
		q.Set("code_challenge", challenge)
		q.Set("code_challenge_method", "S256")
		http.Redirect(w, r, ssoBase+"/api/oauth/authorize?"+q.Encode(), http.StatusFound)
	})

	http.HandleFunc("/callback", func(w http.ResponseWriter, r *http.Request) {
		code := r.URL.Query().Get("code")
		state := r.URL.Query().Get("state")
		if code == "" || state == "" {
			http.Error(w, "缺少 code 或 state 参数", http.StatusBadRequest)
			return
		}
		now := time.Now()
		mu.Lock()
		pruneExpiredStatesLocked(now)
		fs, ok := states[state]
		delete(states, state)
		mu.Unlock()
		if !ok || now.Sub(fs.createdAt) > stateTTL {
			http.Error(w, "state 无效或已过期", http.StatusBadRequest)
			return
		}

		// 1. 交换授权码获取 Token
		form := url.Values{}
		form.Set("grant_type", "authorization_code")
		form.Set("code", code)
		form.Set("redirect_uri", redirectURI)
		form.Set("client_id", clientID)
		if clientSecret != "" {
			form.Set("client_secret", clientSecret)
		}
		form.Set("code_verifier", fs.verifier)

		tokResp, err := http.PostForm(ssoBase+"/api/oauth/token", form)
		if err != nil {
			http.Error(w, "换取令牌失败: "+err.Error(), http.StatusBadGateway)
			return
		}
		defer tokResp.Body.Close()
		tokBody, _ := io.ReadAll(tokResp.Body)
		if tokResp.StatusCode != http.StatusOK {
			http.Error(w, fmt.Sprintf("令牌端点返回错误 (%d): %s", tokResp.StatusCode, string(tokBody)), http.StatusBadGateway)
			return
		}

		var tok struct {
			AccessToken string `json:"access_token"`
			IDToken     string `json:"id_token"`
		}
		_ = json.Unmarshal(tokBody, &tok)

		// 2. 调用 UserInfo 端点获取用户资料与 groups / roles
		req, _ := http.NewRequest(http.MethodGet, ssoBase+"/api/oauth/userinfo", nil)
		req.Header.Set("Authorization", "Bearer "+tok.AccessToken)
		uiResp, err := http.DefaultClient.Do(req)
		if err != nil {
			http.Error(w, "读取 UserInfo 失败: "+err.Error(), http.StatusBadGateway)
			return
		}
		defer uiResp.Body.Close()
		uiBody, _ := io.ReadAll(uiResp.Body)

		logoutURL := fmt.Sprintf("%s/api/auth/logout?post_logout_redirect_uri=%s",
			ssoBase, url.QueryEscape("http://"+listenAddr+"/"))
		if tok.IDToken != "" {
			logoutURL += "&id_token_hint=" + url.QueryEscape(tok.IDToken)
		}

		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, `<!doctype html><html lang="zh-CN"><body style="font-family:sans-serif;padding:40px">
<h2>登录成功</h2>
<pre style="background:#f5f5f5;padding:16px;border-radius:8px;overflow:auto">%s</pre>
<p><a href="%s">发起 OIDC 单点登出</a></p>
</body></html>`, html.EscapeString(string(uiBody)), html.EscapeString(logoutURL))
	})

	log.Printf("OIDC 快速示例已启动: http://%s （回调地址: %s）", listenAddr, redirectURI)
	log.Fatal(http.ListenAndServe(listenAddr, nil))
}

func envOr(k, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return fallback
}
