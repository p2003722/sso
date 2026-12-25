---
name: oidc-sso-client-integration
description: Guides client applications on how to integrate with the SSO Portal using standard OAuth 2.0 and OpenID Connect (OIDC) protocols. Covers login flows, token exchange, user info retrieval, token revocation, and Back-channel Single Logout (SLO).
---

# OIDC SSO Client Integration Skill

本技能文档旨在帮助客户端应用快速接入并集成 **SSO 统一身份认证系统**，实现单点登录（SSO）与单点登出（SLO）。

---

## 📌 OIDC 发现元数据 (Discovery Metadata)

在开始开发前，您的客户端应用可以通过访问以下公开端点获取系统的完整 OIDC 配置参数：
* **元数据配置 URL**：`https://your-sso-domain.com/.well-known/openid-configuration`
* **JWKS 公钥集合 URL**：`https://your-sso-domain.com/.well-known/jwks.json`

---

## 🔄 核心集成步骤

```mermaid
sequenceDiagram
    participant ClientApp as 客户端应用 (Client)
    participant Browser as 用户浏览器 (User)
    participant SSO as SSO 认证中心
    
    Browser->>ClientApp: 1. 点击“使用 SSO 登录”
    ClientApp-->>Browser: 2. 重定向到授权地址 (/api/oauth/authorize)
    Browser->>SSO: 3. 用户登录并确认授权
    SSO-->>Browser: 4. 携带 Code 重定向回客户端
    Browser->>ClientApp: 5. 访问 Redirect URI 并携带 Code
    ClientApp->>SSO: 6. 后端请求换取令牌 (/api/oauth/token)
    SSO-->>ClientApp: 7. 返回 Access Token & ID Token
    ClientApp->>SSO: 8. 请求用户信息 (/api/oauth/userinfo)
    SSO-->>ClientApp: 9. 返回 OIDC 格式用户信息
    ClientApp-->>Browser: 10. 本地会话建立，登录成功
```

### 1. 引导用户至授权端点 (Authorize)
客户端需要生成一个认证中心重定向链接，引导用户浏览器跳转：
* **端点 URL**：`https://your-sso-domain.com/api/oauth/authorize`
* **请求方法**：`GET`
* **必要参数**：
  * `client_id` (string): 注册应用时分配的唯一 ID。
  * `redirect_uri` (string): 授权成功后重定向的回调 URL（必须与应用管理中登记的 URL 完全一致）。
  * `response_type` (string): 固定填写 `code`。
  * `scope` (string): 权限范围，推荐填 `openid profile email`。
  * `state` (string): 随机字符串，防范 CSRF 攻击。
  * `code_challenge` / `code_challenge_method` (可选): PKCE 校验流程（SPAs/移动端必填，Method 填 `S256`）。

### 2. 回调换取 Access Token (Token)
当用户同意授权后，浏览器重定向回您的 `redirect_uri` 并携带临时授权码 `code` 和 `state`。您的应用后端需要向令牌端点发起 POST 请求：
* **端点 URL**：`https://your-sso-domain.com/api/oauth/token`
* **Content-Type**：`application/x-www-form-urlencoded`
* **必要参数**：
  * `grant_type`: 固定填写 `authorization_code`。
  * `code`: 接收到的临时授权码。
  * `redirect_uri`: 回调地址。
  * `client_id`: 客户端 ID。
  * `client_secret` (Web应用必填): 客户端密钥。

### 3. 获取用户基本信息 (UserInfo)
携带上一步获取的 `access_token` 向认证中心请求用户档案信息：
* **端点 URL**：`https://your-sso-domain.com/api/oauth/userinfo`
* **请求头**：`Authorization: Bearer YOUR_ACCESS_TOKEN`
* **响应格式 (OIDC 标准)**：
  ```json
  {
    "sub": "usr_9a82b3c7d8",
    "id": "usr_9a82b3c7d8",
    "user_id": "usr_9a82b3c7d8",
    "preferred_username": "usr_9a82b3c7d8",
    "username": "usr_9a82b3c7d8",
    "login": "usr_9a82b3c7d8",
    "name": "张三",
    "nickname": "张三",
    "email": "zhangsan@example.com",
    "email_verified": true,
    "picture": "https://your-sso-domain.com/uploads/avatar_zhangsan.png"
  }
  ```

---

## 🚪 单点登出与撤销 (Single Logout & Revoke)

本认证中心支持标准的单点登出，确保当用户在任意一侧登出时，全局所有会话同步失效：

