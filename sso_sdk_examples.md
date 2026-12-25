# SSO (用户中心) 极简客户端集成 SDK 示例

由于本系统完全兼容标准的 **OAuth 2.0 与 OIDC (OpenID Connect)** 协议，因此在绝大多数语言中，您**直接使用成熟的开源标准 SDK**（如 Go 的 `golang.org/x/oauth2` 或 NodeJS 的 `openid-client`）是最佳且最安全的实践。

为了让您自己开发的新应用能以最快速度完成对接，下面为您提供两套**极简、无第三方重度依赖**的开箱即用集成 SDK（Helper 类）代码，分别针对 **Node.js/TypeScript** 和 **Go 语言**。

> **❗ 升级注意**：自 v2.0 起，Token Introspection (`/api/oauth/introspect`) 和 Token Revocation (`/api/oauth/token/revoke`) 端点**必须携带客户端认证**（Basic Auth 或 form body 中的 client_id + client_secret）。请确保子应用已更新 SDK 调用。

> **📱 小程序 / 原生 App 请看这里**：微信小程序、uni-app、H5、React Native 请使用官方 SDK [`sdk/miniapp/`](./sdk/README.md)（零依赖 TypeScript，内置令牌续期与三态登录处理）；iOS / Android / Flutter 请参考 [`sdk/docs/REST.md`](./sdk/docs/REST.md)。下面两套 Helper 面向的是**标准 Web 后端**的授权码 + PKCE 流程。

---

## 1. Node.js / TypeScript 极简集成 SDK

这是一个单文件 Client，仅使用原生的 `fetch` 接口，无任何第三方包依赖，适用于 Next.js、Express、Koa 等任何 Node.js 运行环境。

```typescript
// sso-client.ts

export interface SSOSession {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
}

export interface SSOUser {
  sub: string;         // 用户唯一ID
  username: string;    // 用户名
  email: string;       // 邮箱
  email_verified: boolean;
  display_name: string; // 昵称
  avatar_url: string;  // 头像地址
}

export class SSOClient {
  private ssoUrl: string;
  private clientId: string;
  private clientSecret: string;
  private redirectUri: string;

  constructor(config: {
    ssoUrl: string;       // SSO 系统公网地址，如 'https://sso.example.com'
    clientId: string;
    clientSecret: string;
    redirectUri: string;  // 您应用的登录回调地址
  }) {
    this.ssoUrl = config.ssoUrl.replace(/\/$/, '');
    this.clientId = config.clientId;
    this.clientSecret = config.clientSecret;
    this.redirectUri = config.redirectUri;
  }

  /**
   * 1. 获取 SSO 授权跳转 URL（重定向引导用户去登录）
   * @param state 防伪防跨站请求伪造随机码
   */
  getAuthorizeUrl(state: string = 'random_state'): string {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: 'openid profile email',
      state: state,
    });
    return `${this.ssoUrl}/api/oauth/authorize?${params.toString()}`;
  }

  /**
   * 2. 用登录成功后带回的 code 兑换 Access Token
   * @param code 授权码
   */
  async exchangeCodeForToken(code: string): Promise<SSOSession> {
    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      code: code,
      redirect_uri: this.redirectUri,
    });

    const res = await fetch(`${this.ssoUrl}/api/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error_description || err.error || '换取 Token 失败');
    }

    const data = await res.json();
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in,
    };
  }

  /**
   * 3. 使用 Access Token 获取登录用户信息
   * @param accessToken 访问令牌
   */
  async getUserInfo(accessToken: string): Promise<SSOUser> {
    const res = await fetch(`${this.ssoUrl}/api/oauth/userinfo`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!res.ok) {
      throw new Error('获取用户信息失败，Token 可能已失效');
    }

    return await res.json();
  }

  /**
   * 4. 使用 Refresh Token 静默续期获取新的 Access Token
   */
  async refreshSession(refreshToken: string): Promise<SSOSession> {
    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: refreshToken,
    });

    const res = await fetch(`${this.ssoUrl}/api/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });

    if (!res.ok) {
      throw new Error('会话续期失败，请重新登录');
    }

    const data = await res.json();
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || refreshToken,
      expiresIn: data.expires_in,
    };
  }

  /**
   * 5. 验证 Token 是否有效（Token Introspection）
   * 需要客户端认证
   */
  async introspectToken(token: string): Promise<{ active: boolean; sub?: string; username?: string; exp?: number }> {
    const params = new URLSearchParams({ token });
    const credentials = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');

    const res = await fetch(`${this.ssoUrl}/api/oauth/introspect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': `Basic ${credentials}`,
      },
      body: params.toString(),
    });

    if (!res.ok) {
      throw new Error('Token 验证失败');
    }
    return await res.json();
  }

  /**
   * 6. 撤销 Token（Token Revocation）
   * 需要客户端认证
   */
  async revokeToken(token: string): Promise<void> {
    const params = new URLSearchParams({ token });
    const credentials = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');

    await fetch(`${this.ssoUrl}/api/oauth/token/revoke`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': `Basic ${credentials}`,
      },
      body: params.toString(),
    });
  }
}
```

---

## 2. Go 语言极简集成 SDK

这是一个纯 Go 结构体客户端，仅使用标准库 `net/http`，零第三方包依赖，适用于 Gin、Fiber、Go 纯标准 HTTP 库等任何 Go 后端应用。

```go
// sso_client.go

