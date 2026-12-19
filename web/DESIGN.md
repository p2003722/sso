# SSO 统一认证中心 — Web 设计规范（场景 D：官网与控制台并存）

> **唯一事实源**：`src/app/globals.css`（Tailwind CSS v4 + `@theme inline` + `:root` / `.dark` 六维共享 Token）。  
> 如本文档与代码实现存在差异，以 `globals.css` 为准并同步更新本文档。

---

## 1. 设计总纲与流派定位

本系统采用 **场景 D：大厂官网与产品控制台并存（Product + Console）** 设计范式，融合 **Linear / Vercel / Stripe** 级别的冷中性精密克制视觉：

1. **官网展示与控制台同源共有**：落地页（`/`）的交互式控制台预览与接入演示直接复用真实控制台视觉语法，避免"首页一套炫技皮、控制台另一套表单皮"的割裂感。
2. **单色强调与状态收敛**：低饱和翡翠绿（`--accent`：浅 `#138a63` / 深 `#34b888`）为全站唯一品牌 Accent；状态色严格收敛为 **成功 `--ok` / 警告 `--warn` / 危险 `--err` / 中性 `--ink-3`**，并通过「颜色 + 异形状态点 + 文本」三重编码承载语义。
3. **中性冷调基底（Zinc / Slate）**：浅色基底 `#fafafa` 与深色基底 `#09090b` 完全不掺杂品牌绿偏色；层次依靠 1px 发丝边框、表面亮度梯度与低饱和漫反射阴影构成，杜绝大面积重色块或高透明毛玻璃堆砌。
4. **静止态动画数为 0**：交互响应依靠 150ms–220ms 快速阻尼过渡与容器进场（`.anim-page-in` 240ms），页面静止 800ms 后运行时动画数为 0；禁绝持续呼吸光晕、`CountUp` 递增动画与装饰性循环浮空。

---

## 2. 六维共享 Token 速查

| 维度 | 核心 Token 与规范 | 应用场景 |
|---|---|---|
| **① 对称圆角与光学嵌套** | `--rad-xs: 6px` · `--rad-sm: 10px` · `--rad-md: 16px` · `--rad-lg: 22px` · `--rad-pill: 999px`<br/>光学内圆角：`--rad-md-inner: 10px` · `--rad-lg-inner: 10px` | 输入框/表格槽用 `rad-sm`；卡片/浮层用 `rad-md`/`rad-lg`；嵌套子项保持内圈圆角小于外圈圆角 |
| **② 多层漫反射阴影** | `--shadow-ambient` · `--shadow-overlay` · `--shadow-control` + `--glass-line` 1px 顶内高光 | 常规卡片仅靠发丝线与微弱 `shadow-ambient`；弹窗/下拉菜单/Toast 使用 `shadow-overlay` 与 `glass-line` |
| **③ 数字排版家族（L1–L3）** | `L1: clamp(48px,6vw,72px) / 700` · `L2: 28px / 650` · `L3: 14px / 600`，统一叠加 `.tnum`（`tabular-nums`）+ `whitespace-nowrap` | 统计大数、分页页码、倒计时、时间戳、配额数值对齐不抖动 |
| **④ 标题家族（中文可读规则）** | `--title-s: clamp(22px,2.2vw,28px)` · `font-weight: 600` · `line-height >= 1.25` · `letter-spacing >= -0.01em` | 全站控制台 `PageHeadPortal` 大标题与落地页章节头统一中文阅读流呼吸感 |
| **⑤ 眉标（Eyebrow）** | `--eyebrow-s: 12px` · `font-weight: 500` · `--eyebrow-track: 0.02em` | 落地页分区导语、控制台分组小标题 |
| **⑥ 按钮与控件高度家族** | `--btn-h: 40px` · `--btn-h-sm: 32px` · `--btn-h-lg: 44px` · 主 CTA 默认全圆胶囊（`--rad-pill`） | 主 CTA 用胶囊形与 `--accent` 成对 `--accent-ink`；破坏性操作优先使用 `danger-outline` |