### 1. 主动登出 (RP-Initiated Logout)
当用户在客户端应用内点击“退出”时，客户端应重定向用户到登出端点：
* **端点 URL**：`https://your-sso-domain.com/api/auth/logout`
* **推荐参数**：
  * `post_logout_redirect_uri`: 登出成功后期望重定向回的地址。
  * `client_id`: 客户端 ID。
  * `id_token_hint`: 用户的原始 ID Token（可选，防钓鱼安全凭证）。

### 2. 接入单点下线推送 (Back-channel Logout)
为了接收来自认证中心发起的“被动下线”推送（如管理员在后台强退设备、或用户在其他应用执行退出）：
1. 在 **“应用管理”** 中，为您的应用配置 `Back-channel Logout URI`。
2. 在该端点编写后端接口（`POST` 方法），接收认证中心发来的请求。请求体会携带一个包含 `logout_token` 的 Form 参数。
3. 您的后端校验该 `logout_token`（标准的 RS256 签名 JWT），解析其中的 `sub`（用户ID）或 `sid`（会话ID），并将对应的本地会话标记为销毁或失效。

### 3. Token 校验 (Token Introspection)
子应用可以通过 Introspection 端点验证 Token 的有效性：
* **端点 URL**：`https://your-sso-domain.com/api/oauth/introspect`
* **请求方法**：`POST`
* **认证要求**：必须携带客户端认证（Basic Auth 或 form body 的 `client_id` + `client_secret`）
* **请求参数**：
  * `token` (string): 需要校验的 Access Token 或 Refresh Token
* **响应示例**：
  ```json
  {
    "active": true,
    "sub": "usr_9a82b3c7d8",
    "username": "zhangsan",
    "client_id": "client_123",
    "exp": 1704067200
  }
  ```

### 4. Token 撤销 (Token Revocation)
主动废弃指定的 Refresh Token：
* **端点 URL**：`https://your-sso-domain.com/api/oauth/token/revoke`
* **请求方法**：`POST`
* **认证要求**：必须携带客户端认证（Basic Auth 或 form body 的 `client_id` + `client_secret`）
* **请求参数**：
  * `token` (string): 需要撤销的 Refresh Token

---

## 💻 极速配置与集成示例

### JavaScript (Next.js / Auth.js)
```javascript
import NextAuth from "next-auth";

export const authOptions = {
  providers: [
    {
      id: "sso-portal",
      name: "统一身份认证中心",
      type: "oauth",
      authorization: {
        url: "https://your-sso-domain.com/api/oauth/authorize",
        params: { scope: "openid profile email" }
      },
      token: "https://your-sso-domain.com/api/oauth/token",
      userinfo: "https://your-sso-domain.com/api/oauth/userinfo",
      clientId: process.env.SSO_CLIENT_ID,
      clientSecret: process.env.SSO_CLIENT_SECRET,
      profile(profile) {
        return {
          id: profile.sub,
          name: profile.name,
          email: profile.email,
          image: profile.picture,
          username: profile.preferred_username,
        };
      },
    },
  ],
};
export default NextAuth(authOptions);
```

### Python (Requests 流程)
```python
import requests

# 1. 换取 Token
token_url = "https://your-sso-domain.com/api/oauth/token"
token_data = {
    "grant_type": "authorization_code",
    "code": "RECEIVED_AUTHORIZATION_CODE",
    "redirect_uri": "https://your-app.com/callback",
    "client_id": "YOUR_CLIENT_ID",
    "client_secret": "YOUR_CLIENT_SECRET"
}
tokens = requests.post(token_url, data=token_data).json()
access_token = tokens.get("access_token")

# 2. 获取用户数据
userinfo = requests.get(
    "https://your-sso-domain.com/api/oauth/userinfo",
    headers={"Authorization": f"Bearer {access_token}"}
).json()
print(f"用户 {userinfo['name']} 已登录！")
```

---

## 📱 微信小程序 / 原生 App 接入（推荐 SDK）

标准 OIDC 授权码流程面向浏览器；**小程序与原生 App 请优先使用官方 SDK 或下方 REST 端点**，可省去自建后端与 AppSecret 下发。

| 目标端 | 用法 |
| :--- | :--- |
| 微信小程序 / uni-app / H5 / React Native / Node | `sdk/miniapp/`（`sso-miniapp-sdk`，零依赖 TS，ESM + CJS + d.ts） |
| iOS / Android / Flutter | 直接调用 REST，示例见 `sdk/docs/REST.md` |

### 1. 小程序登录（服务端代换 unionid）

```http
POST https://your-sso-domain.com/api/miniapp/login
Content-Type: application/json

{ "client_id": "YOUR_CLIENT_ID", "code": "<wx.login() 的 code>", "phone_code": "<可选>", "nickname": "<可选>" }
```

