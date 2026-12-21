# 原生 App 接入指南（iOS / Android / Flutter / 任意 HTTP 客户端）

原生 App 无法调用 `wx.login`，接入方式取决于登录形态：

| 登录形态 | 推荐做法 |
| :--- | :--- |
| **App 内嵌微信登录**（有微信 SDK） | 拿到微信 `code`/`unionid` 后走下方「小程序/微信通道」 |
| **账号密码 / 验证码登录** | 走「本地账号通道」 |
| **系统浏览器授权登录** | 走标准 OIDC 授权码 + PKCE，支持**应用级独立会话**（不占门户配额、不污染浏览器 `sso_session` Cookie） |

所有接口均为 JSON，鉴权统一使用 `Authorization: Bearer <access_token>`。

---

## 0. 接口安全签名（裸 HTTP 调用必读）

除免签白名单外，所有 `/api/*` 业务接口强制 **HMAC-SHA256 请求签名**（防篡改、防重放）。官方 SDK（`sdk/miniapp`）已自动加签；**原生 App / curl / 业务后端裸 HTTP 调用必须自行实现**。下文各节示例请求为聚焦业务流程，均省略了 4 个签名头。

**必须携带的请求头**：

| Header | 取值 |
| :--- | :--- |
| `X-Timestamp` | Unix 秒级时间戳，与服务器偏差超过 **60 秒**拒绝 |
| `X-Nonce` | 随机字符串（建议 ≥16 位），**120 秒**内不得重复 |
| `X-Signature` | `HMAC-SHA256(payload, SIGN_KEY)` 小写 hex |
| `X-Body-Hash` | 请求体原始字节的 SHA-256 小写 hex；无 body 可省略 |

**payload 拼接**（六段按固定顺序用 `|` 连接，空值也占位）：

```
payload = timestamp|nonce|token|pathname|sortedQuery|bodyHash
```

- `token`：`Authorization` 头去掉 `Bearer ` 前缀后的裸值；未登录为空串
- `pathname`：URL 路径，如 `/api/miniapp/login`（不含 query）
- `sortedQuery`：query 参数按键名 ASCII 升序排序后以 `key=value` 拼接（取**解码后**的值，同键多值全部保留、维持原顺序），对之间用 `&` 连接；无 query 为空串
- `bodyHash`：请求体原始字节的 SHA-256 小写 hex；无 body 为**空串**

**签名密钥**：向部署方获取（开发默认密钥 `SSO_PORTAL_SECURE_SIGN_KEY_2026`，生产部署应通过 `SSO_SIGN_KEY` 环境变量定制）。

**免签白名单**：`/api/oauth/*`（含令牌刷新、设备授权）、`/api/agent-auth/*`（第三方 Agent 直连的委托授权端点，由 client 凭证认证而非签名保护；小程序 SDK 不调用）、`/api/docs/*`、`/.well-known/*`、`/health`、`/uploads/*`、`/api/social/{provider}/authorize|callback|link`、`/api/auth/logout`，以及三个 multipart 上传（`/api/user/upload-avatar`、`/api/admin/apps/upload-logo`、`/api/admin/ip2region/upload`）。**其余接口全部需要签名**：miniapp 登录/手机号绑定、资料读写、会话管理、方式 B 换票等。

**bash 示例**（登录，未登录态 token 段为空）：

```bash
KEY="SSO_PORTAL_SECURE_SIGN_KEY_2026"
BODY='{"client_id":"YOUR_CLIENT_ID","code":"<wx code>"}'
TS=$(date +%s); NONCE=$(openssl rand -hex 8)
BODY_HASH=$(printf '%s' "$BODY" | openssl dgst -sha256 -hex | sed 's/^.* //')
SIG=$(printf '%s' "$TS|$NONCE||/api/miniapp/login||$BODY_HASH" | openssl dgst -sha256 -hmac "$KEY" -hex | sed 's/^.* //')
curl -X POST https://sso.example.com/api/miniapp/login \
  -H 'Content-Type: application/json' \
  -H "X-Timestamp: $TS" -H "X-Nonce: $NONCE" -H "X-Signature: $SIG" -H "X-Body-Hash: $BODY_HASH" \
  -d "$BODY"
```

