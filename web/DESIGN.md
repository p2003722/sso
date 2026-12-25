# SSO 统一认证中心 — Web 设计规范（Apple 门户克制 × Google 2026 M3 Expressive × Stripe 金融精度）

> **唯一事实源**：`src/app/globals.css`（Tailwind CSS v4 + `@theme inline` + `:root` / `.dark` / `[data-theme="dark"]`）。  
> 如本文档与代码实现存在差异，以 `globals.css` 为准并同步更新本文档。

---

## 1. 融合设计总纲

本系统深度融合三大一线产品语言与自有设计基因：

1. **Apple 账户门户（`/`）**：
   - 极轻单层吸顶导航（仅 3 个纯文字入口 + `ThemeToggle`）；
   - 居中 **自有四色光谱同心点阵品牌环**（`SpectrumHalo`：融入 `index` 四色光谱 `#48f08b / #5e9bff / #fcc934 / #ffbdf9` + Google 蓝 `#0b57d0`，纯确定性几何公式零随机数）+ 大标题 + 唯一蓝色主胶囊「登录」；
   - 双列无边价值白卡（纯线性蓝色图标，无彩色圆底）+ 窄阅读栏 FAQ 与按需展开的开发者协议示例。
2. **Google 2026 无顶栏认证页（`/login`、`/register` 等）× Apple 蓝黑双主钮**：
   - 全屏 `#f0f4f9`（深 `#0f1012`）无顶栏画布上居中纯白 `rounded-[28px]` 双栏卡片（无边框、无竖分割线）；
   - 左栏紧凑 `SpectrumHalo` + 动态标题 + 短副文；右栏精简密码表单 + **蓝（登录）/ 黑（通过通行密钥登录）并排对比主按钮** + 轻量次级验证文字切换链。
3. **Google 2026 Material 3 Expressive 无缝工作台（`(dashboard)/*`）**：
   - 顶栏、侧栏、主画布统一 `#f0f4f9`（深 `#0f1012`），**彻底移除硬边分割线**；
   - 侧栏采用柔和马卡龙 **彩色实心圆图标 + `w-fit` 淡蓝激活药丸**（`#d3e3fd` / `#001d35`，深 `#004a77` / `#c2e7ff`）；
   - **智能三栏宽度分级**：个人端 `/home`、`/profile`、`/security` 采用清爽居中单列（`max-w-[780px]`）；`/orders`、`/sessions`、`/authorized-apps`、`/logs` 及管理后台 `/admin/*` 在 `xl`（≥1280px）保留右侧 `288px` 轻盈无边白卡辅助栏；
   - **2px 微缝分段独立白卡**（`.m3-seg-list` / `.m3-seg-item` / `.m3-seg-card`）：首尾 `20px` 外圆角，中间 `4px` 内圆角，行间 `2px` 露出底层画布；展示态零裸露输入框，点击弹出 `Modal` 编辑。
4. **Stripe 金融精度 × Linear 深色四级阶梯**：
   - 金额、单号、时间戳统一 `.tnum`；`/orders` 订单详情弹窗内置垂直资金事件时间轴；
   - 深色模式采用 `#0f1012 → #191a1c → #222428 → #2c2f36` 无阴影明度阶梯。

---

## 2. 核心 Token 速查

| 类别 | Token 与浅 / 深值 | 用途 |
|---|---|---|
| **无缝画布** | `--bg-canvas` / `--bg-rail` `#f0f4f9` / `#0f1012` | 门户底、认证底、控制台全页底色 |
| **浮卡与槽底** | `--bg-surface` `#ffffff` / `#191a1c`<br/>`--bg-sunken` `#e9eef6` / `#222428`<br/>`--bg-hover` `#e4eaf3` / `#26292f` | 卡片、2px 微缝行、顶栏搜索胶囊、悬停反馈 |
| **激活药丸** | `--bg-active` `#d3e3fd` / `#004a77`<br/>`--nav-active-ink` `#001d35` / `#c2e7ff` | 侧栏 `w-fit` 激活药丸 |
| **主按钮与对比钮** | `--ink-btn` `#0b57d0` / `#a8c7fa`<br/>`--contrast-btn` `#1d1d1f` / `#f1f3f4` | Google 蓝主 CTA、Apple 黑底通行密钥对比按钮 |
| **微缝分段类** | `.m3-seg-list` / `.m3-seg-item` / `.m3-seg-card` | Google 2026 个人资料、安全与登录列表容器 |
| **离线图标规范** | `web/scripts/gen-icons.mjs` → `src/lib/icons-bundle.ts` | 新增或变更图标后必须执行 `npm.cmd run icons`，运行时零外网 CDN 请求 |

---

## 3. 路由职责与入口收敛

- `/`：Apple 极简未登录门户（已登录自动跳 `/home`）。
- `/home`：Google 图 4 账号中枢首页（默认登录后落点；居中光环头像、大搜索胶囊直通 `⌘K`、5 快捷方芯片、1 张动态安全建议卡）。
- `/profile`：Google 图 5 个人信息页（2px 微缝分段白卡 + 点击弹窗编辑 + 关联第三方账号）。
- `/security`：Google 图 6 安全性与登录页（安全状态横幅 + 近期活动 + 2FA / TOTP / 通行密钥 / 密码 / 活跃会话 + 注销账号）。
- `/orders`：付款与订单中心（保留 `xl` 三栏 + Stripe 资金事件时间轴）。
- `/device` 与 `/agent-delegations`：完整保留供应用直开链接，**不在**门户、导航、页脚、侧栏或命令面板放置开放入口。

---

## 4. 构建与校验命令（PowerShell 5.1，在 `web/` 目录执行）

- `npm.cmd run icons`
- `node .\node_modules\typescript\bin\tsc --noEmit`
- `npm.cmd run lint`
- `node .\node_modules\vitest\vitest.mjs run`
- `$env:SSO_BACKEND_ORIGIN='http://127.0.0.1:8080'; node .\node_modules\next\dist\bin\next build`
