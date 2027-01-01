# 配方 01：Proxmox VE 接入 OIDC 与用户组权限映射

本配方演示如何让 Proxmox VE（PVE）通过本 SSO 实现统一单点登录，并利用新增的 `groups` 声明自动划分管理员与普通只读用户权限。

## 1. 在 SSO 后台创建应用

1. 登录 SSO 管理后台 -> **应用管理** -> **新建应用**。
2. 填写以下字段：
   - **应用名称**：`Proxmox VE`
   - **回调地址 (Redirect URI)**：`https://pve.example.com`（若通过反代暴露多个端口或地址，每行填一条）
   - **允许的 Scope**：`openid profile email groups`
   - **客户端类型**：机密客户端（保存后复制 `Client ID` 与 `Client Secret`）
3. 在 **用户管理** -> 编辑你的日常运维账号 -> **用户组 (OIDC Groups)** 中填入：`pve-admins`。

## 2. 在 Proxmox VE 配置 OpenID Realm

进入 PVE 网页端 -> **数据中心 (Datacenter)** -> **权限 (Permissions)** -> **认证域 (Realms)** -> **添加** -> **OpenID Connect Server**：

| 字段 | 填写值 |
| --- | --- |
| Realm | `sso` |
| Issuer URL | `https://sso.example.com`（须与 SSO `frontend_url` 完全一致） |
| Client ID | SSO 分配的 `Client ID` |
| Client Key | SSO 分配的 `Client Secret` |
| Autocreate Users | 勾选（首次登录自动建号） |
| Username Claim | `custom_username`（推荐可读用户名；若需不可变 ID 可填 `sub`） |
| Scopes | `openid profile email groups` |
| Groups Claim | `groups` |
| Groups Autocreate | 勾选（PVE 8.3+ 支持按 `groups` 自动建组同步） |

## 3. 绑定 PVE 管理员权限

1. 进入 **数据中心 -> 权限 -> 添加 -> 群组权限**。
2. 路径选择 `/`，群组选择 `pve-admins-sso`（PVE 自动附加 `-realm` 后缀），角色选择 `Administrator`。
3. 退出重新登录时，选择认证域 **sso** 即可完成统一登录（支持 Passkey 与两步验证）。

## 常见问题

- **提示 `invalid_redirect_uri`**：检查 PVE 浏览器地址栏末尾是否带斜杠或端口号，确保 SSO 应用回调地址精确匹配。
- **登录后没有管理权限**：确认 SSO 中该用户的 `groups` 已保存为 `pve-admins`，且 PVE `Scopes` 中已包含 `groups`。
