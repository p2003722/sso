# SSO 统一认证中心 — Web 设计规范（Labs 门户 × AI Studio 工作台）

> **唯一事实源**：`src/app/globals.css`（Tailwind CSS v4 + `@theme inline` + `:root` / `.dark` / `[data-theme="dark"]`）。  
> 如本文档与代码实现存在差异，以 `globals.css` 为准并同步更新本文档。

---

## 1. 设计总纲与双层美学

本系统采用 **Labs 门户 × AI Studio 工作台** 双层统一设计语言，在门户叙事感与控制台精密感之间形成清晰分工：

1. **Labs 门户层（`/` 与认证暗夜舞台）**：
   - 门户画布默认采用暖米白展纸（`--labs-paper: #f3efea` / 深色 `#141517`），首屏与认证侧面板采用深蓝径向暗夜舞台（`--labs-stage` + `.labs-stage-dots` 点阵叠层）。
   - 门户支持 5 套整页动态画布主题（`all` 暖米白 / `create` 浅玫紫 / `develop` 深炭黑薄荷 / `explore` 暖琥珀 / `billing` 晴蓝白），切换分类胶囊时整页底色与顶栏磨砂色平滑过渡。
   - 动效仅限门户舞台（1.24s 抛物线擦拭轮播、整屏吸附宣言、横向画廊映射与液态逐字波浪胶囊），并完整遵循 `prefers-reduced-motion: reduce` 降级。
2. **AI Studio 工作台层（`(dashboard)/*`、表单与授权流）**：
   - 工作台采用纯净中性画布（浅色 `#ffffff` / 侧栏 `#f9fafb`，深色 `#131314` / 侧栏 `#191a1c`）。
   - 主按钮统一为 **墨黑反色全圆胶囊**（`--ink-btn` / `--on-ink-btn`），去掉旧式内凹阴影；次级按钮为 1px 发丝边框无阴影白卡。
   - **Google 蓝**（`--accent`：浅 `#1a73e8` / 深 `#8ab4f8`）收敛用于链接、焦点 3px 光环（`--accent-soft`）与选中提示；状态语义色严格收敛为 `--ok` / `--warn` / `--err` / `--ink-3`。

---

## 2. 核心 Token 速查

| 类别 | Token 与浅 / 深值 | 用途 |
|---|---|---|
| **工作台表面** | `--bg-canvas` `#ffffff` / `#131314`<br/>`--bg-rail` `#f9fafb` / `#191a1c`<br/>`--bg-sunken` `#f1f3f4` / `#212224`<br/>`--bg-active` `#e8eaed` / `#2c2d30` | 主工作区、侧栏、槽底与激活导航胶囊 |
| **边框与文字** | `--border-hairline` `#e5e7eb` / `#2d2e30`<br/>`--border-default` `#dadce0` / `#3c4043`<br/>`--ink-1` `#1f1f1f` / `#e8eaed`<br/>`--ink-2` `#5f6368` / `#9aa0a6`<br/>`--ink-3` `#80868b` / `#80868b` | 1px 发丝分隔、正文层级与辅助说明 |
| **墨黑主按钮与强调色** | `--ink-btn` `#1f1f1f` / `#f1f3f4`<br/>`--on-ink-btn` `#ffffff` / `#131314`<br/>`--accent` `#1a73e8` / `#8ab4f8`<br/>`--accent-soft` `#e8f0fe` / `#1c345c` | 主 CTA 胶囊、开关选中态、Snackbar 底色、链接与焦点光环 |
| **语义状态色** | `--ok` `#137333` / `#81c995`<br/>`--warn` `#b06000` / `#fdd663`<br/>`--err` `#c5221f` / `#f28b82` | 状态徽章、校验错误与确认弹窗图标 |
| **Labs 画布与高光** | `--labs-paper` `#f3efea` / `#141517`<br/>`--pop-mint` `#48f08b` · `--pop-blue` `#5e9bff`<br/>`--pop-amber` `#fcc934` · `--pop-pink` `#ffbdf9` | 门户展纸、授权/异常页底色、宣言高亮词与静态倾斜贴纸 |
| **圆角阶梯** | `--rad-xs: 8px` · `--rad-sm: 12px` · `--rad-md: 16px`<br/>`--rad-lg: 24px` · `--rad-xl: 28px` · `--rad-pill: 9999px` | 输入框/下拉用 `rad-sm`；浮层/菜单用 `rad-md`；弹窗用 `rad-lg`；大卡片/代码卡用 `rad-xl`；按钮/导航/页签用 `rad-pill` |
| **排字与中文防回退** | `--font-sans-cn` = `GeistSans` + 中文字体栈<br/>`--font-mono-cn` = `GeistMono` + 等宽与中文字体栈（防宋体回退） | 全站中英文混排、代码片段与等宽数字 `.tnum` |

### 排版与可读性红线

- 中文大标题严格保持 `letter-spacing >= -0.01em` 与 `line-height >= 1.12`（默认 `1.15–1.25`）。
- 数值、时间戳、设备码与分页页码统一叠加 `.tnum`（`tabular-nums`）。
- 全站保持原有第三方社交图标专色变量 `--brand-*`、`--crop-well` 与 `--icon-invert-filter` 不变。

