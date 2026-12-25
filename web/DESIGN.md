# SSO 统一认证中心 — Web 设计规范（Google Material Design 3 账户体系）

> **唯一事实源**：`src/app/globals.css`（Tailwind CSS v4 + `@theme inline` + `:root` / `.dark` / `[data-theme="dark"]`）。  
> 如本文档与代码实现存在差异，以 `globals.css` 为准并同步更新本文档。

---

## 1. 设计总纲与美学原则

本系统全面对齐 **Google Material Design 3（Google Account `myaccount.google.com` & Sign-In v3 `accounts.google.com`）** 视觉语言，克制配色、轻盈字重、大圆角纯白卡片与冷浅蓝灰画布：

1. **门户入口层（`/` 与认证页）**：
   - 浅色画布采用冷浅蓝灰（`#f0f4f9` / 深 `#131314`），告别旧式暖米白底色与花哨光晕。
   - 首屏居中展示纯净白色大圆角登录卡（`rounded-[28px]`、`1px solid #e0e2ec`），左栏轻字重标题与简洁安全特性，右栏直接嵌入真实可用的 `LoginForm`（`embedded` 模式）。
   - 顶栏 `LabsTopbar` 采用 `tone="light"`，纯白磨砂底 + `1px` 底线。
   - **入口收敛原则**：`/device`（RFC 8628）与 `/agent-delegations`（Agent 委托）路由页面完整保留供外部应用直开链接，但不在门户、导航、页脚、侧栏或命令面板放置开放入口。
2. **账户与控制台工作台（`(dashboard)/*`）**：
   - 左侧 `w-64` 冷浅蓝灰侧栏（`#f0f4f9` / 深 `#1b1c1d`）+ **淡蓝激活胶囊**（`--bg-active: #c2e7ff` + `--nav-active-ink: #001d35`，深色 `#004a77` + `#c2e7ff`）。
   - 主按钮统一为 **Google 蓝胶囊**（`--ink-btn: #0b57d0` / 深 `#a8c7fa`），`BrandMark` 盾牌徽记与开关选中态同步使用 Google 蓝。
   - **三栏自适应（≥1280px）**：`xl` 及以上保留右侧 `288px` 模块栏（`ModulesSlot`），主容器 `max-w-[1360px]`，内部栅格使用 `@container` 容器查询断点避免挤压。
   - Snackbar `Toast` 保持深炭黑高对比度底色（`--snackbar-bg: #303030` / 深 `#e3e3e3`）。

---

## 2. 核心 Token 速查

| 类别 | Token 与浅 / 深值 | 用途 |
|---|---|---|
| **画布与表面** | `--bg-canvas` `#ffffff` / `#131314`<br/>`--bg-rail` `#f0f4f9` / `#1b1c1d`<br/>`--bg-sunken` `#e9eef6` / `#282a2c`<br/>`--bg-hover` `#e8edf5` / `#282a2c` | 主工作区、侧栏、槽底与悬停反馈 |
| **导航激活胶囊** | `--bg-active` `#c2e7ff` / `#004a77`<br/>`--nav-active-ink` `#001d35` / `#c2e7ff` | 侧栏与选项卡当前激活项 |
| **边框与文字** | `--border-hairline` `#e0e2ec` / `#333537`<br/>`--border-default` `#c4c7c5` / `#444746`<br/>`--ink-1` `#1f1f1f` / `#e3e3e3`<br/>`--ink-2` `#444746` / `#c4c7c5`<br/>`--ink-3` `#5f6368` / `#8e918f` | 细描边、轻盈字阶与层级 |
| **主按钮与强调色** | `--ink-btn` `#0b57d0` / `#a8c7fa`<br/>`--on-ink-btn` `#ffffff` / `#062e6f`<br/>`--accent` `#0b57d0` / `#a8c7fa`<br/>`--accent-hover` `#0842a0` / `#d3e3fd`<br/>`--accent-soft` `#d3e3fd` / `#004a77` | 主 CTA 胶囊、开关、链接、图标淡蓝圆底与焦点环 |
| **语义状态色** | `--ok` `#137333` / `#81c995`<br/>`--warn` `#b06000` / `#fdd663`<br/>`--err` `#b3261e` / `#f2b8b5` | 状态徽章、安全评分与错误提示 |
| **离线图标规范** | `web/scripts/gen-icons.mjs` → `src/lib/icons-bundle.ts` | 新增或变更图标后必须执行 `npm.cmd run icons`，严禁运行时依赖外网 `api.iconify.design` |

---

## 3. 页面架构

1. **门户首页（`/`）**：`LabsTopbar`（`tone="light"`）→ `#f0f4f9` 背景上的 Google Sign-In v3 登录卡（左文右真实登录表单）→ `#account-tiles` 6 项账号管理卡片（含「付款与订单」`/orders`）→ `#security-promise` 3 列安全承诺 → `#labs-dx` 开发者接入（OIDC / 设备授权 / Agent 委托 / 小程序 SDK）→ 三列页脚。
2. **账号首页（`/profile`）**：保持 `xl` 三栏（右栏「最近活动 + 账号信息」），居中欢迎区（`88px` 头像 + 轻字重标题）+ 清爽白底「账号安全检查」圆环卡 + 6 项统一淡蓝图标快捷磁贴（含「付款与订单」`/orders`）。
3. **付款与订单（`/orders`）**：代理查询 PayGate 用户订单与退款进度，未启用时展示引导卡（管理员可直达 `/admin/settings` 开启配置）。
4. **管理端系统设置（`/admin/settings`）**：含「支付网关 (PayGate)」页签，支持热更新开关、网关地址与加密密钥。

---

## 4. 代码与构建约束

1. 禁止 emoji（统一 `@iconify/react` 离线图标集或 `BrandMark` 矢量图形）。
2. 禁止 `animate-pulse`、`animate-ping`、`dot-pulse` 与 `zinc-*` 硬编码。
3. 禁止 `alert` / `confirm` / `prompt`、禁止 `: any` / `as any`、禁止 `h-screen`（统一 `100dvh`）。
4. 禁止在 `useEffect` 内同步调用 `setState`。
5. 构建与校验命令（PowerShell 5.1，在 `web/` 目录执行，严禁直接跑 `npm run build`）：
   - `npm.cmd run icons`
   - `node .\node_modules\typescript\bin\tsc --noEmit`
   - `npm.cmd run lint`
   - `node .\node_modules\vitest\vitest.mjs run`
   - `$env:SSO_BACKEND_ORIGIN='http://127.0.0.1:8080'; node .\node_modules\next\dist\bin\next build`