### 字体家族与防自引规则

- 字体使用 `geist` 本地打包：`GeistSans.variable` 与 `GeistMono.variable`，通过 `--app-font-sans` 与 `--app-font-mono` 在 `:root` 中衔接 `@theme inline`（严禁引入 `Inter`）。
- `@custom-variant dark` 严格同步 `.dark` 类、`data-theme="dark"` 与 `color-scheme`。

---

## 3. UI 组件与 Primitives 规范

所有核心交互组件均基于 **Radix UI Primitives + Tailwind CSS v4** 构建，全站严禁使用浏览器原生 `alert()` / `confirm()` / `prompt()`：

- **弹窗与确认**：`Modal`（基于 `@radix-ui/react-dialog`，含无障碍 `Title`/`Description` 兜底与窄屏底部抽屉）、`ConfirmDialog`（基于 `@radix-ui/react-alert-dialog`）。
- **选择与菜单**：`Select`（`@radix-ui/react-select`）、`DropdownMenu`（`@radix-ui/react-dropdown-menu`）、`Tooltip`（`@radix-ui/react-tooltip`）。
- **开关与分段页签**：`Switch`（`@radix-ui/react-switch`）、`SegmentedControl`（`@radix-ui/react-tabs`，仅横向滚动自身 `scrollLeft`）。
- **通知与列表**：`Toast`（`@radix-ui/react-toast` + `createPortal` 挂载至 `document.body`）、`Pagination`（全站统一分页栏）、`Table`（仅水平 `divide-y` 分隔，禁止斑马纹）。
- **图标与 Markdown**：功能图标统一使用 `@iconify/react`（`lucide:*`）；第三方品牌图标使用 `simple-icons:*` + `var(--brand-*)`；`Markdown` 组件通过 `markdown-it` 规则注入 `.md-*` 精确类名，实现全站 CSS 零裸标签后代选择器。

---

## 4. 布局与响应式壳层

1. **产品即演示首页（`/`）**：顶部 56px 粘性顶栏（包含低调 `ThemeToggle`）、Hero 主视图、内嵌可点击交互的 `IdentityConsolePreview` 产品控制台切片、`DeveloperIntegrationSection`（Radix Tabs 切换 OIDC / JWT / 微信小程序集成指南）。
2. **认证与外部授权流（`/login`、`/register`、`/2fa`、`/consent`、`/device` 等）**：桌面端左侧恒定深邃品牌面板（`--brand-panel-bg`），右侧表单与高对比交互卡片，移动端自动单列化。
3. **三段式控制台壳层（`(dashboard)/*`）**：
   - 顶栏 `TopBar`（56px 粘性，含菜单切换、`⌘K` 命令面板检索、主题切换与头像菜单）；
   - 左侧导航轨 `Rail`（`>900px` 为 228px 可折叠轨，`761–900px` 自动收折为图标脊，`<=760px` 收折为顶栏下方横滑粘性导航条 `MobileNavStrip`）；
   - 中栏主内容流 + 右侧粘性模块槽 `ModulesSlot`（由 `:has(.modules-sticky:not(:empty))` 控制，页面无模块注册时自动收起右轨、不占白空）。

---

## 5. 代码与静态门禁红线

1. 全站无 `Inter` 字体引用、无 `: any` / `as any` 类型逃逸、无 `window.alert/confirm/prompt`、无 `h-screen`（统一使用 `100dvh` / `min-h-[100dvh]`）。
2. 严禁出现"卡片套卡片"、斑马纹表格与未在 `globals.css` 定义的 CSS 变量。
3. 静态检查命令清单（在 `web/` 目录运行）：
   - `node .\node_modules\typescript\bin\tsc --noEmit`
   - `node .\node_modules\vitest\vitest.mjs run`
   - `$env:SSO_BACKEND_ORIGIN='http://127.0.0.1:8080'; node .\node_modules\next\dist\bin\next build`
