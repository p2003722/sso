package handler

import (
	"bytes"
	"errors"
	"html/template"
	"net/http"
	"net/url"
	"strings"
)

var browserErrorTemplate = template.Must(template.New("browser_error").Parse(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>{{.Title}} · 账号中心</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
      background: #f0f4f9;
      color: #1f1f1f;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: #ffffff;
      border: 1px solid #e1e5ea;
      border-radius: 20px;
      padding: 32px 28px;
      text-align: center;
      box-shadow: 0 12px 32px rgba(17, 24, 39, 0.06);
    }
    .badge {
      width: 52px;
      height: 52px;
      margin: 0 auto 16px;
      border-radius: 14px;
      background: #fce8e6;
      color: #c5221f;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 24px;
      font-weight: 700;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 20px;
      font-weight: 600;
      line-height: 1.35;
    }
    .desc {
      margin: 0 0 24px;
      font-size: 14px;
      line-height: 1.6;
      color: #444746;
      word-break: break-word;
    }
    .btn {
      display: inline-flex;
      min-width: 160px;
      height: 42px;
      padding: 0 24px;
      align-items: center;
      justify-content: center;
      border-radius: 9999px;
      background: #0b57d0;
      color: #ffffff;
      font-size: 14px;
      font-weight: 500;
      text-decoration: none;
    }
    @media (prefers-color-scheme: dark) {
      body {
        background: #0f1115;
        color: #e3e3e3;
      }
      .card {
        background: #17191e;
        border-color: rgba(255, 255, 255, 0.12);
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
      }
      .badge {
        background: rgba(242, 139, 130, 0.16);
        color: #f28b82;
      }
      .desc {
        color: #b0b3b8;
      }
      .btn {
        background: #8ab4f8;
        color: #0b1628;
      }
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge" aria-hidden="true">!</div>
    <h1>{{.Title}}</h1>
    <p class="desc">{{.Detail}}</p>
    {{if .BackURL}}
    <a class="btn" href="{{.BackURL}}">返回账号中心</a>
    {{end}}
  </main>
</body>
</html>`))

// wantsBrowserHTML 判断当前请求是否来自希望渲染 HTML 页面的浏览器直达访问。
func wantsBrowserHTML(r *http.Request) bool {
	if r == nil {
		return false
	}
	return strings.Contains(strings.ToLower(r.Header.Get("Accept")), "text/html")
}

// renderBrowserErrorPage 为浏览器直达/回调端点渲染暗色自适应中文 HTML 错误页，
// 避免在用户面前暴露冷冰冰的裸 JSON 白页。
func renderBrowserErrorPage(w http.ResponseWriter, status int, title, detail, backURL string) {
	safeBack := ""
	trimmed := strings.TrimSpace(backURL)
	if trimmed != "" {
		if u, err := url.Parse(trimmed); err == nil && (u.Scheme == "http" || u.Scheme == "https" || (u.Scheme == "" && strings.HasPrefix(trimmed, "/"))) {
			safeBack = trimmed
		}
	}
	var buf bytes.Buffer
	err := browserErrorTemplate.Execute(&buf, struct {
		Title   string
		Detail  string
		BackURL string
	}{
		Title:   title,
		Detail:  detail,
		BackURL: safeBack,
	})
	if err != nil {
		writeJSON(w, status, map[string]string{"error": detail})
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_, _ = w.Write(buf.Bytes())
}

// isMaxBytesError 检查错误链是否包含 *http.MaxBytesError。
func isMaxBytesError(err error) bool {
	var maxBytesErr *http.MaxBytesError
	return errors.As(err, &maxBytesErr)
}

// isSafeLocalRedirectPath 验证 redirect 参数是否为合法站内相对路径（禁 //、\ 与控制字符）。
func isSafeLocalRedirectPath(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 2048 {
		return false
	}
	if strings.ContainsAny(trimmed, "\\\r\n\t\x00") {
		return false
	}
	if strings.HasPrefix(trimmed, "/") && !strings.HasPrefix(trimmed, "//") {
		return true
	}
	return false
}

// mapSocialOAuthError将常见第三方 OAuth 英文错误码转换为友好中文说明。
func mapSocialOAuthError(errCode string) string {
	switch strings.ToLower(strings.TrimSpace(errCode)) {
	case "access_denied":
		return "您已取消授权，可重新发起登录"
	case "invalid_request":
		return "授权请求参数无效，请重新发起"
	case "invalid_scope":
		return "授权范围配置异常，请联系管理员"
	case "temporarily_unavailable", "server_error":
		return "第三方登录服务暂时不可用，请稍后再试"
	default:
		return "第三方登录失败，请稍后重试"
	}
}
