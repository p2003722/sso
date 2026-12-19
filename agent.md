# Agent Handover & Technical Architecture Guide - Antigravity

本指南由 **Antigravity (高级 Agentic 编码助手)** 编写，旨在记录本项目在架构演进、业务重构以及视觉调优过程中的核心技术细节与底层决策。当后续有其他 Agent 或是开发者接管本项目时，请以本指南作为架构设计与编码规范的最高参考标准。

---

## 🏗️ 核心重构板块与底层决策

### 1. 后端：Session 会话超限强退与 Back-channel SLO
* **业务挑战**：当管理员将“最大活动会话数”设置为 $N$ 时，用户的第 $N+1$ 次登录必须触发对最老登录凭证的挤出，且不能在子应用中遗留“未同步退出”的登录态。
* **实现方案**：
  * **配置层**：`SystemSettings` 新增字段 `MaxActiveSessions`。该参数支持在管理员页面 `/admin/settings` 进行热修改并实时生效。
  * **清理机制**：在用户登录成功并调用 `AuthService.CreateSession` 时：
    1. 查询当前用户在 `sessions` 表中 `expires_at > NOW()` 且未注销的记录。
    2. 若记录总数 $\ge$ `MaxActiveSessions`，按 `created_at ASC` 排序，筛选出最老的一批记录进行强退（置为无效并记录审计日志 `session_auto_revoke`）。
  * **单点登出推送 (Back-channel SLO)**：在任何 Session 被强制注销时（包含超限强退、管理员拉黑、用户主动注销等），异步开启 Goroutine 触发单点登出分发：
    ```go
    go s.sendBackchannelLogoutRequest(sess.UserID, app.ClientID, app.BackchannelLogoutURI, sc.SessionID)
    ```
    它向各子应用登记的 `BackchannelLogoutURI` 发送 `POST` 请求，携带有包含 `sid`（会话ID）的 RS256 签名 `logout_token`，由子应用后端接管并彻底使本地会话失效。

### 2. 前端：全站数据列表的多级分页架构
* **业务挑战**：必须在所有出现数据列表的页面（无论是否在弹窗/Modal中）全面加上分页支持，并且在高频写操作下（如解绑 Passkey、强退设备、撤销授权）页码和切片数据不能错乱。
* **实现方案**：
  * **服务端分页**：针对全局 `admin/users` 数据，在 GORM 中使用 `.Limit(pageSize).Offset((page-1)*pageSize)`，并连同 `Total` 字段返回，前端利用分页控制栏发起异步拉取。
  * **客户端分页（内存切片）**：针对单用户的安全日志、活跃会话、社交绑定，或单应用的已授权用户和审计日志。在 Modal 首次激活或刷新时全量拉取数据并存储在 React State 中，在渲染时使用：
    ```typescript
    const paginatedItems = items.slice((page - 1) * pageSize, page * pageSize);
    ```
  * **边界保护**：每次发生 `DELETE`（如注销会话、撤销应用）操作时，都会动态判定 `(items.length - 1) <= (page - 1) * pageSize`。若为真且 `page > 1`，自动将 `page` 减 1，彻底消除了删除页面最后一条数据时导致页面呈现空白的 UI bug。

### 3. 前端：微动效大统一与响应提速 (VoltAgent Theme)
* **页面滑入动画**：将原本耗时较长的全局上滑渐入动画（`.animate-fade-in-up`）的持续时间从 `0.6s` 缩短至 **`0.4s`**，并继续使用优雅减速的贝塞尔曲线 `cubic-bezier(0.16, 1, 0.3, 1)`。这给用户带来了敏捷轻快的页面加载体验。
* **列表 Stagger 延迟**：卡片列表与行数据的阶梯延迟步长由 `60ms` 缩短至 **`30ms`**，极大减轻了加载过程中的视觉拉伸感。
* **控制面板（Dashboard）动画等比提速**：
  * 统计卡片（`admin-stat-card`）的 `:nth-child(n)` 延迟均调整为 `30ms` 步长（从 0ms 至 90ms）。
  * 底部面板的延迟时间由 `0.24s` 提速至 **`0.12s`**，确保数据卡片和下方列表的进入具有完美错落感。