已登录接口（如 `PUT /api/user/profile`）的 payload 中 `token` 段填 access_token 裸值。Swift 可用 CryptoKit 的 `HMAC<SHA256>`、Kotlin 用 `javax.crypto.Mac`、Dart 用 `package:crypto` 实现，参考实现见 `sdk/miniapp/src/signer.ts`（零依赖 TS，逻辑可直接翻译）。

**401 错误码**：`MISSING_SIGNATURE` 缺签名头 · `INVALID_TIMESTAMP`/`REQUEST_EXPIRED` 时间戳非法/超差 · `NONCE_REPLAY` 重放 · `BODY_TAMPERED` 请求体被篡改 · `SIGNATURE_MISMATCH` 签名不匹配。

---

## 1. 微信通道：`POST /api/miniapp/login`

服务端代为执行 `jscode2session`，客户端只需提供微信下发的 `code`。**身份判定只用 `unionid`**：小程序未绑定微信开放平台账号时微信不下发 unionid，接口直接返回明确的配置错误（不会静默降级 openid 建号）。

```bash
curl -X POST https://sso.example.com/api/miniapp/login \
  -H 'Content-Type: application/json' \
  -d '{
    "client_id": "YOUR_CLIENT_ID",
    "code": "<微信下发的临时登录凭证>",
    "phone_code": "<可选：getPhoneNumber 的 code，登录同时绑定手机号>",
    "nickname": "<可选：首次建号昵称>",
    "avatar_url": "<可选：首次建号头像>"
  }'
```

**三态响应**（与小程序 SDK 完全一致）：

```jsonc
// ① 已授权：直接拿到令牌
{ "registered": true, "authorized": true, "access_token": "eyJ...", "refresh_token": "...",
  "expires_in": 900, "unionid": "...", "user": { "id": "...", "username": "..." } }

// ② 未注册：用系统浏览器 / WebView 打开 bind_url
{ "registered": false, "temp_token": "...", "bind_url": "https://sso.example.com/social-bind?..." }

// ③ 已注册未授权：用系统浏览器 / WebView 打开 consent_url
{ "registered": true, "authorized": false, "user_id": "...", "consent_token": "...", "consent_url": "..." }
```

> 状态 ②③ 完成后重新调用一次 `/api/miniapp/login` 即可拿到令牌（微信 code 一次性，需重新获取）。

## 2. 本地账号通道

```bash
# 密码登录
curl -X POST https://sso.example.com/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"user@example.com","password":"P@ssw0rd!"}'
# → { "access_token": "...", "user": {...} }；若开启 2FA 则返回 { "requires_2fa": true, "temp_token": "..." }

# 验证码登录（邮箱 / 短信）
curl -X POST https://sso.example.com/api/auth/send-code -d '{"target":"user@example.com","type":"email"}'
curl -X POST https://sso.example.com/api/auth/login/code -d '{"target":"user@example.com","code":"123456","type":"email"}'
```

## 3. 系统浏览器 OIDC + PKCE（应用级独立会话，推荐原生 App）

1. **后台会话策略配置**：在管理后台「应用管理 → 编辑应用 → 应用级独立会话策略」中选择：
   - `app`（纯原生/桌面/TV 客户端）：全程签发独立应用会话，不写入/覆写浏览器 `sso_session` Cookie，不占门户 10 个并发额度；
   - `hybrid`（同时有 Web 与原生客户端）：按授权请求是否携带 `session_scope=app`（兼容 `client_type=app`）分流；
   - 按需设置「单用户最大独立会话数」（默认 `5`，填 `0` 不限，超限仅按最近活跃时间淘汰本应用最旧设备）与「独立会话有效期（小时）」（填 `0` 沿用系统默认）。
2. **发起授权（`GET /api/oauth/authorize`）**：

```http
GET https://sso.example.com/api/oauth/authorize?
  client_id=YOUR_CLIENT_ID
  &redirect_uri=myapp://auth/callback
  &response_type=code
  &scope=openid+profile+email
  &state=RANDOM_STATE
  &code_challenge=PKCE_S256_CHALLENGE
  &code_challenge_method=S256
  &session_scope=app
  &client_platform=ios
```

- `session_scope=app`（兼容 `client_type=app`）：`hybrid` 模式下原生客户端必传；`app` 模式下自动生效。
- `client_platform`（兼容 `device_type`）：推荐传 `ios` / `android` / `windows` / `macos` / `linux` / `tv` / `wechat` / `web`，用于个人中心与后台展示端标识。

3. **OIDC Discovery 与精准退出（绝不影响浏览器门户或其他应用）**：

