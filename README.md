# SSO 统一身份认证中心

**简体中文** | [English](./README_EN.md)

面向 **独立开发者、自托管玩家与小微团队** 的轻量级、零外部依赖 **统一账号与 AI Agent 授权底座**。基于 **Go + 纯 Go SQLite + Next.js 16** 构建，单机数十 MB 内存即可稳定承载数十个自研与自托管应用（可与 PayGate 统一支付网关无缝协同）。

---

## 核心亮点

- **零外部依赖，极致轻量**：内置纯 Go SQLite 驱动（WAL 模式，免 CGO），无需部署 PostgreSQL / Redis，几秒内完成启动与备份。
- **开箱即用 & 通用预构建镜像**：前端已彻底解耦构建期 `NEXT_PUBLIC_SSO_SIGN_KEY`，改用服务端运行时派生的小时级门户临时票据（`X-Web-Ticket`），支持官方预构建多架构 Docker 镜像（`linux/amd64`、`linux/arm64`）一键运行。
- **首次启动可视化向导（`/setup`）**：空库且未预设密码时，浏览器打开 `/setup` 即可引导创建内置超级管理员 `admin` 与站点基础品牌（无论本机还是反代访问，均需填写 `data/setup_token.txt` 中的一次性引导令牌）。
- **品牌热更新 & SSR 零闪烁**：管理后台支持即时修改站点标题、简称、Logo、Favicon 与版权文案，数据库覆盖优先、`.env` 兜底、SSR 首屏零闪烁生效。
- **现代身份认证矩阵**：邮箱/手机验证码、TOTP 双因子（关闭 / 智能异地免验 / 严格三档）、WebAuthn **Passkey 通行密钥**、**跨端扫码接力登录（Login Relay）**、多账号槽位快速切换，以及 15 个社交平台登录与微信生态免密无感模式。
- **企业级 OIDC / OAuth 2.0 细节**：
  - 完整支持授权码 + PKCE (`S256`)、Refresh Token 轮换重放检测、RP-Initiated 与 Back-channel 单点登出（SLO）、门户/应用双轨独立会话隔离；
  - 支持 **OIDC 用户组（`groups` / `roles`）** 声明映射，轻松对接 Proxmox VE、Grafana、Portainer 等权限系统；
  - 支持 **泛域名回调通配**（如 `https://*.proxy.example.com/__webvpn/callback`）与 **微信服务号授权域名中继**（突破 2 个授权域名上限）。
- **AI Agent 身份与智能运维**：内置 RFC 8628 设备码登录（Device Flow）、Client Credentials、可选动态客户端注册（RFC 7591）、带 RFC 8693 `act` 声明的 **人机协同委托授权**、零 LLM 依赖的本地规则安全巡检以及二段确认对话式运维助手。
- **生产可观测性**：内置零依赖 Prometheus `/metrics` 端点（支持 `METRICS_TOKEN` Bearer 鉴权或内网回环隔离）。

---

## 系统架构

```mermaid
flowchart LR
    Browser["浏览器 / Passkey / 扫码接力"] --> Web["Next.js 16 门户与控制台 (:3000)"]
    Agent["AI Agent / CLI / MCP"] --> Server["Go + Chi 核心引擎 (:8080)"]
    MiniApp["微信小程序 / 原生 App"] --> Server
    Web -->|"X-Web-Ticket 动态签名"| Server
    Server --> SQLite["SQLite (WAL / AES-256-GCM 密文)"]
    Server --> Apps["PVE / Grafana / OpenList / 自研应用"]
    Server --> PayGate["PayGate 跨应用订单查询"]
```

---

## 快速开始

### 方式一：Docker Compose 一键启动

```bash
cp server/.env.example server/.env
# 编辑 server/.env，生产环境请务必设置 SSO_SIGN_KEY 与 ENCRYPTION_KEY
docker compose up -d --build
```

启动后访问 `http://localhost:3000/setup` 完成首次初始化（或通过 `ADMIN_DEFAULT_PASSWORD` 无头创建管理员）。

### 方式二：源码本地开发

```bash
# 1. 启动后端（默认监听 127.0.0.1:8080）
cd server
cp .env.example .env
go run ./cmd/server

# 2. 启动前端（另开终端，默认监听 3000）
cd web
npm install
npm run dev
```

---

## 实战接入 Cookbook（食谱）

不同于枯燥的参数字典，Cookbook 提供按真实下游软件编写的手把手配置配方：

- [Cookbook 总览](./docs/cookbook/README.md)
- [01. Proxmox VE 接入 OIDC 与用户组权限映射](./docs/cookbook/01-proxmox-ve.md)
- [02. Grafana / Portainer / Home Assistant / OpenList 一键接入](./docs/cookbook/02-selfhosted-matrix.md)
- [03. 泛域名回调与微信服务号授权域名中继实战](./docs/cookbook/03-wildcard-and-wechat-relay.md)
- [04. AI Agent、CLI 设备流（RFC 8628）与委托授权](./docs/cookbook/04-ai-agent-and-mcp.md)

其他文档：
- 零依赖 Go OIDC + PKCE 示例：[examples/oidc-quickstart](./examples/oidc-quickstart/README.md)
- 小程序 / 原生 App SDK：[sdk/miniapp](./sdk/miniapp/) 与 [sdk/docs/REST.md](./sdk/docs/REST.md)
- Homelab PVE + frp + Nginx 部署指南：[docs/deploy-homelab-frp.md](./docs/deploy-homelab-frp.md)
- 与 PayGate 双子星一键联调编排包：位于 PayGate 仓库 `deploy/fullstack-with-sso/`
- 安全政策与漏洞披露：[SECURITY.md](./SECURITY.md)
- 贡献指南：[CONTRIBUTING.md](./CONTRIBUTING.md)

---

## 核心端点速查

| 端点 | 用途 |
| --- | --- |
| `/.well-known/openid-configuration` | OIDC Discovery 元数据 |
| `/.well-known/jwks.json` | RS256 公钥集（支持新旧密钥平滑轮换） |
| `/api/oauth/authorize` · `/token` · `/userinfo` | OAuth 2.0 / OIDC 标准端点（含 `groups` / `roles`） |
| `/api/oauth/device_authorization` | RFC 8628 设备流授权 |
| `/api/agent-auth/*` | AI Agent 人机协同委托授权 |
| `/api/public/branding` · `/api/public/web-ticket` | 动态品牌配置与门户临时签名票据 |
| `/api/setup/status` · `/api/setup/init` | 首次启动可视化初始化向导 |
| `/health` · `/metrics` | 数据库探活健康检查与 Prometheus 监控指标 |

---

## 开源许可

本项目基于 [Apache License 2.0](./LICENSE) 开源。