* **首屏“秒开”与动画冲突优化**：
  * **秒开逻辑**：在 `admin/users/page.tsx` 中引入 `isFirstMount`（`useRef`）。组件首次 Mount 时绕过 300ms 的 debounce 延迟直接拉取数据，打字搜索时重新应用 300ms 防抖，将首屏呈现提速了 300ms。
  * **动效重构**：将 `TableSkeleton` 从真实数据的最外层容器中剥离，避免使用动态 className。在极速秒开时，React 会直接 Mount 真实列表，使其能从头完整播放 fadeInUp 滑入；在慢速加载时，列表内容就地淡入，消除了骨架屏切换时的“闪现与下沉”。

### 4. 前端：UI 细节修缮与 Tab 规范化
* **搜索框图标规范化**：去掉复杂的外部绝对定位 SVG，直接使用 `<Input>` 组件原生的 `icon="lucide:search"`。由于组件底层在检测到 `icon` 时会自动应用 `paddingLeft: '38px'`，因此图标得以在正确位置居中渲染，且文字排版优雅安全。
* **下划线隐藏**：在 `globals.css` 中将 `.pagination-container` 默认自带的 `border-top` 上边框删除。避免了表格底边框与分页栏边框重叠产生的视觉杂乱感。
* **Modal Tab 样式规范化**：在应用详情 Modal 中将写错且无样式的类名（`tab-btn` -> `tab` / `tab-active`）修正为项目全局定义的标准 Tab 样式，成功找回了 Hover 变色及亮色指示滑轨的滑行效果。

### 5. 后端：OIDC /userinfo 401 校验与头像绝对 URL 转化
* **OIDC /userinfo 401 修复**：
  * **问题**：在 OIDC /userinfo 请求中，由于 Access Token 的 `SessionID` 保存的是 Session UUID，而原有的 `ValidateSession` 会对传入的 Token 进行 SHA-256 哈希计算去查询 `sessions` 表中的 `token_hash`，这导致对 UUID 匹配失败，引发 401 Unauthorized。
  * **解决方案**：我们在 `AuthService` 中新增了 `ValidateSessionByID` 方法，对于已经被 JWT 签名校验可信的 `SessionID` UUID，免去哈希直接使用 `id = ?` 进行主键匹配。
* **头像绝对路径转换**：
  * **设计决策**：数据库中用户头像统一只存储相对路径（如 `/uploads/xxx.jpg`），以兼容不同的域名迁移。但是在面向 HTTP 客户端返回用户信息（`/api/auth/me`、`/api/user/profile`、`/api/oauth/userinfo`）时，后端会在接口返回前自动读取 system settings 中的 `frontend_url` 拼装为绝对路径，确保在不同端口/域名的三方应用中能够正确载入。
* **SameSite Cookie 状态防覆盖**：
  * 将 Session Cookie 的 `SameSite` 统一设置为 `Lax`（非 localhost 时 `Secure=true`），兼顾安全性与标准 OAuth 重定向流程兼容性。OAuth state cookie 保持 `SameSite=None`（跨站回调所需）。