package sso

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type SSOSession struct {
	AccessToken  string    `json:"access_token"`
	RefreshToken string    `json:"refresh_token"`
	ExpiresIn    int       `json:"expires_in"`
}

type SSOUser struct {
	Sub           string `json:"sub"`
	Username      string `json:"username"`
	Email         string `json:"email"`
	EmailVerified bool   `json:"email_verified"`
	DisplayName   string `json:"display_name"`
	AvatarURL     string `json:"avatar_url"`
}

type SSOClient struct {
	SSOURL       string // SSO地址，如 "https://sso.example.com"
	ClientID     string
	ClientSecret string
	RedirectURI  string // 应用回调地址
	httpClient   *http.Client
}

func NewSSOClient(ssoURL, clientID, clientSecret, redirectURI string) *SSOClient {
	return &SSOClient{
		SSOURL:       strings.TrimSuffix(ssoURL, "/"),
		ClientID:     clientID,
		ClientSecret: clientSecret,
		RedirectURI:  redirectURI,
		httpClient:   &http.Client{Timeout: 10 * time.Second},
	}
}

// 1. 获取授权页面跳转 URL
func (c *SSOClient) GetAuthorizeURL(state string) string {
	val := url.Values{}
	val.Set("client_id", c.ClientID)
	val.Set("redirect_uri", c.RedirectURI)
	val.Set("response_type", "code")
	val.Set("scope", "openid profile email")
	val.Set("state", state)
	return fmt.Sprintf("%s/api/oauth/authorize?%s", c.SSOURL, val.Encode())
}

// 2. 用授权码 code 兑换 Token
func (c *SSOClient) ExchangeCode(code string) (*SSOSession, error) {
	val := url.Values{}
	val.Set("grant_type", "authorization_code")
	val.Set("client_id", c.ClientID)
	val.Set("client_secret", c.ClientSecret)
	val.Set("code", code)
	val.Set("redirect_uri", c.RedirectURI)

	resp, err := c.httpClient.PostForm(c.SSOURL+"/api/oauth/token", val)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		var errResp map[string]string
		json.NewDecoder(resp.Body).Decode(&errResp)
		if desc, ok := errResp["error_description"]; ok {
			return nil, errors.New(desc)
		}
		return nil, fmt.Errorf("exchange token status code: %d", resp.StatusCode)
	}

	var session SSOSession
	if err := json.NewDecoder(resp.Body).Decode(&session); err != nil {
		return nil, err
	}
	return &session, nil
}

