# SSO OIDC + PKCE 快速接入示例（Go 零依赖）

只需标准库即可跑通完整 **OAuth 2.0 授权码 + PKCE (`S256`) + UserInfo（含 `groups` / `roles`）+ 单点登出** 闭环。

## 运行步骤

1. 在 SSO 管理后台新建应用：
   - 回调地址填：`http://127.0.0.1:9090/callback`
   - 允许 Scope 勾上：`openid profile email groups`
2. 启动示例服务：

```bash
export SSO_BASE_URL=http://127.0.0.1:3000
export SSO_CLIENT_ID=<你的 Client ID>
export SSO_CLIENT_SECRET=<你的 Client Secret> # 若为公开客户端可留空
go run .
```

3. 浏览器打开 `http://127.0.0.1:9090`，点击「使用 SSO 登录」即可看到返回的完整用户信息与用户组。