### 6. 安全：防篡改设备指纹 (Device ID) 与登录风控策略
* **设计背景**：原有的 Session 机制在客户端容易被 XSS/物理手段复制并用于 Session 劫持，且没有针对异地和高危设备的智能 2FA 拦截。
* **技术决策**：
  * **防篡改数字签名**：在客户端 `device_id` Cookie 中签发 UUID 设备指纹并结合 `device_signing_key` 采用 **HMAC-SHA256** 加签（格式 `[UUID].[signature]`），任何篡改将直接令签名失效。
  * **双向绑定及销毁（Session Hijacked）**：`sessions` 数据库物理表添加 `device_id` 列。对于任何接口请求，在 `ValidateSession` 核心拦截器中计算防篡改签名并比对 Session 中的 `device_id`。一旦出现指纹不匹配，即刻判定为会话被劫持，并**在数据库中永久 Delete 物理 Session 记录**，让攻击者与受害者同步下线，保证绝对安全。
  * **敏感临时凭证防重放**：对 2FA 临时 Token、敏感设置二次核验 Token、密码重置 Token 在生成时将其签名和客户端设备指纹深度融合。即使 Token 被截获，在攻击者设备上也完全无法被解析与重放。
  * **双窗口定位及内网放行**：常用地通过 7天($\ge 2$天)/30天($\ge 5$天) 双滑动窗口做频次统计；常用设备通过 30天内使用该设备登录过 $\ge 3$ 次做阈值统计；当局域网 IP（`10.x.x.x`、`192.168.x.x` 等）定位为 `"保留 保留"` 或 `"内网"` 时，强制转换判定为本地局域网（`"local"`）直接绕过 2FA 安全防线。

### 7. 前端：2FA 三档化 Select 组件融合与审计日志动态汉化
* **设计背景**：之前的 2FA 选项是由主开关以及 Tabs 选项卡独立控制，不仅排版繁冗，而且“关闭两步验证”和“宽松模式不验证”对于大部分用户逻辑认知重复。同时，原有的操作类型如第三方登录、解绑以及两步验证设置未作汉化展示，直接显示底层 action 的 key 字符串（如 `update_2fa_mode`），体验极差。
* **技术决策**：
  * **三档化 Radix UI Select 融合**：在个人中心 Profile 页中，将繁杂的 Tabs 控件合并为了精美的自定义 `Select` 组件，提供“已关闭”、“智能模式”、“严格模式”三档，高度契合大厂风控配置交互。
  * **会话详情隔离**：在活跃会话管理表格中集成整行点击查看 Session 详细参数的 Modal（展示 Device ID、双 IP、定位和完整 UA），并通过为强退、折叠按钮配置 `e.stopPropagation()` 完美隔离了点击冒泡导致的交互冲突。
  * **冗余审计剔除**：去除了 OAuth 授权码交换 token 时被动自动触发的 `app_login` 审计记录（该记录会泄露三方应用的后端服务器公网 IP），只保留用户真实浏览器环境触发的 `app_authorize` 审计记录。
  * **操作日志具体社交渠道动态汉化**：在全站五个日志及控制面板页面中，重构列表渲染，引入通用 `getActionLabel` 转换辅助方法，将 `social_login` 等动作动态解析 `metadata.provider`，实时汉化输出为具体的社交渠道事件（如 `通过 GitHub 登录`），并对 `update_2fa_mode` 解析其 metadata 里的 mode 返回具体两步验证修改描述（如 `更新两步验证模式: 智能模式`）。

---

