# 安全政策与漏洞披露指南（SECURITY.md）

## 支持的版本

| 版本 | 安全更新支持 |
| --- | --- |
| `main` 分支与最新 Release | 支持 |
| 历史旧版本 | 建议升级至最新版 |

## 私密漏洞报告流程

由于 SSO 属于核心身份认证与授权基础设施，**请勿在公开 GitHub Issue、PR 或社区讨论中披露未修复的安全漏洞细节**。

请通过以下方式私密联系维护者：

1. 在仓库页面开启 **Security -> Advisories -> Report a vulnerability**（GitHub Private Vulnerability Reporting）提交完整报告；
2. 报告内容建议包含：受影响版本、漏洞类型、最小复现步骤、潜在影响评估与可选修复建议。

我们将在收到报告后尽快确认受理、评估风险等级并协调发布安全补丁。

## 生产环境部署安全核查清单

- 强制通过 Nginx / Caddy / Cloudflare 等反向代理终止 HTTPS（TLS 1.2+），并仅将 Go 后端与 Next.js 端口监听在 `127.0.0.1`。
- `APP_ENV=production` 时务必使用高强度随机值设置 `SSO_SIGN_KEY` 与 `ENCRYPTION_KEY`（建议 `openssl rand -hex 32`）。
- 仅在配置了真实可信反向代理网段时设置 `TRUSTED_PROXIES`，避免伪造转发头绕过 IP 限流与异地风控。
- 首次启动完成 `/setup` 初始化后，将内置超管 `admin` 与日常个人管理员账号分离，并建议为管理员启用 2FA 或硬件 Passkey。
- 建议为 `/metrics` 配置独立的 `METRICS_TOKEN` 或仅允许内网 Prometheus 抓取。
- 定期备份 SQLite 数据库（在线 `.backup`）、`jwt_rsa.pem` 私钥以及 `.env` 中的 `ENCRYPTION_KEY`（丢失 `ENCRYPTION_KEY` 将导致加密落库的第三方密钥无法解密）。
