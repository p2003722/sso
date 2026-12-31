package handler

import (
	"net/http"
	"strings"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"gorm.io/gorm"
)

// DocsHandler provides integration documentation endpoints optimized for AI agents and developers.
type DocsHandler struct {
	db  *gorm.DB
	cfg *config.Config
}

// NewDocsHandler creates a new DocsHandler instance.
func NewDocsHandler(db *gorm.DB, cfg *config.Config) *DocsHandler {
	return &DocsHandler{
		db:  db,
		cfg: cfg,
	}
}

// HandleAIDocs renders a comprehensive, AI-friendly Markdown document detailing all SSO integration protocols.
// Route: GET /api/docs/ai, GET /llms.txt, GET /api/docs/integration
func (h *DocsHandler) HandleAIDocs(w http.ResponseWriter, r *http.Request) {
	baseURL := strings.TrimRight(database.GetSetting(h.db, "frontend_url", h.cfg.FrontendURL), "/")
	if baseURL == "" {
		baseURL = "http://localhost:3000"
	}

	docTemplate := `# SSO 统一认证中心集成与接入指南 (AI & Developer Documentation)

> **版本 (Version)**: 2.4.0  
> **服务协议 (Protocol)**: OAuth 2.0 / OpenID Connect (OIDC) / Device Authorization Grant (RFC 8628) / 微信小程序生态协议  
> **服务基础地址 (Base URL)**: {BASE_URL}  
> **元数据端点 (OIDC Discovery)**: {BASE_URL}/.well-known/openid-configuration  
> **OAuth 2.0 元数据端点 (RFC 8414)**: {BASE_URL}/.well-known/oauth-authorization-server  
> **公钥证书端点 (JWKS)**: {BASE_URL}/.well-known/jwks.json  

---

## 1. 概述与核心能力

本系统基于 OAuth 2.0 和 OpenID Connect (OIDC) 规范构建，采用 **通用全能应用 (Universal Client)** 架构。
每个注册的应用均原生具备全端接入能力，**无需区分终端类型（Web / 移动 App / 微信小程序），同一对 Client ID 和 Client Secret 即可全场景通用**：
- **Web 服务与后端服务**：支持标准授权码模式 (Authorization Code Grant)，配合 Client Secret 安全换取令牌。
- **移动端 App 与单页 SPA**：支持基于 PKCE (RFC 7636，默认仅允许 S256 推荐模式，管理员可在「系统设置 → 会话与安全」中按需切换兼容 plain，Discovery 元数据同步动态变更) 的增强授权码模式，移动端无需存储 Client Secret 即可安全完成鉴权。
- **微信小程序 / 原生 App**：支持小程序端直连的免后端登录 (POST /api/miniapp/login，服务端代为执行 jscode2session)，以及微信手机号快捷绑定 (POST /api/miniapp/phone-bind)；同时保留基于 UnionID 的业务后端换票机制 (POST /api/auth/miniapp/exchange)。
- **AI Agent / CLI / IoT 设备**：支持设备授权模式 (Device Authorization Grant, RFC 8628)，无浏览器环境通过用户码在浏览器确认后换取令牌；机密客户端可用 Client Credentials 模式获取纯机器令牌。另提供 **Agent 委托授权**机制——Agent 代表用户执行敏感操作前，经短信/邮件确认码实时人审，签发窄范围、短时效、带 act 声明的委托令牌。
- **第三方社交打通**：支持微信公众号、企业微信、飞书、GitHub、Google、Apple 等多平台账户统一绑定。

---

## 2. 核心端点速查表 (Endpoints Matrix)

| 功能 | HTTP 方法 | 端点路径 | 鉴权要求 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| **OIDC 元数据** | GET | {BASE_URL}/.well-known/openid-configuration | 公开 | 获取全部端点与支持的特性元数据 |
| **OAuth 2.0 元数据 (RFC 8414)** | GET | {BASE_URL}/.well-known/oauth-authorization-server | 公开 | 与 OIDC Discovery 等价，供纯 OAuth 2.0 / MCP 客户端自动发现 |
| **JWKS 公钥** | GET | {BASE_URL}/.well-known/jwks.json | 公开 | 用于本地校验 ID Token / Access Token 签名的 RSA 公钥 |
| **用户授权页** | GET | {BASE_URL}/api/oauth/authorize | 浏览器访问 | 发起 OAuth2 授权码登录流程 |
| **令牌换取** | POST | {BASE_URL}/api/oauth/token | client_secret / PKCE | 换取 access_token、id_token、refresh_token |
| **获取用户信息** | GET | {BASE_URL}/api/oauth/userinfo | Bearer Token | 获取已授权用户的详细画像信息 |
| **校验令牌** | POST | {BASE_URL}/api/oauth/introspect | client_secret | 校验 Access Token / Refresh Token 及其绑定会话是否存活 |
| **吊销令牌** | POST | {BASE_URL}/api/oauth/token/revoke | client_secret | 吊销指定的 access_token 或 refresh_token（联动销毁独立应用会话） |
| **单点登出** | GET / POST | {BASE_URL}/api/auth/logout | 无需签名 | 支持 id_token_hint 或 client_id + session_scope=app 精准退出应用而不影响门户 |
| **小程序原生登录** | POST | {BASE_URL}/api/miniapp/login | client_id + wx.login code | 推荐入口：服务端代换 unionid（唯一身份标识），直接签发 Token |
| **小程序手机号绑定** | POST | {BASE_URL}/api/miniapp/phone-bind | Bearer Token | 用 getPhoneNumber 的动态 code 换取并绑定真实手机号 |
| **读取 / 修改资料** | GET / PUT | {BASE_URL}/api/user/profile | Bearer Token | 用户名、昵称、头像等资料的读取与修改 |
| **上传头像** | POST | {BASE_URL}/api/user/upload-avatar | Bearer Token | multipart 上传头像图片 |
| **刷新令牌** | POST | {BASE_URL}/api/oauth/token | refresh_token | grant_type=refresh_token，轮换刷新 |
| **设备授权（Agent/CLI）** | POST | {BASE_URL}/api/oauth/device_authorization | client_id (+secret) | RFC 8628：获取 device_code 与 user_code，无浏览器设备接入（由应用引导打开链接） |
| **设备码轮询换令牌** | POST | {BASE_URL}/api/oauth/token | device_code | grant_type=urn:ietf:params:oauth:grant-type:device_code |
| **机器令牌（Agent）** | POST | {BASE_URL}/api/oauth/token | client_secret | grant_type=client_credentials，纯机器对机器令牌 |
| **Agent 委托请求** | POST | {BASE_URL}/api/agent-auth/request | Basic Auth / form | Agent 请求代表用户执行敏感操作，返回 verification_uri 并触发人审确认 |
| **Agent 委托轮询** | POST | {BASE_URL}/api/agent-auth/poll | Basic Auth / form | 轮询用户确认结果并领取窄范围委托令牌 |
| **用户支付订单状态** | GET | {BASE_URL}/api/user/orders/status | Bearer / 会话 Cookie | 判断 PayGate 付款与订单中心是否已开启（不泄露密钥或网关地址） |
| **用户支付订单列表** | GET | {BASE_URL}/api/user/orders | Bearer / 会话 Cookie | 代理查询当前登录用户（buyer_sub=user.ID）在 PayGate 的脱敏订单 |
| **用户支付订单详情** | GET | {BASE_URL}/api/user/orders/{orderNo} | Bearer / 会话 Cookie | 查询单笔归属本人的订单与退款进度 |
| **小程序换票登录** | POST | {BASE_URL}/api/auth/miniapp/exchange | 仅需 client 凭据 | 兼容入口：基于微信 UnionID 换取 Token 或注册/授权链接 |
| **域名所有权核验** | GET | {BASE_URL}/{filename}.txt | 公开 | 动态响应微信业务域名核验文件 |
| **AI 接入说明** | GET | {BASE_URL}/api/docs/ai | 公开 | 供大模型与 AI Agent 读取的完整接入规范 |

---

## 2.1 接口安全签名 (API Signature)

除白名单外的所有 /api/* 业务接口均强制 HMAC-SHA256 请求签名（防篡改、防重放）。官方 SDK（小程序 sdk/miniapp、Web 端拦截器）**已自动加签**，仅在裸 HTTP 调用（curl / 原生 App / 业务后端）时需要手动实现。

**必须携带的请求头**：

| Header | 说明 |
| :--- | :--- |
| **X-Timestamp** | Unix 秒级时间戳，与服务器偏差超过 60 秒拒绝 |
| **X-Nonce** | 随机字符串（建议 16 位以上），120 秒内不得重复（防重放） |
| **X-Signature** | HMAC-SHA256(payload, SIGN_KEY) 的小写十六进制 |
| **X-Body-Hash** | 请求体原始字节的 SHA-256 小写十六进制；无 body 可省略 |

**payload 拼接**（六段按固定顺序用竖线连接，空值也占位）：
` + "```" + `
payload = timestamp|nonce|token|pathname|sortedQuery|bodyHash
` + "```" + `
- **token**：Authorization 请求头去掉 Bearer 前缀后的裸值；未登录为空字符串；
- **pathname**：URL 路径（如 /api/miniapp/login），不含 query；
- **sortedQuery**：query 参数按键名 ASCII 升序排序后以 key=value 拼接（取**解码后**的值，同键多值全部保留、维持原顺序），对之间用 & 连接；无 query 为空字符串；
- **bodyHash**：请求体原始字节的 SHA-256 小写十六进制；无 body 为**空字符串**。

**签名密钥**：由部署方提供（开发默认密钥 SSO_PORTAL_SECURE_SIGN_KEY_2026，生产部署应通过环境变量 SSO_SIGN_KEY 定制）。

**免签白名单**：/api/oauth/*（标准 OAuth/OIDC 协议端点，含 device_authorization）、/api/agent-auth/*（第三方 Agent 直连的委托授权端点）、/api/docs/*、/.well-known/*、/health、/uploads/*、/api/social/{provider}/authorize|callback|link（第三方浏览器重定向）、/api/auth/logout，以及三个 multipart 上传接口（/api/user/upload-avatar、/api/admin/apps/upload-logo、/api/admin/ip2region/upload）。小程序端点 /api/miniapp/* **不在**白名单内，由官方 SDK 自动加签。

**bash 签名示例**（POST /api/miniapp/login，未登录、token 段为空）：
` + "```bash" + `
KEY="SSO_PORTAL_SECURE_SIGN_KEY_2026"
BODY='{"client_id":"YOUR_CLIENT_ID","code":"<wx.login code>"}'
TS=$(date +%s); NONCE=$(openssl rand -hex 8)
BODY_HASH=$(printf '%s' "$BODY" | openssl dgst -sha256 -hex | sed 's/^.* //')
SIG=$(printf '%s' "$TS|$NONCE||/api/miniapp/login||$BODY_HASH" | openssl dgst -sha256 -hmac "$KEY" -hex | sed 's/^.* //')
curl -X POST {BASE_URL}/api/miniapp/login \
  -H 'Content-Type: application/json' \
  -H "X-Timestamp: $TS" -H "X-Nonce: $NONCE" \
  -H "X-Signature: $SIG" -H "X-Body-Hash: $BODY_HASH" \
  -d "$BODY"
` + "```" + `

**失败错误码**（HTTP 401）：MISSING_SIGNATURE（缺签名头）、INVALID_TIMESTAMP / REQUEST_EXPIRED（时间戳非法/超差）、NONCE_REPLAY（随机串重放）、BODY_TAMPERED（请求体被篡改）、SIGNATURE_MISMATCH（签名不匹配）。参考实现见 sdk/miniapp/src/signer.ts（零依赖 TypeScript）与 web/src/lib/signer.ts。

---

## 3. 微信小程序登录与接入流程 (WeChat MiniApp)

小程序接入有两种方式，**返回结构完全一致（共用同一套三态机）**，可按团队情况二选一：

| 方式 | 入口 | 是否需要自建后端 | 是否需要下发 AppSecret |
| :--- | :--- | :--- | :--- |
| **A. 原生直连（推荐）** | POST /api/miniapp/login | 不需要 | 不需要（AppSecret 只保存在 SSO 服务端） |
| **B. 业务后端换票（兼容）** | POST /api/auth/miniapp/exchange | 需要 | 需要（保存在您的业务后端） |

### 3.0 方式 A：小程序原生直连（推荐）

**前置条件**：管理员在后台「应用管理 → 编辑应用」中填写该应用的**微信小程序 AppID / AppSecret**（也可在「系统设置」中配置全局兜底凭据）；若希望新用户免绑定页直接建号，请同时开启该应用的**「微信免密无感登录（自动建号）」**开关，并将应用设为**公开客户端**（小程序内无法安全保存 client_secret）。

#### 3.0.1 登录：POST {BASE_URL}/api/miniapp/login
` + "```json" + `
{
  "client_id": "YOUR_CLIENT_ID",
  "client_secret": "公开客户端可省略；机密客户端必填",
  "code": "wx.login() 返回的临时登录凭证",
  "phone_code": "可选：button open-type=getPhoneNumber 返回的 code，登录成功后顺带绑定手机号",
  "nickname": "可选：首次建号时写入的昵称",
  "avatar_url": "可选：首次建号时写入的头像地址"
}
` + "```" + `
服务端会自行调用微信 jscode2session 换取 unionid（未返回 unionid 说明小程序未绑定微信开放平台，直接报明确错误），再执行与方式 B 完全一致的三态判定，并额外返回 unionid 字段；若携带 phone_code，响应中还会带上 phone_bound 与最新 phone。
裸 HTTP 调用（不经官方 SDK）时必须携带接口安全签名头，算法见 **2.1**；小程序 SDK（sdk/miniapp）已自动加签。

#### 3.0.2 手机号快捷绑定：POST {BASE_URL}/api/miniapp/phone-bind
` + "```http" + `
Authorization: Bearer <access_token>
Content-Type: application/json

{ "client_id": "YOUR_CLIENT_ID", "code": "<getPhoneNumber 返回的 code>" }
` + "```" + `
成功返回 { "success": true, "phone": "13800000000", "phone_verified": true }。
手机号被其他账号占用时返回 **409**；微信 code 失效时返回 **400** 并附带友好文案。

#### 3.0.3 资料维护（Bearer Token 直接调用通用接口）
| 目的 | 方法与路径 | 备注 |
| :--- | :--- | :--- |
| 读取资料 | GET /api/user/profile | 头像返回绝对 URL |
| 修改用户名 / 昵称 / 头像 | PUT /api/user/profile | 入参 username / display_name / avatar_url；用户名 30 天限改一次 |
| 上传头像 | POST /api/user/upload-avatar | multipart，字段名 avatar |
| 刷新令牌 | POST /api/oauth/token | grant_type=refresh_token，配合 refresh_token 与 client_id |
| 会话列表 / 下线设备 | GET 与 DELETE /api/user/sessions | 与 Web 端共用同一套会话体系 |

### 3.1 方式 B：接入时序与架构
1. **小程序端**：调用微信 wx.login() 得到 jscode，发送给您的业务后端；
2. **业务后端**：调用微信官方 code2Session 接口换取用户的 unionid（唯一身份标识）；
3. **业务后端**：将 unionid 提交给 SSO 的换票接口 {BASE_URL}/api/auth/miniapp/exchange；
4. **SSO 返回三态之一**，业务端根据状态做对应处理。

### 3.2 换票接口规范（方式 B）
* **请求方式**：POST {BASE_URL}/api/auth/miniapp/exchange
* **Content-Type**：application/json
* **安全签名**：该接口不在免签白名单内，业务后端须携带 X-Timestamp / X-Nonce / X-Signature / X-Body-Hash 请求头（算法见 **2.1**）
* **请求入参 (严格仅需 3 个字段)**：
` + "```json" + `
{
  "client_id": "YOUR_CLIENT_ID",
  "client_secret": "YOUR_CLIENT_SECRET",
  "unionid": "oXXXXXXXX_微信UnionID"
}
` + "```" + `

### 3.3 三种返回状态与处理指南

#### 状态 1：用户未注册 SSO 账号 (registered = false)
当该微信 UnionID 尚未绑定或注册任何 SSO 账号时返回：
` + "```json" + `
{
  "registered": false,
  "authorized": false,
  "temp_token": "临时凭证字符",
  "bind_url": "{BASE_URL}/social-bind?temp_token=...&provider=wechat_miniapp&client_id=...&from=miniapp"
}
` + "```" + `
👉 **业务处理方式**：
小程序端在 ` + "`<web-view src=\"{{bind_url}}\">`" + ` 中打开该链接，页面会引导用户绑定已有账号或一键注册新账号。用户绑定成功后，SSO 前端会自动调用 ` + "`wx.miniProgram.navigateBack()`" + ` 返回小程序。小程序重新触发登录即可。

#### 状态 2：用户已注册，但尚未授权当前小程序 (registered = true, authorized = false)
当用户已存在 SSO 账号，但尚未确认授权该应用访问其数据时返回：
` + "```json" + `
{
  "registered": true,
  "authorized": false,
  "user_id": "用户UUID",
  "consent_url": "{BASE_URL}/consent?client_id=...&scope=openid+profile+email&response_type=code&state=miniapp"
}
` + "```" + `
👉 **业务处理方式**：
小程序在 ` + "`<web-view src=\"{{consent_url}}\">`" + ` 中打开确认授权链接，用户点击同意后返回小程序。

#### 状态 3：已注册且已授权当前小程序 (registered = true, authorized = true)
用户已授权，直接签发 Token 并返回用户信息：
` + "```json" + `
{
  "registered": true,
  "authorized": true,
  "access_token": "eyJh...",
  "token_type": "Bearer",
  "expires_in": 7200,
  "refresh_token": "...",
  "user": {
    "id": "用户UUID",
    "username": "用户名",
    "display_name": "用户昵称",
    "avatar_url": "{BASE_URL}/uploads/...",
    "email": "user@example.com",
    "phone": "13800000000",
    "role": "user"
  }
}
` + "```" + `
👉 **业务处理方式**：
业务后端保存用户信息并为小程序建立会话，登录完成。

---

## 4. 标准 Web / App 接入流程 (OAuth 2.0 / OIDC)

### 4.1 发起授权 (Authorize)
引导用户浏览器跳转至：
` + "```http" + `
GET {BASE_URL}/api/oauth/authorize?
  client_id=YOUR_CLIENT_ID
  &redirect_uri=https://your-app.com/callback
  &response_type=code
  &scope=openid+profile+email+phone
  &state=RANDOM_STATE_STRING
  &code_challenge=CODE_CHALLENGE_FOR_PKCE
  &code_challenge_method=S256
  &session_scope=app            # 可选（hybrid 模式下显式声明独立应用会话；兼容 client_type=app）
  &client_platform=android      # 可选：android/ios/windows/macos/linux/tv/wechat/web（兼容 device_type）
` + "```" + `

#### 应用级独立会话策略（session_mode）对照

| 应用配置 ` + "`session_mode`" + ` | 是否传 ` + "`session_scope=app`" + ` | 实际会话类型 | 额度计数与淘汰规则 | 是否写入/覆写浏览器 ` + "`sso_session`" + ` |
| :--- | :--- | :--- | :--- | :--- |
| ` + "`portal`" + `（默认，兼容老客户端） | 任意 | ` + "`portal`" + ` | 计入门户全局配额（默认 10） | 是 |
| ` + "`app`" + `（纯独立客户端） | 任意 | ` + "`app`" + ` | 按 ` + "`(user_id, client_id)`" + ` 独立计数，超限仅淘汰本应用最旧会话（0 不限） | **否**（仅用短时流态 Cookie） |
| ` + "`hybrid`" + `（混合 Web + 原生端） | 是（或 ` + "`client_type=app`" + `） | ` + "`app`" + ` | 按 ` + "`(user_id, client_id)`" + ` 独立计数，与门户彻底隔离 | **否** |
| ` + "`hybrid`" + `（混合 Web + 原生端） | 否 | ` + "`portal`" + ` | 计入门户全局配额 | 是 |

### 4.2 换取令牌 (Token Exchange)
用户同意授权后，SSO 重定向至您的回调地址并附带 code 参数。在您的后端请求：
` + "```http" + `
POST {BASE_URL}/api/oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code
&client_id=YOUR_CLIENT_ID
&client_secret=YOUR_CLIENT_SECRET
&code=AUTHORIZATION_CODE
&redirect_uri=https://your-app.com/callback
&code_verifier=PKCE_VERIFIER_STRING
` + "```" + `

**响应示例**：
` + "```json" + `
{
  "access_token": "eyJh...",
  "token_type": "Bearer",
  "expires_in": 7200,
  "refresh_token": "...",
  "id_token": "eyJh...",
  "scope": "openid profile email phone"
}
` + "```" + `

### 4.3 获取用户信息 (UserInfo)
` + "```http" + `
GET {BASE_URL}/api/oauth/userinfo
Authorization: Bearer <access_token>
` + "```" + `

**响应示例**：
` + "```json" + `
{
  "sub": "用户唯一标识 UUID (全局不可变主键)",
  "id": "用户唯一标识 UUID",
  "name": "用户展示昵称",
  "email": "user@example.com",
  "email_verified": true,
  "phone": "13800000000",
  "picture": "头像URL",
  "avatar": "头像URL"
}
` + "```" + `
> **重要安全规范**：请下游应用一律使用 ` + "`sub`" + `（全局唯一真实 UID）作为用户主键与外键关联。本认证中枢不向应用返回易变的 ` + "`username`" + `，从架构上彻底防止下游应用错用用户名导致改名后数据关联失效或冲突。

### 4.4 单点登出与精准退出 (RP-Initiated & Back-channel Logout)

OIDC Discovery 元数据端点已声明 ` + "`end_session_endpoint`" + `、` + "`backchannel_logout_supported: true`" + ` 与 ` + "`backchannel_logout_session_supported: true`" + `（JWT 中携带 ` + "`sid`" + `）。

#### 4.4.1 主动登出（支持应用级精准退出）
` + "```http" + `
# 方式 1：携带 id_token_hint 精确销毁签发该令牌的会话（推荐，支持已过期令牌）
GET {BASE_URL}/api/auth/logout?id_token_hint=<ID_TOKEN>&post_logout_redirect_uri=<REDIRECT_URI>&state=<STATE>

# 方式 2：按 client_id + session_scope=app 精准退出当前用户的该应用会话（绝不影响浏览器门户 sso_session）
POST {BASE_URL}/api/auth/logout
Content-Type: application/json

{ "client_id": "YOUR_CLIENT_ID", "session_scope": "app" }
` + "```" + `

#### 4.4.2 后端通知 (Back-channel Logout)
如果应用配置了 ` + "`backchannel_logout_uri`" + `，当对应会话被注销、强退或超限淘汰时，SSO 会主动向该地址发送 POST 请求；若被注销的是 ` + "`app`" + ` 独立会话，**仅向所属 ` + "`client_id`" + ` 推送**精确包含 ` + "`sub`" + `、` + "`aud`" + ` 与 ` + "`sid`" + ` 的 RS256 ` + "`logout_token`" + `：
` + "```http" + `
POST <backchannel_logout_uri>
Content-Type: application/x-www-form-urlencoded

logout_token=<JWT_LOGOUT_TOKEN>
` + "```" + `

### 4.5 设备授权模式 (Device Authorization Grant, RFC 8628)

适用于**无浏览器或输入受限**的环境：AI Agent、CLI 工具、IoT 设备、智能电视等。流程为「设备取码 → 人类在浏览器确认 → 设备轮询领令牌」。

**第一步：设备请求授权码**
` + "```http" + `
POST {BASE_URL}/api/oauth/device_authorization
Content-Type: application/x-www-form-urlencoded

client_id=YOUR_CLIENT_ID&scope=openid+profile
` + "```" + `
机密客户端需附 ` + "`client_secret`" + `（或用 Basic Auth）。**响应**：
` + "```json" + `
{
  "device_code": "GmRhmhcxhwEkoEqi...（设备侧保密，用于轮询）",
  "user_code": "WDJB-MJHT（展示给用户输入）",
  "verification_uri": "{BASE_URL}/device",
  "verification_uri_complete": "{BASE_URL}/device?user_code=WDJB-MJHT",
  "expires_in": 600,
  "interval": 5
}
` + "```" + `

**第二步：引导用户确认** — 门户公共导航**不放置** ` + "`/device`" + ` 入口；请由应用/CLI 直接展示 ` + "`user_code`" + ` 并引导用户打开 ` + "`verification_uri_complete`" + `（` + "`{BASE_URL}/device?user_code=XXXX-XXXX`" + `，或将二维码指向该地址）。用户在浏览器登录 SSO 后核对设备码并点击「确认授权」。

**第三步：设备轮询换令牌** — 按 ` + "`interval`" + ` 秒（默认 5s）轮询：
` + "```http" + `
POST {BASE_URL}/api/oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:device_code
&device_code=GmRhmhcxhwEkoEqi...
&client_id=YOUR_CLIENT_ID
` + "```" + `
用户未确认前返回 HTTP 400 ` + "`authorization_pending`" + `；轮询过快返回 ` + "`slow_down`" + `（需将间隔 +5s）；用户拒绝返回 ` + "`access_denied`" + `；超时返回 ` + "`expired_token`" + `。用户确认后返回标准令牌响应（含 ` + "`access_token`" + `、可选 ` + "`id_token`" + `）。

### 4.6 客户端凭证模式 (Client Credentials)

纯机器对机器（M2M）令牌，**不代表任何用户**，适合后台服务、Agent 以自身身份访问资源。仅限**机密客户端**。
` + "```http" + `
POST {BASE_URL}/api/oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials&client_id=YOUR_CLIENT_ID&client_secret=YOUR_CLIENT_SECRET&scope=openid
` + "```" + `
返回的 ` + "`access_token`" + ` 为 RS256 JWT，其 ` + "`act`" + ` 声明标识 Agent 身份（` + "`{\"sub\":client_id,\"type\":\"agent\"}`" + `），` + "`sub`" + ` 即客户端自身。有效期 1 小时。

### 4.7 Agent 委托授权 (Agent Delegation — 人机协同确认)

当 Agent 需要**代表用户执行敏感操作**（如代付、改数据、发消息）时，通过本流程获取用户实时批准，签发**窄范围、短时效、绑定该 Agent** 的委托令牌。令牌 JWT 中 ` + "`sub`" + ` = 被代理用户、` + "`act.sub`" + ` = Agent 的 client_id，资源服务器据此从密码学上区分「谁在操作」与「代表谁」（RFC 8693 delegation 语义）。

**第一步：Agent 发起委托请求**（注意：本接口请求体为 JSON，服务端通过 ` + "`r.BasicAuth()`" + ` 或 URL query / form 读取客户端凭证，**机密客户端务必使用 HTTP ` + "`Authorization: Basic base64(client_id:client_secret)`" + ` 请求头**，切勿把 client_id/client_secret 放在 JSON body 中）
` + "```http" + `
POST {BASE_URL}/api/agent-auth/request
Authorization: Basic <base64(client_id:client_secret)>
Content-Type: application/json

{
  "target_email": "user@example.com",
  "action": "代表用户支付订单 #12345",
  "scopes": "payment.execute"
}
` + "```" + `
` + "`target_email`" + ` 与 ` + "`target_phone`" + ` 至少填一个。系统会向目标用户下发 6 位确认码（短信优先，回落邮件）。**响应示例**：
` + "```json" + `
{
  "delegation_id": "...",
  "status": "pending",
  "verification_uri": "{BASE_URL}/agent-delegations",
  "expires_in": 900,
  "interval": 5
}
` + "```" + `

**第二步：引导用户打开确认链接** — 门户公共导航**不开放** ` + "`/agent-delegations`" + ` 入口，请应用直接引导用户打开响应中的 ` + "`verification_uri`" + `（` + "`{BASE_URL}/agent-delegations`" + `），用户输入短信/邮件收到的 6 位确认码批准（或调用 ` + "`POST /api/agent-auth/confirm`" + `）；错误码 5 次锁定。

**第三步：Agent 轮询领取委托令牌**（同样使用 ` + "`Authorization: Basic`" + `）
` + "```http" + `
POST {BASE_URL}/api/agent-auth/poll
Authorization: Basic <base64(client_id:client_secret)>
Content-Type: application/json

{ "delegation_id": "..." }
` + "```" + `
用户未确认前返回 ` + "`authorization_pending`" + `；确认后返回委托令牌（有效期 10 分钟）。委托令牌为一次性领取（原子消费防重放），且仅能由发起请求的同一 client 领取。

---

## 5. 微信生态无感免密静默登录 (WeChat Seamless Mode)

专为一次性抽奖、答题互动、活动营销等轻量级免注册业务场景打造的高转化认证模式：

### 5.1 业务触发方式
1. **应用级配置（推荐）**：在管理后台【应用管理】中，开启该应用的**「微信免密无感登录（自动建号）」**开关；
2. **URL 参数触发**：在重定向至授权端点 ` + "`{BASE_URL}/api/oauth/authorize`" + ` 时携带 ` + "`seamless=wechat`" + ` 或 ` + "`mode=wechat_seamless`" + ` 参数。

### 5.2 全终端环境自适应表现
* **微信内置浏览器（MicroMessenger）**：
  * 系统自动发起微信公众号网页授权（优先获取稳定 ` + "`unionid`" + `）；
  * **全新微信用户**：系统在后台自动创建账户（` + "`wechat_mp_xxx`" + `）并绑定身份，**彻底跳过账号绑定页面**，秒级签发 Token 并直接回跳至业务回调地址，**全程零输入、零点击、零感知**；
  * **已绑定老用户**：秒级识别身份直接放行。
* **微信外部移动端（iOS Safari / Android Chrome / 系统浏览器）**：
  * 自动拦截，展示符合 Apple 现代微晶设计的引导卡片，避免微信官方网页授权白屏报错；
  * 提供**「一键复制活动链接」**按钮（带剪贴板写入与 Toast 提示），并保留可折叠的普通账号密码登录入口。
* **PC 桌面端浏览器**：
  * 自动基于当前活动链接实时生成高清动态二维码，支持用户举起手机微信「扫一扫」直接在手机中无感参与。

---

## 6. 微信业务域名核验文件配置

微信小程序、公众号或开放平台要求在域名根目录下放置校验文件（例如 ` + "`GET /MP_verify_abcdef123.txt`" + `）。
本系统已内置动态核验引擎：
1. 登录 SSO 管理后台 ➡️ **【系统设置】** ➡️ **【域名业务核验 (TXT)】**；
2. 填入文件名（如 ` + "`MP_verify_abcdef123.txt`" + `）和对应的校验字符串内容，保存即刻生效；
3. 系统将以 ` + "`text/plain; charset=utf-8`" + ` 返回纯文本内容，满足微信安全检测要求。

---

## 7. 代码集成示例 (Code Snippets)

### 7.1 Node.js / TypeScript (NextAuth / Auth.js)
` + "```typescript" + `
import NextAuth from "next-auth";

export const authOptions = {
  providers: [
    {
      id: "sso-portal",
      name: "账号中心",
      type: "oauth",
      authorization: {
        url: "{BASE_URL}/api/oauth/authorize",
        params: { scope: "openid profile email phone" }
      },
      token: "{BASE_URL}/api/oauth/token",
      userinfo: "{BASE_URL}/api/oauth/userinfo",
      clientId: process.env.SSO_CLIENT_ID,
      clientSecret: process.env.SSO_CLIENT_SECRET,
      profile(profile) {
        return {
          id: profile.sub,
          name: profile.name,
          email: profile.email,
          image: profile.picture || profile.avatar,
        };
      },
    },
  ],
};
` + "```" + `

### 7.2 Go (golang.org/x/oauth2)
` + "```go" + `
package main

import (
	"context"
	"golang.org/x/oauth2"
)

var oauthConfig = &oauth2.Config{
	ClientID:     "YOUR_CLIENT_ID",
	ClientSecret: "YOUR_CLIENT_SECRET",
	RedirectURL:  "https://your-app.com/callback",
	Scopes:       []string{"openid", "profile", "email"},
	Endpoint: oauth2.Endpoint{
		AuthURL:  "{BASE_URL}/api/oauth/authorize",
		TokenURL: "{BASE_URL}/api/oauth/token",
	},
}
` + "```" + `

### 7.3 微信小程序业务后端换票 (Node.js / Express)
` + "```javascript" + `
// 业务后端小程序登录处理（含接口安全签名，规范见 2.1）
const crypto = require('crypto');

function signRequest(pathname, body, token = '') {
  const ts = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomBytes(8).toString('hex');
  const bodyHash = body ? crypto.createHash('sha256').update(body).digest('hex') : '';
  const payload = [ts, nonce, token, pathname, '', bodyHash].join('|');
  const signature = crypto.createHmac('sha256', process.env.SSO_SIGN_KEY).update(payload).digest('hex');
  const headers = { 'X-Timestamp': ts, 'X-Nonce': nonce, 'X-Signature': signature };
  if (bodyHash) headers['X-Body-Hash'] = bodyHash;
  return headers;
}

app.post('/api/miniapp/login', async (req, res) => {
  const { unionid } = req.body; // 从微信 code2Session 获取
  const pathname = '/api/auth/miniapp/exchange';
  const body = JSON.stringify({
    client_id: process.env.MINIAPP_CLIENT_ID,
    client_secret: process.env.MINIAPP_CLIENT_SECRET,
    unionid: unionid,
  });

  const ssoRes = await fetch('{BASE_URL}' + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...signRequest(pathname, body) },
    body,
  });

  const result = await ssoRes.json();
  // 根据 result.registered 与 result.authorized 处理业务逻辑
  res.json(result);
});
` + "```" + `

---

## 8. 支付订单聚合（PayGate 联动）

SSO 用户中心提供「付款与订单」（` + "`/orders`" + `）页面，可跨应用汇总当前用户在 PayGate 统一支付网关下的订单与退款进度：
1. **PayGate 端开启**：管理员进入 PayGate 控制台「系统设置 → SSO 订单查询」，开启开关并生成/轮换共享签名密钥（≥32 字符）；
2. **SSO 端配置**：管理员进入 SSO 管理后台「系统设置 → 支付网关 (PayGate)」，开启开关、填写 PayGate 根地址与同一把共享签名密钥（热更新生效，AES-256-GCM 加密存储）；
3. **下游应用下单传 ` + "`buyer_sub`" + `**：下游应用调用 PayGate 创建订单接口时，传入 ` + "`\"buyer_sub\": user.sub`" + `（即 OIDC UserInfo 返回的不可变用户主键 UUID，切勿传易变的 username）；
4. **安全与隐私隔离**：SSO 后端代理调用 PayGate ` + "`GET /api/internal/sso/orders`" + ` 时强制以当前会话 ` + "`user.ID`" + ` 作为 ` + "`buyer_sub`" + `（忽略客户端任何伪造参数），并采用 7 段 HMAC-SHA256 签名；返回 DTO 自动脱敏付款人 OpenID、IP、回调地址等敏感信息。
`

	doc := strings.ReplaceAll(docTemplate, "{BASE_URL}", baseURL)

	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Del("Access-Control-Allow-Credentials")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.WriteHeader(http.StatusOK)
	w.Write([]byte(doc))
}