// 3. 使用 Access Token 获取用户信息
func (c *SSOClient) GetUserInfo(accessToken string) (*SSOUser, error) {
	req, err := http.NewRequest("GET", c.SSOURL+"/api/oauth/userinfo", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("get user info status code: %d", resp.StatusCode)
	}

	var user SSOUser
	if err := json.NewDecoder(resp.Body).Decode(&user); err != nil {
		return nil, err
	}
	return &user, nil
}

// 4. 验证 Token 是否有效（Token Introspection，需要客户端认证）
func (c *SSOClient) IntrospectToken(token string) (map[string]interface{}, error) {
	val := url.Values{}
	val.Set("token", token)

	req, err := http.NewRequest("POST", c.SSOURL+"/api/oauth/introspect", strings.NewReader(val.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.SetBasicAuth(c.ClientID, c.ClientSecret)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var result map[string]interface{}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return result, nil
}

// 5. 撤销 Token（Token Revocation，需要客户端认证）
func (c *SSOClient) RevokeToken(token string) error {
	val := url.Values{}
	val.Set("token", token)

	req, err := http.NewRequest("POST", c.SSOURL+"/api/oauth/token/revoke", strings.NewReader(val.Encode()))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.SetBasicAuth(c.ClientID, c.ClientSecret)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	return nil
}
```

---

## 三、设备授权模式 (RFC 8628) 与 Agent 委托授权

> 门户公共导航不再开放 `/device` 与 `/agent-delegations` 入口，请应用在需要时直接引导用户打开接口返回的 `verification_uri_complete` 或 `verification_uri`。

### 1. RFC 8628 设备授权（CLI / 无屏终端）

```bash
# 第一步：获取设备码与用户码
curl -X POST https://your-sso-domain.com/api/oauth/device_authorization \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "client_id=YOUR_CLIENT_ID&scope=openid+profile"

# 引导用户在浏览器打开响应中的 verification_uri_complete
# （如 https://your-sso-domain.com/device?user_code=WDJB-MJHT）

# 第二步：按 interval 秒轮询换取令牌
curl -X POST https://your-sso-domain.com/api/oauth/token \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code=DEVICE_CODE&client_id=YOUR_CLIENT_ID"
```

### 2. Agent 委托授权（机密客户端须使用 HTTP Basic Auth）

```bash
# 第一步：发起委托（注意：client 凭证通过 Basic Auth 请求头传递，不要写进 JSON body）
curl -X POST https://your-sso-domain.com/api/agent-auth/request \
  -u "YOUR_CLIENT_ID:YOUR_CLIENT_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "target_email": "user@example.com",
    "action": "代表用户审批单据 #1024",
    "scopes": "approval.execute"
  }'

# 响应返回 delegation_id 与 verification_uri（https://your-sso-domain.com/agent-delegations）
# 引导用户打开 verification_uri 并输入短信/邮件收到的 6 位确认码

# 第二步：轮询领取短时效委托令牌（JWT 含 act.sub 标识 Agent）
curl -X POST https://your-sso-domain.com/api/agent-auth/poll \
  -u "YOUR_CLIENT_ID:YOUR_CLIENT_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"delegation_id": "DELEGATION_ID"}'
```

---

## 四、PayGate 支付订单聚合（`buyer_sub`）

下游应用向 PayGate 创建支付订单时，传入当前 SSO 登录用户的 `sub`（即 OIDC UserInfo 返回的 `sub` 字段，不可变 UUID）作为 `buyer_sub`：

```json
{
  "merchant_order_no": "M202612260001",
  "amount": 1990,
  "subject": "专业版月度会员",
  "scene": "native",
  "buyer_sub": "oidc_user_sub_uuid"
}
```

并在 PayGate「系统设置 → SSO 订单查询」与 SSO「系统设置 → 支付网关 (PayGate)」配置同一把共享签名密钥后，用户即可在 SSO「付款与订单」（`/orders`）统一查看各应用支付记录、退款进度并继续支付待付款订单。