`GET /.well-known/openid-configuration` 与 `GET /.well-known/oauth-authorization-server`（RFC 8414 别名，供纯 OAuth 2.0 / MCP 客户端发现）均已暴露 `end_session_endpoint`（`/api/auth/logout`）、`backchannel_logout_supported: true`、`backchannel_logout_session_supported: true`、`claims_supported` 中的 `sid`，以及动态跟随系统设置「PKCE 校验方式策略」的 `code_challenge_methods_supported`（**默认仅含 `["S256"]` 推荐模式**；管理员在「系统设置 → 会话与安全」切换为兼容 `plain` 后同步暴露 `["S256", "plain"]`）。

```bash
# 方式 1（推荐，浏览器/系统 WebView 跳转）：携带 id_token_hint（允许已过期），支持自定义 Scheme 与 state 透传
https://sso.example.com/api/auth/logout?id_token_hint=<ID_TOKEN>&post_logout_redirect_uri=myapp://logout-done&state=RANDOM_STATE

# 方式 2（POST JSON）：按 client_id + session_scope=app 精准退出当前用户的该应用会话
curl -X POST https://sso.example.com/api/auth/logout \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"client_id":"YOUR_CLIENT_ID","session_scope":"app"}'

# 方式 3（后端撤销令牌，需客户端认证）：吊销 refresh_token 会同步销毁对应的 app 独立会话
curl -X POST https://sso.example.com/api/oauth/token/revoke \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  -d "client_id=YOUR_CLIENT_ID&client_secret=YOUR_SECRET&token=$RT"
```

## 4. 资料读写（Bearer）

```bash
# 读取资料（头像为绝对 URL）
curl https://sso.example.com/api/user/profile -H "Authorization: Bearer $TOKEN"

# 修改用户名 / 昵称 / 头像地址
curl -X PUT https://sso.example.com/api/user/profile \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"username":"new_name","display_name":"新昵称","avatar_url":"https://..."}'

# 上传头像（multipart，字段名 avatar）
curl -X POST https://sso.example.com/api/user/upload-avatar \
  -H "Authorization: Bearer $TOKEN" -F "avatar=@avatar.png"

# 手机号快捷绑定（微信 code）
curl -X POST https://sso.example.com/api/miniapp/phone-bind \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"client_id":"YOUR_CLIENT_ID","code":"<getPhoneNumber code>"}'

# 活动会话（双轨返回：portal_sessions/portal_limit 与按应用分组的 app_groups，兼容原 sessions 数组）
curl https://sso.example.com/api/user/sessions -H "Authorization: Bearer $TOKEN"
# 下线单条设备会话
curl -X DELETE https://sso.example.com/api/user/sessions/{id} -H "Authorization: Bearer $TOKEN"
# 一键下线当前用户在指定应用下的全部独立设备会话（不影响网页门户或其他应用）
curl -X DELETE https://sso.example.com/api/user/sessions/apps/{clientId} -H "Authorization: Bearer $TOKEN"
```

## 5. 令牌续期

`access_token` 默认 15 分钟有效，到期前用 `refresh_token` 换新（**refresh_token 会轮换**，必须持久化新值；续期时强校验绑定会话存活并滑动续签，保持 `sid` 与 `aud` 不变）：

```bash
curl -X POST https://sso.example.com/api/oauth/token \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  -d "grant_type=refresh_token&refresh_token=$RT&client_id=YOUR_CLIENT_ID"
```

> ⚠️ 已轮换过的旧 refresh_token 若被再次使用，服务端会判定为重放攻击并**吊销整条令牌链**，客户端需重新登录。

## 6. 客户端实现要点

| 要点 | 建议 |
| :--- | :--- |
| 令牌存储 | iOS Keychain / Android Keystore(EncryptedSharedPreferences) / Flutter flutter_secure_storage |
| 并发刷新 | 加单飞锁，避免多个请求同时刷新导致 refresh_token 轮换互相失效 |
| 401 处理 | 先刷新重试一次；刷新失败再引导重新登录 |
| 提前续期 | 在 `expires_at - 30s` 时主动刷新，避免请求失败 |
| 错误展示 | 后端返回的 `error` 字段已是可直接展示的中文文案 |

## 7. 业务后端验签（Resource Server）

`access_token` 是 SSO 用 **RS256 私钥签名的 JWT**，业务后端本地即可验签，**无需每次请求都调用 SSO**：