---

## 3. UI 组件与 Primitives 规范

- **`BrandMark`**（`src/components/ui/BrandMark.tsx`）：墨黑圆角徽记（`bg-[var(--ink-btn)] text-[var(--on-ink-btn)]`），支持 `inverted` 用于暗夜舞台反白。
- **`Button`**：默认 `shape="pill"`，`primary` 为墨黑反色胶囊，`secondary` 为 1px hairline 无阴影，`primary-outline` 为蓝色描边，`danger-outline` 推荐用于破坏性确认。
- **`Input` / `Textarea` / `Select`**：`rad-sm` 圆角与蓝色 3px focus ring（`focus:border-[var(--accent)] focus:shadow-[0_0_0_3px_var(--accent-soft)]`）。
- **`Switch`**：选中态为墨黑轨道 + 反色圆形拇指，未选中为 `--border-default`。
- **`SegmentedControl`**：全圆胶囊凹槽 + 全圆胶囊白色选中块（带 `--shadow-control`）。
- **`Modal` / `ConfirmDialog`**：`rad-lg`（24px）与 `border-[var(--border-hairline)]`，移动端平滑降级为底部抽屉。
- **`Toast`**：深炭黑 Snackbar 风格（`bg-[var(--ink-btn)] text-[var(--on-ink-btn)]`），保留独立 Portal 与稳定定时器（`data-toast-layer` 防误关弹窗）。
- **`ThemeToggle`**：全圆角触发按钮，支持 `compact`、`placement`（`'top' | 'bottom' | 'bottom-end' | 'top-end'`）与 `buttonClassName`。
- **`CodeBlock`**：支持默认浅色与 `tone="dark"` 深炭黑代码卡（`rounded-[var(--rad-xl)]`）。
- **`Labs/*` 共享组件包**：`LiquidPill`、`LabsTopbar`、`LabsHero`（含 `PlayableHeroCard`）、`LabsManifesto`、`LabsShowcase`、`LabsFooter`，配套原生零依赖 `src/lib/usePinScroll.ts`。

---

## 4. 页面架构与外壳

1. **门户首页（`/`）**：
   - 未登录展示完整 Labs 门户：`LabsTopbar`（暗夜透明白字 → 磨砂玻璃）→ `LabsHero` 四幕（集中式认证/墨蓝、OIDC 与 OAuth 2.0/墨绿、Passkey 与风控/暗紫、单点登出与审计/暗金）+ 四角 `PlayableHeroCard` → `LabsManifesto` → `LabsShowcase`（4 分类切主题 + 9 张纯 div 小舞台能力卡）→ `#labs-dx` 开发者接入区（真实 OIDC / CLI 设备码 / 小程序 SDK 示例）→ 收尾 CTA 与静态倾斜贴纸 → `LabsFooter`。
   - 已登录保持自动跳转 `/profile` 逻辑不变。
2. **认证页与外部授权/异常页**：
   - `(auth)/layout.tsx` 右侧 `BrandPanel` 升级为暗夜舞台面板（`var(--labs-stage)` + `.labs-stage-dots` + `SSO · IDENTITY HUB` 眉标 + 3 张 `labs-float-bob` 悬浮玻璃卡）。
   - `/consent`、`/device`、`/auth/relay`、`/auth/callback`、`not-found` 统一使用 `--labs-paper` 暖米白基底、`rad-xl` 卡片与墨黑胶囊按钮。
3. **控制台工作台（`(dashboard)/*`）**：
   - 由 `WorkspaceShell` 接管：桌面端左侧 `w-64` 浅灰侧栏 + 全圆角导航胶囊 + 分组小标题 + 底部快捷链接与用户卡（含 `compact ThemeToggle` 与退出）+ 右侧 `h-14` 粘性标题栏（含 `CommandPalette` 搜索框 + `⌘K`）+ `max-w-6xl` 主内容区。
   - 移动端为 `h-14` 粘性顶栏 + 左侧 Radix Dialog 滑出抽屉。
   - 完整保留 `SECTIONS` 分组、活跃会话/用户计数胶囊、`HeadSlot`、`ModulesSlot`、`sso_rail` localStorage 与 `sso:rail-toggle` 事件。

---

## 5. 代码与工程红线

1. 禁止 emoji（统一使用 `@iconify/react` 或 `BrandMark` 矢量图标）。
2. 禁止 `animate-pulse`、`animate-ping`、`dot-pulse` 与 `zinc-*` 硬编码。
3. 禁止 `alert` / `confirm` / `prompt`、禁止 `: any` / `as any`、禁止 `h-screen`（统一 `100dvh`）。
4. 禁止在 `useEffect` 内同步调用 `setState`（遵循 `react-hooks/set-state-in-effect`）。
5. 构建与校验命令（PowerShell 5.1，在 `web/` 目录执行，严禁直接跑 `npm run build`）：
   - `node .\node_modules\typescript\bin\tsc --noEmit`
   - `npm.cmd run lint`
   - `node .\node_modules\vitest\vitest.mjs run`
   - `$env:SSO_BACKEND_ORIGIN='http://127.0.0.1:8080'; node .\node_modules\next\dist\bin\next build`