### 8. 小程序 / App 原生 SDK 与微信手机号快捷绑定 (v2.2 新增)
* **三态机单一实现**：`internal/handler/miniapp_flow.go` 是小程序登录三态（未注册 / 已注册未授权 / 已授权发牌）的**唯一实现**。`POST /api/miniapp/login`（服务端代执行 jscode2session）与 `POST /api/auth/miniapp/exchange`（业务后端直传 unionid）共用它，**严禁在任一入口另写一份状态判定**，否则两条链路的行为会漂移。
* **微信接口调用只在 service 层**：`internal/service/miniapp.go` 统一封装 jscode2session / stable_token / getuserphonenumber，并带 access_token 内存缓存（提前 5 分钟过期）。handler 不得直接拼接微信 URL。
* **凭据双层解析**：应用级 `applications.wechat_miniapp_app_id/secret` 优先，缺失时回落到系统设置 `wechat_miniapp_app_id/secret`。AppSecret 一律以 `ENC:` 前缀的 AES-256-GCM 密文落库，管理端只回传掩码；**收到含 `*` 的掩码值必须跳过写入**，`clear` 才表示清除。
* **密钥不得出现在任何客户端可见文本中**：微信接口 URL 自带 `secret=`，Go 的网络错误会包含完整 URL。`service/miniapp.go` 的 `do()` 只在服务端日志记录经 `redactSecrets()` 脱敏后的内容，对外统一返回固定文案。**新增微信调用时必须沿用该封装**。
* **原生端无 Cookie / 无设备指纹**：`/api/miniapp/*` 与 Bearer 调用走纯无状态 JWT（`sid` 为空），`ValidateSession` 的指纹碰撞在 deviceID 为空时不触发，因此不会因为缺少 `device_id` Cookie 而误判会话劫持。自动建号路径例外：它会创建一次真实 Session 以便在「活跃会话」中可见与强制下线。
* **审计口径**：`/api/miniapp/login` 由用户设备直连，允许记录带 IP 的审计（`miniapp_login`、`miniapp_auto_register`、`bind_phone_miniapp`）；`/api/auth/miniapp/exchange` 属于 Server-to-Server，**不得**新增带 IP 的用户审计。手机号写入 metadata 前交由 `AuditService` 统一脱敏，不要提前手工打码。
* **SDK 约束**：`sdk/miniapp/` 必须保持零第三方依赖、严格 TypeScript（`noImplicitAny` / `noUnusedLocals`），并同时产出 ESM + CJS + d.ts；源码相对导入必须写 `.js` 后缀，否则 Node ESM 解析失败。**不得使用 `URLSearchParams`、不得动态 `import('node:fs')`** —— 前者小程序运行时不保证存在，后者会让小程序打包器解析失败。
* **GORM 零值陷阱**：带 `default:true` 标签的布尔字段（如 `is_confidential`）在 `Create` 时会被 GORM 跳过并落到数据库默认值，导致无法创建公开客户端。`OAuthService.CreateApplication` 已在创建后显式回写全部布尔开关，**新增带默认值的布尔列时必须同样处理**。

## 📝 核心开发与编码守则 (Handover Constraints)

### 1. 前端 TypeScript 严格模式与构建防线
* **TypeScript 守则**：本项目不允许使用隐式 `any`。在编写 React 组件、Hooks 或处理 API 响应时，必须对数据结构进行类型约束（如 `UserRow`, `LogEntry`, `UserSession` 等接口定义）。
* **Next.js 构建测试**：任何前端改动**必须**在 `/web` 目录下执行 `npm run build`。只有在 Next.js 16 编译器和 Turbopack 构建完全绿灯时，才能认为修改是安全且符合发布标准的。

### 2. 交互与动效一致性规范
* **CSS 统一类名**：
  * 全局页面最外层容器**必须**绑定 `className="animate-fade-in-up"` 以确保入场动效一致。
  * 容器内部有 Stagger 依次载入诉求的列表/卡片网格，**必须**使用 `stagger-children` 作为父容器类名。
  * 弹窗/Modal 中的选项卡切换，**必须**使用 `<div className="tabs">` 作为容器，子项使用 `tab` 和 `tab-active` 进行 className 控制，严禁另起炉灶编写内联 border 样式。

### 3. 后端 API 规范与 OIDC 兼容性
* **OIDC 元数据一致**：在修改后端路由或新增公开认证端点时，必须同步修改 `OIDCDiscovery` 处理器（路由为 `/.well-known/openid-configuration`），保证 `discovery` 字典参数与实际支持的端点完全同步。
* **Token 撤销规范 (RFC 7009)**：
  * 必须保留 `/api/oauth/token/revoke` 端点。此端点由 OIDC 发现机制对外广播，第三方客户端库（如 Auth.js、Python Authlib）在退登时会主动调用它吊销 Refresh Token，该接口对于保障已签发长期凭证的生命周期安全不可或缺。
  * **此端点必须携带客户端认证（Basic Auth 或 form body 的 client_id + client_secret），符合 RFC 7009 安全要求。**
  * 此接口无论在成功撤销或是传入无效 Token 时，均应遵循标准规范返回 `200 OK`，避免对外泄露密钥有效性。