三态响应（与 `/api/auth/miniapp/exchange` 完全一致，额外返回 `unionid`；身份判定只用 unionid，小程序未绑开放平台拿不到 unionid 时返回明确配置错误，不降级 openid）：

> ⚠️ **接口安全签名**：裸 HTTP 调用 `/api/*` 业务接口（免签白名单除外，`/api/oauth/*` 与三个 multipart 上传等免签）必须携带 `X-Timestamp` / `X-Nonce` / `X-Signature` / `X-Body-Hash` 请求头（HMAC-SHA256 防篡改防重放），算法与示例见 `sdk/docs/REST.md`「接口安全签名」章节；官方 SDK（小程序 / Web）自动加签。

```jsonc
{ "registered": true,  "authorized": true,  "access_token": "eyJ...", "refresh_token": "...", "user": { } }
{ "registered": false, "authorized": false, "temp_token": "...", "bind_url": "https://.../social-bind?..." }
{ "registered": true,  "authorized": false, "consent_token": "...", "consent_url": "https://.../consent?..." }
```

SDK 写法：

```js
const { SSOClient } = require('sso-miniapp-sdk');
const sso = new SSOClient({ baseUrl: 'https://your-sso-domain.com', clientId: 'YOUR_CLIENT_ID' });

const result = await sso.login();          // 自动调用 wx.login
if (result.status === 'authorized') {
  await sso.updateProfile({ username: 'new_name', displayName: '新昵称' });
} else {
  // 用 web-view 打开 result.bindUrl / result.consentUrl，回到小程序后重新 login()
}
```

### 2. 微信手机号快捷绑定

```http
POST https://your-sso-domain.com/api/miniapp/phone-bind
Authorization: Bearer <access_token>
Content-Type: application/json

{ "client_id": "YOUR_CLIENT_ID", "code": "<button open-type=getPhoneNumber 下发的 code>" }
```

返回 `{ "success": true, "phone": "13800000000", "phone_verified": true }`；号码被其他账号占用返回 **409**，code 失效返回 **400**。

### 3. 资料维护（Bearer 直接复用通用接口）

```http
GET  /api/user/profile
PUT  /api/user/profile          { "username": "...", "display_name": "...", "avatar_url": "..." }
POST /api/user/upload-avatar     multipart，字段名 avatar
GET  /api/user/sessions          DELETE /api/user/sessions/{id}
POST /api/oauth/token            grant_type=refresh_token（refresh_token 会轮换，必须持久化新值）
```

### 4. 服务端准备（管理后台）

1. 应用管理 → 编辑应用 → 填写**微信小程序 AppID / AppSecret**（AES-256-GCM 加密存储，接口只回传掩码）；也可在「系统设置 → 微信小程序」配置全局兜底凭据；
2. 应用类型建议设为**公开客户端**（`is_confidential=false`），小程序内无法安全保存 client_secret；
3. 需要零点击建号时开启**微信免密无感登录（自动建号）**；
4. 微信公众平台登记 **request 合法域名**（HTTPS）。

---

## 🤖 设备授权 (RFC 8628) 与 Agent 委托授权

> **重要提示**：SSO 门户公共导航**不放置** `/device` 与 `/agent-delegations` 的开放入口，这两个确认页面始终可用，请由你的应用/CLI 直接把接口返回的链接展示或打开给用户。

### 1. 设备授权模式（RFC 8628 — CLI / 无屏设备 / Agent）

1. **发起取码**（机密客户端须携带 `Authorization: Basic` 或 form 中的 `client_secret`）：
   ```http
   POST https://your-sso-domain.com/api/oauth/device_authorization
   Content-Type: application/x-www-form-urlencoded

   client_id=YOUR_CLIENT_ID&scope=openid+profile
   ```
   响应包含 `device_code`、`user_code`、`verification_uri`（`{BASE_URL}/device`）及 `verification_uri_complete`（`{BASE_URL}/device?user_code=XXXX-XXXX`）。
2. **引导用户确认**：应用在终端/界面打印或生成二维码，让用户打开 `verification_uri_complete` 登录 SSO 后确认。
3. **轮询换令牌**：按 `interval` 秒（默认 5s）调用：
   ```http
   POST https://your-sso-domain.com/api/oauth/token
   Content-Type: application/x-www-form-urlencoded

   grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code=DEVICE_CODE&client_id=YOUR_CLIENT_ID
   ```
   未确认前返回 `authorization_pending`，过快返回 `slow_down`（间隔 +5s），拒绝返回 `access_denied`，过期返回 `expired_token`。