1. **拉公钥（一次性 + 缓存）**：`GET https://sso.example.com/.well-known/jwks.json`，按 JWT header 的 `kid` 选钥，`kid` 变化时重新拉取；
2. **本地校验**：签名（RS256）、`exp`、`iss`（`sso-server`）；
3. **校验受众 `aud`**：凡经应用流程（授权码 / 小程序登录）签发的令牌都带 `aud = 你的 client_id`，必须校验其与自身一致，防止其他应用的令牌被拿到本应用重放（刷新续期后 `aud` 保持不变）；
4. **读取身份**：验签通过后直接从 claims 取 `uid`（用户 ID）、`email`、`role`、`sid`（会话 ID），无需再调 userinfo。

需要实时感知注销/封禁时，二选一（不要默认每请求都打 introspection）：
- 在应用管理配置 `BackchannelLogoutURI`：SSO 撤销/强退/淘汰会话时主动 POST `logout_token`（含精确 `sub`、`aud`、`sid`）；对于 `app` 独立会话，**仅**向所属 `client_id` 推送，后端据此销毁本地会话态；
- 高敏端点单独调 `POST /api/oauth/introspect`（RFC 7662，需客户端认证），支持校验 `access_token` 与 `refresh_token` 并与绑定会话存活状态严格联动（会话失效时均返回 `active: false`）。

> 注：SSO 自有前端会话签发的令牌不带 `aud`（仅内部使用）。三方后端遇到无 `aud` 的令牌应直接拒绝。

---

## Swift（iOS）

```swift
struct SSOLogin: Codable { let accessToken, refreshToken: String; let user: SSOUser
    enum CodingKeys: String, CodingKey { case accessToken = "access_token", refreshToken = "refresh_token", user } }

func login(wechatCode: String) async throws -> SSOLogin {
    var req = URLRequest(url: URL(string: "https://sso.example.com/api/miniapp/login")!)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = try JSONEncoder().encode(["client_id": "YOUR_CLIENT_ID", "code": wechatCode])
    let (data, _) = try await URLSession.shared.data(for: req)
    return try JSONDecoder().decode(SSOLogin.self, from: data)
}

func updateProfile(token: String, username: String) async throws {
    var req = URLRequest(url: URL(string: "https://sso.example.com/api/user/profile")!)
    req.httpMethod = "PUT"
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = try JSONSerialization.data(withJSONObject: ["username": username])
    _ = try await URLSession.shared.data(for: req)
}
```

## Kotlin（Android / OkHttp）

```kotlin
private val json = MediaType.get("application/json")

suspend fun login(wechatCode: String): JSONObject = withContext(Dispatchers.IO) {
    val body = JSONObject().put("client_id", "YOUR_CLIENT_ID").put("code", wechatCode)
    val req = Request.Builder().url("https://sso.example.com/api/miniapp/login")
        .post(body.toString().toRequestBody(json)).build()
    client.newCall(req).execute().use { JSONObject(it.body!!.string()) }
}

suspend fun bindPhone(token: String, phoneCode: String): JSONObject = withContext(Dispatchers.IO) {
    val body = JSONObject().put("client_id", "YOUR_CLIENT_ID").put("code", phoneCode)
    val req = Request.Builder().url("https://sso.example.com/api/miniapp/phone-bind")
        .header("Authorization", "Bearer $token")
        .post(body.toString().toRequestBody(json)).build()
    client.newCall(req).execute().use { JSONObject(it.body!!.string()) }
}
```

## Dart（Flutter）

```dart
// 依赖：package:http
import 'dart:convert';
import 'package:http/http.dart';

const _base = 'https://sso.example.com';

Future<Map<String, dynamic>> login(String wechatCode) async {
  final r = await post(
    Uri.parse('$_base/api/miniapp/login'),
    headers: {'Content-Type': 'application/json'},
    body: jsonEncode({'client_id': 'YOUR_CLIENT_ID', 'code': wechatCode}),
  );
  return jsonDecode(r.body) as Map<String, dynamic>;
}

Future<Map<String, dynamic>> updateProfile(String token, String username) async {
  final r = await put(
    Uri.parse('$_base/api/user/profile'),
    headers: {'Authorization': 'Bearer $token', 'Content-Type': 'application/json'},
    body: jsonEncode({'username': username}),
  );
  return jsonDecode(r.body) as Map<String, dynamic>;
}
```