* **Token Introspection 规范 (RFC 7662)**：
  * `/api/oauth/introspect` 端点同样必须携带客户端认证，防止未授权方探测 Token 有效性。

### 4. 安全加固规范 (v2.0 新增)
* **密码策略**：密码必须至少 8 位，包含大写字母、小写字母、数字、特殊字符中的至少 3 种。密码不能与最近 5 次使用的密码相同。
* **错误处理**：所有 handler 中的 `err.Error()` 必须通过 `sanitizeError(err)` 转换后再返回客户端，禁止直接暴露服务层错误信息。
* **敏感数据**：SMTP、SMS 等凭证在存储时必须经过 `internal/crypto` 包的 AES-256-GCM 加密（前缀 `ENC:`）。审计日志中的邮箱/手机号必须脱敏存储。
* **CORS 规范**：生产环境禁止允许 localhost 来源，禁止使用通配符域名。必须通过 `ADDITIONAL_CORS_ORIGINS` 环境变量显式配置允许的跨域来源。
* **Profile 页面架构**：已拆分为 5 个独立子组件（PasswordModal、TwoFactorSection、PasskeySection、BindingSection、CancelAccountModal），新增功能应作为独立组件添加，禁止在主页面中继续堆砌代码。
* **防篡改指纹与凭证校验**：对所有的敏感临时 Token 及会话增加防篡改设备指纹绑定。更改会话校验逻辑时，一旦碰撞失败，必须彻底执行数据库 GORM 删除，绝对禁止仅在内存中置空。
* **动态日志汉化规范**：若往系统中添加新的审计 action，必须同步在前端 5 个日志管理页面中更新对应的 Label 与 Description，结合 `metadata` 动态解析具体渠道，严禁直接展示裸英文字段。
* **排除被动服务器审计**：严禁在非浏览器发起（如 Server-to-Server 的 Token 换取接口）流程中记录带有 IP 地址的审计，避免泄露对接的三方后端服务器 IP。
* **小程序 / SDK 改动守则**：改动 `/api/miniapp/*` 或 `sdk/miniapp/` 后，必须同时跑通 `go test ./internal/...` 与 `cd sdk/miniapp && npm test`（20 个用例覆盖登录三态、令牌续期单飞、401 重试、手机号绑定与错误映射）；新增审计 action 仍需同步 7 处日志/面板映射（logs、admin/logs、admin、admin/users、admin/apps、profile、modules）的 Label 与 Description。

### 5. 安全加固规范 (v2.3 新增)
* **敏感凭据统一加密**：所有落库的第三方凭据（SMTP/SMS 密码、社交登录 ClientSecret、Apple PrivateKeyPEM、小程序 AppSecret）必须经 `service.EncryptSecretWithKey`（AES-256-GCM，`ENC:` 前缀）加密；管理端 GET 只回传掩码或 `has_secret` 布尔值；PUT 收到含 `*` 的掩码值必须跳过写入，`clear` 表示显式清除。**新增任何凭据字段时必须沿用该模式，严禁明文落库。**
* **生产环境强制密钥**：`APP_ENV=production` 时 `SSO_SIGN_KEY` 与 `ENCRYPTION_KEY` 必填，`config.Load()` 会直接报错拒绝启动；硬编码默认签名密钥仅允许开发环境兜底。
* **客户端 IP 可信代理策略**：全系统统一使用 `middleware.ClientIP(r)`（handler 侧为 `ExtractIP` 委托）。仅当 TCP 直连对端命中 `TRUSTED_PROXIES` CIDR 白名单时才采信 `X-Real-IP` / `X-Forwarded-For`（XFF 从右向左剥离可信代理）。**严禁在任何位置直接读取转发头**，否则限流与异地风控可被伪造头绕过。
* **限流算法**：`middleware.RateLimiter` 为加权滑动窗口（prev 窗口按重叠比例折算），状态在进程内存中——本系统仅支持单实例部署，多实例需先引入 Redis 等共享存储。
* **JWT 密钥轮换**：签名只用当前私钥（`RSA_PRIVATE_KEY_PATH`）；可选配置 `RSA_PREVIOUS_PUBLIC_KEY_PATH`，其公钥会与当前公钥一起出现在 JWKS，且 `ValidateAccessToken` 按 `kid` 自动匹配旧公钥验签。轮换流程：生成新密钥对 → 把旧 pem 路径填到 `RSA_PREVIOUS_PUBLIC_KEY_PATH` → 换 `RSA_PRIVATE_KEY_PATH` 指向新私钥 → 重启 → 待旧令牌全部过期（≥ access token 有效期）后移除旧公钥配置。
* **日志规范**：HTTP 访问日志走 `log/slog` JSON 结构化输出（request_id / method / path / status / duration / ip）。`RequestID` 中间件位于最外层，handler 内可用 `middleware.GetRequestID(r.Context())` 串联业务日志。panic 恢复必须带 request_id 与堆栈。
* **清理任务位置**：周期性清理（过期会话、注销账号级联物理删除、过期重置令牌）统一在 `service.CleanupService`，main.go 只负责定时调度，禁止把业务逻辑写回启动文件。
* **HTTP 超时**：Server 全局 Read/Write 超时 120s；大文件上传端点（如 xdb ≤512MB）必须在 handler 内用 `http.NewResponseController` 单独放宽 deadline，并保留精确的 MaxBytesReader/ParseMultipartForm 上限。