### 2. Agent 委托授权（人机协同实时确认）

当 AI Agent 需要**代表用户执行敏感操作**时使用本流程。返回的 JWT 含 `sub`（用户）与 `act.sub`（Agent client_id）。

1. **发起委托请求**（请求体为 JSON，**客户端凭证必须通过 HTTP Basic Auth 或 URL 参数传递**，不能放 JSON body 中）：
   ```http
   POST https://your-sso-domain.com/api/agent-auth/request
   Authorization: Basic <base64(client_id:client_secret)>
   Content-Type: application/json

   {
     "target_email": "user@example.com",
     "action": "代表用户提交订单 #12345",
     "scopes": "payment.execute"
   }
   ```
   系统向用户下发 6 位确认码（短信优先、回落邮件），响应返回 `delegation_id`、`verification_uri`（`{BASE_URL}/agent-delegations`）、`expires_in`、`interval`。
2. **引导用户批准**：让用户打开响应中的 `verification_uri`，输入 6 位确认码点击批准（连续错 5 次锁定）。
3. **轮询领取令牌**（同样须携带 `Authorization: Basic`）：
   ```http
   POST https://your-sso-domain.com/api/agent-auth/poll
   Authorization: Basic <base64(client_id:client_secret)>
   Content-Type: application/json

   { "delegation_id": "..." }
   ```
   批准后原子性一次性返回有效期 10 分钟的窄范围委托令牌。

---

## 💳 支付订单聚合（PayGate 联动）

若系统已联调 PayGate 统一支付网关：
1. PayGate 控制台「系统设置 → SSO 订单查询」开启开关并生成共享签名密钥（≥32 字符）；
2. SSO 管理后台「系统设置 → 支付网关 (PayGate)」开启开关、填写 PayGate 根地址与同一把密钥；
3. 下游应用创建支付订单时传入 `"buyer_sub": user.sub`（OIDC `sub` UUID），用户即可在 SSO「付款与订单」（`/orders`）汇总查看本人订单与退款进度。

---

## ⚠️ 常见故障排查 (Troubleshooting)

* **`invalid redirect_uri`**：
  * 原因：传入的 `redirect_uri` 与应用注册时填写的 URL 不一致。
  * 解决：检查协议（HTTP vs HTTPS）、端口、路径尾部斜杠，确保配置字符与传参精准匹配。
* **`invalid_grant (code expired)`**：
  * 原因：临时授权码 `code` 只能被消费一次且生命周期极短（通常为 5 分钟）。
  * 解决：检查代码中是否无意中发起了两次 `/api/oauth/token` 交换请求，确保同一个 Code 仅消费一次。
* **`token verification failed`**：
  * 原因：RS256 非对称公钥未同步。
  * 解决：访问 `jwks.json` 地址验证公钥，确保校验逻辑定时刷新公钥缓存（默认每 24 小时或在校验失败时重新拉取）。
* **`invalid_client (401 Unauthorized)`**：
  * 原因：Token Introspection 或 Revocation 请求未携带客户端认证。
  * 解决：在请求中添加 Basic Auth 头（`Authorization: Basic base64(client_id:client_secret)`）或在 form body 中包含 `client_id` 和 `client_secret`。
* **小程序登录报「该应用尚未配置微信小程序凭据」**：
  * 原因：应用未配置小程序 AppID / AppSecret，且系统设置中也没有全局兜底凭据。
  * 解决：管理后台「应用管理 → 编辑应用 → 微信小程序凭据」填写，或在「系统设置 → 微信小程序」配置全局凭据。
* **小程序登录报「机密客户端需要 client_secret」**：
  * 原因：应用被创建为机密客户端（`is_confidential=true`）。
  * 解决：把应用改为公开客户端；小程序包体可被反编译，切勿在客户端内置 client_secret。
* **手机号绑定返回 409**：该手机号已绑定其他 SSO 账号，需先解绑或改用其他号码。
* **多次频繁要求进行两步验证 (2FA)**：
  * 原因：SSO 认证中心默认开启了“智能风控模式”（三档设置中的智能模式）。如果用户清理了浏览器 Cookie（导致 `device_id` 丢失）或频繁异地切换 IP，系统会判定发生了“新设备”或“异地登录”从而触发 2FA。
  * 解决：检查浏览器 Cookie 是否被第三方安全软件拦截；在局域网内测试时，系统将自动把内网网段判定为本地放行。如确实有免验诉求，可在个人资料中心直接切换为“已关闭 (登录免验)”模式。
