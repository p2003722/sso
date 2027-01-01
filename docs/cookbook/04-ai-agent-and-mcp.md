# 配方 04：AI Agent、CLI 与 MCP 接入（RFC 8628 & 委托授权）

## 场景 A：无浏览器 CLI / 桌面工具登录（Device Flow）

1. 在 SSO 后台创建一个应用（建议开启 **独立应用会话模式** `session_mode=app`，避免与浏览器门户会话互相挤退）。
2. CLI 发起设备授权请求：

```bash
curl -X POST https://sso.example.com/api/oauth/device_authorization \
  -d "client_id=<YOUR_CLIENT_ID>&client_secret=<YOUR_CLIENT_SECRET>&scope=openid profile email"
```

3. 将响应中的 `verification_uri_complete` 与 `user_code` 展示给用户，用户在浏览器 `/device` 页面确认授权。
4. CLI 按 `interval` 秒轮询换取令牌：

```bash
curl -X POST https://sso.example.com/api/oauth/token \
  -d "grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code=<DEVICE_CODE>&client_id=<YOUR_CLIENT_ID>&client_secret=<YOUR_CLIENT_SECRET>"
```

严格支持标准状态机：`authorization_pending`、`slow_down`、`access_denied`、`expired_token`。

---

## 场景 B：AI Agent 高危操作人机协同委托授权

当 AI Agent 需要“代表某位人类用户”执行退款、删除资源或修改账单等敏感动作时，直接给 Agent 长期管理员令牌风险极高。本 SSO 内置了**短时效、窄范围、带 RFC 8693 `act` 声明**的委托授权机制：

1. Agent 携带 client 凭证请求委托：

```bash
curl -X POST https://sso.example.com/api/agent-auth/request \
  -H "Content-Type: application/json" \
  -d '{
    "client_id": "<AGENT_CLIENT_ID>",
    "client_secret": "<AGENT_CLIENT_SECRET>",
    "target_email": "alice@example.com",
    "action": "refund_order:PG2701010001",
    "scopes": "orders:refund"
  }'
```

2. 目标用户收到邮件/短信中的 6 位确认码后，在 SSO **「Agent 授权」** 页面核对并点击批准。
3. Agent 调用 `POST /api/agent-auth/poll` 领取有效期仅 10 分钟的委托 JWT：
   - `sub`：人类用户 ID（`alice`）
   - `act.sub`：AI Agent 的 `client_id`
   - `scope`：`orders:refund`
4. 下游业务接口验签后即可清晰审计“谁（Agent）代表谁（Alice）做了什么操作”，且第一方高危管理接口（如改密、管理后台）会默认拦截一切带 `act` 声明的委托令牌。