### 6. AI Agent 身份接入与智能运维规范 (v2.4 新增)
* **Agent 状态机单一实现**：Device Flow（RFC 8628）与 Agent 委托授权（Phase C）的完整状态机都在 `service/agent.go` 的 `AgentService` 中收口，`handler/agent.go` 只做 HTTP 编解码与错误映射。**严禁在 handler 另写状态判定**，否则轮询语义会漂移。
* **凭证只存哈希、原子消费防重放**：`device_code` / 委托确认码 / 委托令牌一律只存 SHA-256 哈希，明文仅在签发响应中出现一次。令牌领取必须用 `WHERE ... AND (consumed=false | status='approved')` 的条件更新 + 校验 `RowsAffected`，杜绝并发双花。轮询限频（`slow_down`）**只作用于 pending 态**——一旦 approved/denied/expired 必须立即响应，不能被限频挡住。
* **委托令牌 = 窄范围 + 短时效 + act 声明**：Agent 代人操作的令牌由 `TokenService.GenerateAgentAccessToken` 签发，`sub`=被代理用户、`act.sub`=Agent 的 client_id、有效期 10 分钟。资源服务器据 `act` 区分「谁在操作」与「代表谁」。`act` 声明同时广播在 OIDC discovery 的 `claims_supported` 中。
* **新 grant 接入位置**：`client_credentials` 与 `urn:ietf:params:oauth:grant-type:device_code` 由 `OAuthHandler.Token` 分发到注入的 `AgentHandler`（见 `SetAgentHandler`）。新增 grant 必须同步更新 `OIDCDiscovery` 的 `grant_types_supported`。这些机器端点（`/api/oauth/*`、`/api/agent-auth/*`）已在签名中间件白名单中，由第三方 Agent 直连、不带内部签名头——**新增机器端点记得同步 `signature.go` 白名单**。
* **动态客户端注册 (RFC 7591) 默认关闭**：`POST /api/oauth/register` 由 `OAuthHandler.RegisterClient` → `OAuthService.RegisterClientDynamic`（复用 `CreateApplication`）实现。**默认关闭**——开放注册端点有被刷爆客户端的风险，由 `allow_dynamic_registration` 系统设置门控（`GetSetting` fallback `"false"`）；关闭时返回 403 `access_denied`，且 `registration_endpoint` 不广播到 OIDC discovery（`OIDCDiscovery` 用 `dynamicRegistrationEnabled()` 动态决定）。安全约束：`redirect_uris` 至少一条且必须为合法 http(s) 绝对地址；`token_endpoint_auth_method=none` → 公开客户端**不下发明文 secret**（走 PKCE），其余 → 机密客户端一次性下发明文 secret（库内仅存 bcrypt 哈希）。路由挂 `authRateLimiter` 防刷。
* **签名免签白名单的铁律**：只有「调用方无法实现内部 HMAC 签名」的端点才允许进 `signature.go` 免签白名单。对称性要求**只针对官方 SDK 会调用的端点**：服务端要求验签的，SDK 必须加签（`signer.ts` 白名单不含它）；二者方向必须一致。
  - **`/api/miniapp/*` 绝不可免签**——官方 SDK（`sdk/miniapp/src/signer.ts`）本就自动加签，服务端必须验签。单方面给 miniapp 免签虽不致请求失败（SDK 多带的签名头被忽略），但会让 curl/原生 App/恶意方绕过防篡改与防重放，是**安全削弱**。`sdk/docs/REST.md` 已明确"miniapp 登录/手机号绑定需要签名"。
  - **`/api/agent-auth/*` 只进服务端白名单**——它是第三方 Agent 直连端点，SDK 不调用，故不进 `signer.ts`、不进 `sdk/docs/REST.md`，但仍需进 `docs.go`（通用集成文档）。其安全由 client 凭证认证（request/poll）与用户登录态（confirm/deny）保障，而非签名。
  - 改动前自问：调用方是受控 SDK（应加签、服务端应验签）还是第三方裸客户端（才考虑免签）？同步范围按「谁会调用这个端点」决定，不要机械地"四处全改"。
