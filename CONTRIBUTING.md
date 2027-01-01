# 贡献指南（CONTRIBUTING.md）

欢迎为 SSO 统一身份认证中心提交 Bug 修复、文档配方（Cookbook）、多语言翻译或新功能！

## 仓库目录导览

```text
sso/
├── server/          # Go + Chi + GORM + 纯 Go SQLite 后端
├── web/             # Next.js 16 + TypeScript + Vanilla CSS 前端门户与管理后台
├── sdk/             # 官方客户端 SDK（小程序 / 原生 REST 指南）
├── examples/        # 最小可运行接入示例（如 oidc-quickstart）
└── docs/            # 部署指南与实战接入 Cookbook
```

## 本地开发环境启动

1. 启动后端：
   ```bash
   cd server
   cp .env.example .env
   go run ./cmd/server
   ```
2. 启动前端：
   ```bash
   cd web
   npm install
   npm run dev
   ```
3. 浏览器访问 `http://localhost:3000/setup` 即可通过可视化向导完成首次初始化。

## 提交 PR 前必跑校验

```bash
# 1. Go 后端静态检查与单元测试
cd server && go vet ./... && go test ./...

# 2. 小程序 SDK 测试
cd sdk/miniapp && npm test

# 3. 前端类型检查与生产构建
cd web && npx tsc --noEmit && npm run build
```

## 编码约定

- 严禁提交 `.env`、`*.pem`、`*.db`、`data/` 及任何真实密钥或私人域名。
- 前端保持严格 TypeScript 类型约束，避免隐式 `any`。
- 修改 OAuth / OIDC 端点后需同步更新 `/.well-known/openid-configuration` 元数据。
- 新增审计动作需同步补齐前端审计字典的中文标签与动态描述。
