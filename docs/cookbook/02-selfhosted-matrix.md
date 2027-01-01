# 配方 02：主流自托管矩阵一键接入

下表整理了 Homelab / 自托管环境中最常用的四款应用接入本 SSO 的标准端点与推荐配置。假设你的 SSO 公网域名为 `https://sso.example.com`。

## 通用端点速查

| 用途 | 地址 |
| --- | --- |
| OIDC Discovery | `https://sso.example.com/.well-known/openid-configuration` |
| Authorization | `https://sso.example.com/api/oauth/authorize` |
| Token | `https://sso.example.com/api/oauth/token` |
| UserInfo | `https://sso.example.com/api/oauth/userinfo` |
| End Session | `https://sso.example.com/api/auth/logout` |

---

## 1. Grafana（自动映射 Admin / Editor / Viewer）

1. 在 SSO 应用回调地址填写：`https://grafana.example.com/login/generic_oauth`。
2. 编辑 `grafana.ini`（或对应环境变量）：

```ini
[auth.generic_oauth]
enabled = true
name = SSO
allow_sign_up = true
client_id = <YOUR_CLIENT_ID>
client_secret = <YOUR_CLIENT_SECRET>
scopes = openid profile email groups
auth_url = https://sso.example.com/api/oauth/authorize
token_url = https://sso.example.com/api/oauth/token
api_url = https://sso.example.com/api/oauth/userinfo
login_attribute_path = custom_username
name_attribute_path = name
email_attribute_path = email
groups_attribute_path = groups
role_attribute_path = contains(groups[*], 'admins') && 'Admin' || contains(groups[*], 'ops') && 'Editor' || 'Viewer'
```

## 2. Portainer（容器管理面板）

1. 在 SSO 应用回调地址填写：`https://portainer.example.com`。
2. 登录 Portainer -> **Settings -> Authentication -> OAuth -> Custom**。
3. 填写：
   - **Client ID / Secret**：从 SSO 复制
   - **Authorization URL**：`https://sso.example.com/api/oauth/authorize`
   - **Access Token URL**：`https://sso.example.com/api/oauth/token`
   - **Resource URL**：`https://sso.example.com/api/oauth/userinfo`
   - **Redirect URL**：`https://portainer.example.com`
   - **Logout URL**：`https://sso.example.com/api/auth/logout`
   - **User identifier**：`custom_username`（或 `sub`）
   - **Scopes**：`openid profile email groups`

## 3. Home Assistant（智能家居中枢）

Home Assistant 默认使用内置认证，推荐通过 **Nginx / Caddy Forward Auth** 或社区 OIDC 插件接入。若使用 OIDC 插件（如 `hass-oidc-auth`）：

```yaml
auth_oidc:
  client_id: <YOUR_CLIENT_ID>
  client_secret: <YOUR_CLIENT_SECRET>
  discovery_url: https://sso.example.com/.well-known/openid-configuration
  claims:
    username: custom_username
    display_name: name
    groups: groups
  roles:
    admin: admins
```

## 4. OpenList / AList（多存储网盘聚合）

1. 在 SSO 应用回调地址填写：`https://pan.example.com/api/auth/sso_callback`。
2. 进入 OpenList 管理后台 -> **设置 -> 单点登录**：
   - **启用单点登录**：开启
   - **平台**：`OIDC`
   - **OIDC 用户名键**：`custom_username`（或 `sub`）
   - **客户端 ID / 密钥**：从 SSO 复制
   - **发现端点**：`https://sso.example.com/.well-known/openid-configuration`
   - **范围**：`openid profile email`