* **AI 运维只读优先、写操作二段确认**：`service/aiops.go` 的 `AIOpsService` 是纯只读规则引擎（零 LLM 依赖），巡检报告可独立于 LLM 使用。`handler/aiops.go` 的 AI 助手中，LLM **只能查询**（search_users / query_audit_logs / get_security_report / get_platform_stats）；一切写操作必须由 LLM 输出 `[ACTION:{json}]` 指令 → 前端渲染确认卡片 → 管理员点击 → 经 `POST /api/admin/ai/action` 执行。**严禁让 LLM 直接触发写操作**，且每次执行都记 `ai_assistant_*` 审计。
* **LLM API Key 加密**：`llm_api_key` 复用 `SettingLLMAPIKey` + `ENC:` 加密与掩码回传模式，`LLMService.LoadConfig` 读取时解密。LLM 调用只用标准库 `net/http`（OpenAI 兼容 `/chat/completions`），不引入第三方 SDK。
* **审计 action 汉化联动**：已新增的 `device_flow_*`（3 个）、`agent_delegation_*`（4 个）、`ai_assistant_*`（4 个）、`dynamic_client_register`（1 个）共 12 个 action，已在前端 7 处日志/面板映射（logs、admin/logs、admin、admin/users、admin/apps、profile、modules）全部补齐 Label / 颜色 / 动态描述。**后续再加 Agent 相关 action 必须同步这 7 处**，含 `admin/logs/page.tsx` 的 `ActionType` 联合类型。
  - **系统级审计（user_id 为空）的描述写法**：`dynamic_client_register` 这类无关联用户的审计，描述里**严禁用 `${name}`**（空 user_id 会渲染成"用户 ()"），必须改用 `clientId`（来自 metadata.client_id）等实体字段。后端记此类审计时 `LogAudit("", action, ...)` 第一参传空串，但务必在 metadata 写入 `client_id` 供前端描述渲染。
  - **显示范围**：user_id 为空的系统级审计**只出现在管理端全量日志**（admin/logs、admin/page 最近活动、modules.tsx 的 AdminActivityModule，三者都查 `/api/admin/logs` 或 `/api/admin/stats` 无 user_id 过滤）；用户视角页（logs、profile 查 `/api/user/logs`，admin/users 查 `/api/admin/logs?user_id=X`，admin/apps 查 `/api/admin/apps/{id}/logs`）按用户/应用过滤，空 user_id 记录永不显示。即便如此，仍遵循"7 处字典一致"约定补全 label，防止未来过滤逻辑变更时遗漏。
