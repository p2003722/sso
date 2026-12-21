# SSO 统一身份认证系统 (OIDC & Multi-Tenant Portal)

本系统是一个工业级、现代化、高内聚的 **SSO 统一身份认证中心**，完全兼容 OAuth 2.0 与 OpenID Connect (OIDC) 规范。系统支持邮箱、验证码、双因子认证 (2FA/TOTP) 及通行密钥 (Passkey) 等本地安全认证方式，并无缝集成了 GitHub、Google、微信、QQ、飞书、Apple 等 15 个主流社交平台极速登录。

系统采用“**配置热更新，运行零重启**”的设计原则，除了基础的引导参数外，所有系统选项（第三方 Keys、限流策略、SMTP、SMS、会话生命周期等）均支持在管理员面板热更新并即时生效。

---

## 🧭 系统全局技术架构

系统前后端采用彻底的分离架构：
* **认证中心后端 (`server/`)**：基于 Go 语言，采用 Chi 轻量级高性能 HTTP 路由引擎，配合 GORM 框架管理 SQLite 数据库（内嵌纯 Go 驱动，零 CGO 依赖），内置 JWKS 非对称密钥签名器。
* **统一控制面板前端 (`web/`)**：基于 Next.js 16 (Turbopack 引擎) 与 React 搭建，采用 TypeScript 严格类型进行业务约束，样式层纯 Vanilla CSS 构建，融合 Apple 极简与 VoltAgent 科技感深色暗黑风格。

```
                       ┌─────────────────────────────────────────┐
                       │            用户浏览器 (Browser)          │
                       └──────────────────┬──────────────────────┘
                                          │ OAuth / OIDC 交互
                                          ▼
  ┌────────────────────────────────────────────────────────────────────────────────┐
  │                               统一控制面板前端 (web/)                            │
  │  - Next.js 16 App Router    - Vanilla CSS (Volt Theme)  - TS 严格类型安全         │
  │  - TOTP 2FA 扫码绑定        - WebAuthn Passkey 免密     - 渐变分类图标展示        │
  └───────────────────────────────────────┬────────────────────────────────────────┘
                                          │ JSON APIs / CORS
                                          ▼
  ┌────────────────────────────────────────────────────────────────────────────────┐
  │                               认证中心后端 (server/)                           │
  │  - Go & Chi High-Perf Router        - GORM & SQLite Data Engine                │
  │  - JWKS / RS256 Non-Symmetric Sign  - Session/Cookie & Stateless JWT Engine    │
  │  - Token Family Rotation Detector   - Back-channel Single Logout (SLO) Dispatch│
  │  - Sliding-window IP Rate Limiter   - ip2region Location Geo-IP Loader         │
  └────────────────────────────────────────────────────────────────────────────────┘
```

---

## 🛠️ 技术栈详情

| 组件 | 选用技术 / 库 | 特性与作用 |
|:---|:---|:---|
| **后端语言** | Go 1.22+ | 极高的并发性能、极低运行时内存开销。 |
| **HTTP 路由** | go-chi/chi/v5 | 轻量、符合 `net/http` 标准，支持无缝中间件链路。 |
| **ORM 引擎** | GORM (SQLite) | 自动数据库物理迁移，简化数据存取；单文件部署，生产建议单实例。 |
| **加密与安全** | golang.org/x/crypto/bcrypt | 本地账户密码采用高强度 `bcrypt` 哈希，加盐存储。 |
| **数据加密** | AES-256-GCM (crypto/aes) | 敏感配置（SMTP/SMS 密钥）采用 AES-256-GCM 对称加密存储。 |
| **双因子 (2FA)** | pquerna/otp | TOTP 算法，生成与校验 2FA 二维码及一次性口令。 |
| **通行密钥** | go-webauthn/webauthn | WebAuthn FIDO2 标准，支持指纹、面容及硬件 Key 免密登录。 |
| **IP 本地定位** | lionsoul2014/ip2region | 热加载数据库，实现秒级高精度离线 IP 归属地解析。 |
| **前端框架** | Next.js 16.2+ & React | Turbopack 引擎加持，全路由静态/动态数据预渲染。 |
| **组件通信** | fetch API (with Credentials) | 携带 HttpOnly Cookie，严格配置 CORS 跨域信道。 |
| **样式体系** | Vanilla CSS (CSS Variables) | 自研 VoltAgent / Claude 风格暗黑设计系统，微秒级 CSS 硬件加速过渡。 |

---

## 🔑 安全性与系统深度特性

### 1. 两步验证 (2FA) 与通行密钥 (Passkey)
* **极简三档化融合 (Radix UI Select)**：为消除交互冗余，将“已开启/已关闭”开关及策略选项卡合并，采用高颜值 Radix UI Select 组件，提供 **“已关闭 (登录免验)”**、**“智能模式 (异地验证)”** 和 **“严格模式 (每次验证)”** 三档安全防线，且切换时智能引导 2FA 绑定启用或二次解绑 Modal。
* **2FA/TOTP 双因子保障**：开启后，密码登录成功仍需输入身份验证器 App 产生的 6 位数动态验证码，全面阻断暴力破解。
* **2FA 开关与 TOTP 密钥彻底解耦**：两步验证（2FA）的启用状态与身份验证器（TOTP）密钥的生命周期彻底解耦。管理员端禁用 2FA 仅代表关闭二次核验防线，并不清除用户已绑定的 TOTP 密钥；解绑用户 TOTP 仅清理该验证介质，不与 2FA 全局开关状态发生强制级联修改，大幅提高了验证体系的灵活性。

* **Passkey (WebAuthn) 强认证**：系统支持绑定通行密钥，调用浏览器与物理设备硬件级加密模块（指纹、面容及硬件 Key 免密登录），可替代传统密码，或作为高安全级操作的安全核验。

### 2. 防篡改设备指纹 (Device ID) 绑定与登录风控
* **防篡改指纹签发**：系统自动在客户端 `device_id` Cookie 中提取或签发 UUID 设备指纹，并使用后端 `device_signing_key` 密钥进行 **HMAC-SHA256** 安全加签，生成 `[UUID].[signature]` 防篡改设备标识。
* **会话劫持强退 (Session Hijacked)**：`sessions` 数据库表引入 `device_id` 属性。在每次会话校验（`ValidateSession` / `ValidateSessionByID`）中进行指纹强一致性碰撞，若发现指纹不匹配或丢失，则判定为**会话被劫持**，立刻在数据库中销毁（Delete）会话强制下线，并同步清理客户端 Cookie 阻断后续访问。
* **敏感临时 Token 设备锁定**：针对两步验证临时令牌 (`TwoFactorTempToken`)、二次安全核验令牌 (`SecurityVerifyToken`) 以及重置密码令牌 (`PasswordResetToken`)，均在生成时将签名与防篡改设备指纹绑定。即使 Token 泄露，黑客在其他设备上重放也会因设备指纹指征不符被立刻拦截。
* **30天/7天双窗口智能风控**：
  * **常用地判定**：7 天内活跃登录天数 $\ge$ 2 天，或 30 天内活跃登录天数 $\ge$ 5 天的城市。内网 IP段（`10.x.x.x`、`192.168.x.x`、保留 IP 等）被自动识别为 `"local"` 常用地。
  * **常用设备判定**：30 天内使用该设备指纹成功登录过 3 次及以上。
  * 仅当两者均满足且模式为“智能模式”时，登录才会自动免去两步验证，大幅提升用户日常操作体验。

### 3. 应用级独立 Session 双轨隔离与单点登出 (App Sessions & SLO)
系统将「浏览器门户主会话」与「第三方应用独立设备会话」彻底解耦，互不占额、互不覆盖：
* **双轨会话模型（v24）**：
  * **`portal`（网页门户主会话）**：仅统计浏览器 SSO 门户登录态，受系统设置 `max_user_sessions`（默认 `10` 个）限制，超限按创建时间 FIFO 淘汰并记录 `session_auto_revoke` 审计日志。
  * **`app`（应用级独立会话）**：按 `(user_id, client_id)` 独立计数，支持在应用管理中配置 **`session_mode`**（`portal` 默认共享门户 / `app` 纯独立应用 / `hybrid` 混合模式）、**`max_app_sessions_per_user`**（默认 `5`，填 `0` 表示不限）与 **`app_session_ttl_hours`**（默认 `0` 沿用系统默认）。超限时按 `last_active_at ASC, created_at ASC` 仅淘汰本应用内最旧设备，绝不影响门户或其他应用。
* **浏览器 Cookie 零污染**：进入独立应用授权流后（`session_mode=app`，或 `hybrid` 模式传 `session_scope=app` / `client_type=app`），系统通过短时流态 Cookie（`oauth_app_flow` / `sso_app_auth`）承接登录与 Consent 确认，全程绝不写入或覆写浏览器 `sso_session` Cookie；门户校验（`ValidateSession`）显式拒绝 `session_type='app'`，杜绝跨作用域冒用。
* **OIDC Discovery 与精准单点登出 (SLO)**：
  * `/.well-known/openid-configuration` 已声明 `end_session_endpoint`、`backchannel_logout_supported`、`backchannel_logout_session_supported` 及 `sid` 声明。
  * `/api/auth/logout` 支持 `id_token_hint`（支持已过期令牌，按 `sid` 精准注销）或 `client_id + session_scope=app` 精准退出指定应用，并支持自定义 App Scheme 回跳与 `state` 透传；均不会清除浏览器门户 `sso_session`。
  * `TriggerBackchannelLogout` 对 `app` 会话**仅**向所属 `client_id` 的 `backchannel_logout_uri` 推送包含精确 `sub`、`aud` 与 `sid` 的 RS256 签名 `logout_token`。
* **令牌与会话强联动**：`refresh_tokens` 绑定 `session_id`，刷新续期强校验会话存活并滑动续签、保持 `sid` 与 `aud`；`/api/oauth/token/revoke` 吊销 RT 会同步销毁关联的 `app` 会话；`/api/oauth/introspect` 对 AT/RT 均联动检查会话存活。
* **双轨分区管理界面**：个人中心 `/sessions` 与管理后台 `/admin/users` 会话 Tab 均分区展示「网页门户会话（用量/上限）」与「各应用独立会话（按应用分组、平台标签、登录/活跃/到期时间）」，支持单条下线和按应用一键全部下线。

### 4. 全站数据分页体系 (Full-site Pagination)
为防止海量用户与审计日志的累积压垮数据库和浏览器渲染性能，系统对全站所有列表强制进行分页切片处理：
* **用户管理 (Users)**：后端在 GORM 层实现服务端物理分页（支持 SQL `LIMIT / OFFSET` 检索）。
* **编辑 Modal 内子列表**：日志（10条/页）、会话及社交绑定（5条/页）实现前端切片分页。
* **应用列表与详情**：应用列表（5条/页）、已授权用户（5条/页）、审计日志（10条/页）和用户专属日志（5条/页）全部支持轻量级前端分页，并保证状态变动时页码智能回退。

### 5. 极致微动效统一 (Apple-style Kinetics)
* **响应提速**：将页面入场上滑渐入（`.animate-fade-in-up`）和登录框（`.auth-form-wrapper`）动画执行时长统一收缩至 **`0.4s`**，并采用顺滑的贝塞尔曲线 `cubic-bezier(0.16, 1, 0.3, 1)`。
* **紧凑的 Stagger 加载**：卡片网格和子项列表的延时步长由 `60ms` 缩减为 **`30ms`**，极大增强了系统的科技敏捷感。
* **加载防抖与秒开优化**：去掉了用户管理等页面挂载时的 300ms 无谓延时，同时重构骨架屏和真实内容 DOM，使整个页面在秒开的同时能自然连贯地完成滑上入场。

### 6. 离线 IP 定位与 API 速率限制
* **ip2region 离线库热更新**：后端内置定位查询引擎。管理员可以直接在后台网页上传最新的 `ip2region.xdb` 数据库，免重启秒级生效。
* **分段 API 滑动窗口限流**：根据 IP 地址对登录端点、验证码发送端点及通用 API 分别实现加权滑动窗口限流频次控制，阻断扫描爆破攻击。客户端 IP 仅在请求来自 `TRUSTED_PROXIES` 白名单内的可信反向代理时才采信转发头，防止伪造 `X-Forwarded-For` 绕过限流。

### 7. Token 轮换检测与防重放 (Refresh Token Rotation)
* **Token Family 链式回滚**：当使用 Refresh Token 刷新 Access Token 时，旧的 Refresh Token 被作废，系统同时签发一个新的 Refresh Token，形成链路。
* **重放攻击阻断**：若系统检测到已被作废的旧 Refresh Token 再次请求换取令牌，将立即判定发生重放攻击（Token Reuse Detected），从而**废弃该链条下派生的所有令牌与会话**，保证账户绝对安全。

### 8. 微信生态无感免密静默登录与微信外优雅引导 (WeChat Seamless Mode)
专为一次性抽奖、答题、营销裂变等免注册业务场景打造的高转化认证闭环：
* **微信内置浏览器（MicroMessenger）全静默直通**：
  * 检测到微信环境自动发起微信公众号（服务号）网页授权（支持 `snsapi_userinfo` 与极致静默 `snsapi_base`）；
  * **全新微信用户免绑建号**：若该微信此前未在系统绑定任何账号，**彻底跳过原有的 `/social-bind` 账号绑定/手机号验证页**，后端直接在底层自动生成独立账户（`wechat_mp_时间戳+随机码`）、绑定 `unionid`（及降级 `openid`）、同步微信昵称与生成几何头像，生成 Session Cookie 并秒级重定向回业务应用，实现**零输入、零点击、零停顿**；
  * 老用户再次访问时秒级识别身份直接放行。
* **微信外部移动端优雅自适应（Apple 微晶设计）**：
  * 当活动链接在 iOS Safari / Android Chrome 等外部浏览器打开时，自动拦截避免微信官方报错白屏；
  * 展示微信立体绿色微晶卡片与流体光晕，提供**「一键复制活动链接」**按钮（带剪贴板写入与轻量 Toast 提示），并保留折叠式账号密码备用登录入口。
* **PC 桌面端扫码直连**：
  * 自动基于当前活动链接生成高清动态二维码，支持手机微信「扫一扫」直接在手机端唤起无感登录。
* **应用级安全与权限隔离**：
  * 在应用管理中配备**「微信免密无感登录（自动建号）」**独立开关（字段 `allow_auto_register`，默认关闭）；
  * 客户端亦可通过在授权请求中传递参数 `seamless=wechat` 或 `mode=wechat_seamless` 显式开启；
  * 严肃后台（如 Admin 仪表盘）严密阻断，营销轻应用按需开启。

### 9. 安全加固 (Security Hardening)
* **密码策略**：密码必须包含大写字母、小写字母、数字、特殊字符中的至少 3 种，不能与最近 5 次密码相同。登录失败锁定策略可通过系统设置配置。
* **敏感数据加密**：SMTP 密码、SMS 密钥、社交登录 ClientSecret、Apple 私钥 PEM、小程序 AppSecret 等敏感配置统一采用 AES-256-GCM 加密存储（`ENC:` 前缀），管理端接口只回传掩码；审计日志中的邮箱/手机号自动脱敏。
* **OAuth 端点安全**：Token Introspection 和 Revocation 端点均要求客户端认证（Basic Auth 或 form body），符合 RFC 7009/7662 安全要求。
* **Access Token 受众绑定 (aud)**：经 OAuth 应用流程（授权码、小程序登录、社交绑定）签发的 access_token 一律写入 `aud = client_id`，refresh 轮换后受众绑定保持不变；第三方资源服务器用 JWKS 公钥本地验签时校验 `aud` 与自身一致即可，从密码学上杜绝应用 A 的令牌被拿去应用 B 重放（详见 `sdk/docs/REST.md`）。
* **CORS 控制**：生产环境禁止允许 localhost 来源，必须通过 `ADDITIONAL_CORS_ORIGINS` 显式配置允许的跨域来源。
* **冗余审计清除**：移除了 OAuth `/token` 换码接口中冗余的 `app_login` 审计记录，只对浏览器用户的 `app_authorize` 进行记录，在架构上杜绝了对三方后端服务器 IP 的隐私暴露风险。
* **具体社交渠道展示汉化**：在安全日志、管理端审计日志、用户管理日志及控制面板中，全面汉化动态解析社交登录事件（例如 `通过 GitHub 登录`），并解析 2FA 模式修改详情（如 `更新两步验证模式: 智能模式`）。
* **会话详情弹窗支持**：在活跃会话管理中引入独立 Modal 弹窗，显示会话 ID、防篡改设备指纹、双 IP/归属地及 UA，严格控制冒泡冲突。

### 10. 小程序 / App 原生 SDK 与微信手机号快捷绑定 (MiniApp & Native SDK)
为微信小程序、uni-app、原生 App 提供**免自建后端**的接入通道，官方 SDK 位于 `sdk/miniapp/`（零第三方依赖 TypeScript，产出 ESM + CJS + `.d.ts`）：
* **服务端代执行 `jscode2session`**：小程序只需把 `wx.login()` 的 code 交给 `POST /api/miniapp/login`，由 SSO 服务端换取 unionid（唯一身份标识；未绑定微信开放平台拿不到 unionid 时直接报明确配置错误，不降级 openid），**客户端不接触 AppSecret、也无需自己的后端**。
* **应用级 + 全局级双层凭据**：每个应用可在「应用管理 → 编辑应用」配置独立的小程序 AppID / AppSecret（AES-256-GCM 加密落库、接口只回传掩码、掩码值回写不会覆盖真实密钥）；未配置时回落到「系统设置 → 微信小程序」的全局兜底凭据。
* **微信手机号快捷绑定**：`POST /api/miniapp/phone-bind` 用 `button open-type="getPhoneNumber"` 下发的一次性 code 直接换取真实手机号并完成绑定与冲突校验（409 表示号码被占用），也可在登录请求里带上 `phone_code` **一次调用完成「登录 + 绑手机号」**。
* **三态登录契约统一**：`/api/miniapp/login` 与历史的 `/api/auth/miniapp/exchange` 共用同一套三态机（已授权 / 未注册引导绑定 / 已注册未授权），SDK 将其归一化为可判别的联合类型；开启应用「自动建号」开关后新用户零点击直接建号发牌。
* **令牌自治**：SDK 内置令牌持久化、到期前自动续期、401 自动刷新重试、并发刷新单飞（避免 refresh_token 轮换互相踩死），并与 Web 端共用同一套会话与审计体系。
* **公开客户端支持修复**：修正了 GORM 对带 `default:true` 标签的零值字段跳过写入的问题，此前**无法创建 `is_confidential=false` 的公开客户端**（小程序 / SPA 必须依赖该类型）。
* **原生端接入**：iOS / Android / Flutter 可直接按 `sdk/docs/REST.md` 调用 REST 接口（附 Swift / Kotlin / Dart 示例）。

### 11. AI Agent 身份接入与智能运维 (Agent Identity & AI Ops)
系统为 AI Agent 时代提供完整的身份基础设施与智能运维能力：
* **Device Authorization Grant (RFC 8628)**：无浏览器的 AI Agent / CLI / IoT 设备通过 `POST /api/oauth/device_authorization` 获取 `device_code` 与人类可读的 `user_code`，用户在浏览器 `/device` 确认页批准后，Agent 轮询 token 端点领取令牌。严格实现 `authorization_pending` / `slow_down`（自动递增轮询间隔）/ `access_denied` / `expired_token` 状态机，令牌原子消费防重放。
* **Client Credentials Grant**：机密客户端可获取纯机器令牌（不代表任何用户），`act` 声明标识 Agent 身份。
* **动态客户端注册 (RFC 7591)**：MCP 客户端、自助接入的 Agent 可通过 `POST /api/oauth/register` 自助注册 OAuth 客户端，无需管理员手动建应用；机密客户端注册时一次性下发明文 `client_secret`，公开客户端（`token_endpoint_auth_method=none`）走 PKCE 不下发密钥。**默认关闭**（开放注册端点有被刷风险），管理员可在系统设置中开启，开启后 `registration_endpoint` 才广播到 OIDC discovery。
* **Agent 委托授权（人机协同确认）**：Agent 以 client 凭证调用 `POST /api/agent-auth/request` 请求代表用户执行敏感操作 → 系统经短信/邮件向目标用户下发 6 位确认码（5 次错误锁定）→ 用户在「Agent 授权」页确认 → Agent 轮询领取**窄范围、短时效（10 分钟）、绑定 client_id** 的委托令牌（JWT 含 RFC 8693 `act` 声明，资源服务器可区分"谁在操作"与"代表谁"）。
* **AI 安全巡检引擎**：管理端 `/admin/ai` 内置规则化异常检测（本地引擎、零 LLM 依赖）：账号爆破锁定、单 IP 高频登录、单用户多 IP 登录（凭证泄露信号）、会话批量挤退、浏览器指纹频繁变更、Agent 委托高频拒绝、30 天未活跃的僵尸管理员账号；输出 0-100 健康评分与 Markdown 报告。
* **对话式 AI 运维助手**：接入任意 OpenAI 兼容 LLM（端点/模型/API Key 在管理端热配置，Key 以 AES-256-GCM 加密存储），通过 function calling 调用只读工具（`search_users` 搜索用户、`query_audit_logs` 查询审计日志、`query_user_sessions` 查询用户门户会话与各应用独立会话分组、`get_security_report` 生成巡检报告、`get_platform_stats` 获取含门户/应用拆分的平台统计）回答运维问题；**写操作（禁用/启用用户、强退会话）采用二段确认**——LLM 只能产出建议动作，必须由管理员点击确认后经 `/api/admin/ai/action` 执行（其中 `revoke_user_sessions` 支持可选 `client_id` 仅精准强退指定应用的独立会话，不伤及门户或其他应用；严禁对超级管理员执行写操作），全部操作进审计日志（`ai_assistant_*` 前缀）。

---

## 📂 目录结构与模块说明

```
sso/
├── server/                           # Go 高性能后端
│   ├── cmd/server/main.go            # 后端唯一主程序入口
│   ├── internal/
│   │   ├── config/                   # 物理环境变量加载（.env 引导）
│   │   ├── database/                 # GORM 配置、数据连接与 Models 模型定义
│   │   ├── handler/                  # HTTP 接口层 (Auth, Admin, User, OAuth 控制器)
│   │   ├── crypto/                   # AES-256-GCM 加解密工具
│   │   ├── middleware/               # 安全中间件 (JWT 提取, Session 拦截, CORS 控制, 限流)
│   │   ├── provider/                 # 适配器模式实现的 15 个社交 OAuth 登录连接器
│   │   ├── service/                  # 核心业务服务层 (包含 Token、WebAuthn、SSO 业务处理)
│   │   └── router/                   # API 及静态文件路由树定义
│   └── .env.example                  # 基础环境变量配置模板
├── web/                              # Next.js 16 前端
│   ├── src/
│   │   ├── app/                      # Next.js App Router (各 dashboard、profile 路由页面)
│   │   │   ├── (auth)/               # 统一身份认证鉴权页面 (Login, Register, 2FA setup)
│   │   │   ├── (dashboard)/          # 系统控制面板 (Profile 页拆分为 5 个子组件)
│   │   │   └── globals.css           # Claude 风格 Vanilla CSS 暗黑核心样式库 (2600+行)
│   │   ├── components/               # 抽象出的 UI 组件库、Avatar/Logo 裁剪器
│   │   ├── hooks/                    # 自定义 Toast、Confirm 统一状态 Hook
│   │   ├── lib/                      # 全局 API client
│   │   └── types/                    # 严格 TypeScript 类型约束定义
│   └── next.config.ts                # Next.js 静态输出与模块编译器配置
├── sdk/                              # 官方客户端 SDK 与接入文档
│   ├── miniapp/                      # 零依赖 TS SDK（微信小程序 / uni-app / H5 / RN / Node）
│   │   ├── src/                      # client.ts 主体、platform.ts 平台适配、types.ts 严格类型
│   │   ├── test/                     # node:test 单元测试（18 个用例）
│   │   └── examples/wechat-miniprogram/  # 可直接拷贝的小程序「账号资料」页示例
│   └── docs/REST.md                  # iOS / Android / Flutter 原生接入指南
```

---

## ⚡ 快速部署与配置启动

### 1. 后端服务启动

```bash
cd server
# 复制环境变量（首次）
cp .env.example .env
# 运行后端服务（系统检测到 SQLite 缺失会自动创建数据库并执行迁移，并在本地自动签发 RSA JWT 公私钥对）
go run ./cmd/server/
```
* 默认监听：`http://localhost:8080`
* 初始化超级管理员：`admin@sso.local`，密码自动生成（查看启动日志）或通过环境变量 `ADMIN_DEFAULT_PASSWORD` 指定
* 发现配置（OIDC Discovery）：`http://localhost:8080/.well-known/openid-configuration`
* OAuth 2.0 元数据（RFC 8414）：`http://localhost:8080/.well-known/oauth-authorization-server`
* 签名公钥集（JWKS）：`http://localhost:8080/.well-known/jwks.json`

### 2. 前端服务启动

```bash
cd web
# 安装项目依赖
npm install
# 运行开发服务器 (Turbopack 加持)
npm run dev
# 或编译打包生产包
npm run build
npm run start
```
* 默认监听：`http://localhost:3000`

---

## 📑 核心 API 路由参考

### OAuth 2.0 / OIDC 协议端点
* **`GET /api/oauth/authorize`**：授权请求端点。当未登录时，系统会自动将浏览器重定向到前端 `/login` 页面，并利用 HttpOnly Cookie 缓存授权参数。支持可选 `session_scope=app`（兼容 `client_type=app`，用于 `hybrid` 模式声明签发独立应用会话）与 `client_platform`（兼容 `device_type`，如 `android`/`ios`/`windows`/`macos`/`linux`/`tv`/`wechat`/`web`）；支持携带参数 `seamless=wechat` 或目标应用开启免密建号时，触发微信生态极速无感直通。
* **`POST /api/oauth/token`**：令牌交换端点。支持机密客户端的 `Basic Auth` 头部校验、授权码与客户端严格绑定校验，以及 PKCE（RFC 7636，**默认仅允许 `S256`（推荐）**，管理员可在「系统设置 → 会话与安全」按需切换兼容 `plain`，Discovery 元数据同步动态变更）的 `code_verifier` 校验与降级防护。
* **`GET /api/oauth/userinfo`**：用户信息端点。携带 `Bearer Token` 换取标准 OIDC 用户字段（包含 `sub` 唯一标识）。
* **`POST /api/oauth/token/revoke`**：令牌废弃端点。标准 RFC 7009 接口，用于失效指定的 Refresh Token（并联动销毁关联的 `app` 独立会话）。**需要客户端认证**（Basic Auth 或 form body 的 client_id + client_secret）。
* **`POST /api/oauth/introspect`**：Token 校验端点。标准 RFC 7662 接口，支持校验 Access Token 与 Refresh Token 及其绑定会话存活状态（返回 `sid`、`session_type`）。**需要客户端认证**。
* **`GET/POST /api/auth/logout`**：单点登出端点（已在 Discovery `end_session_endpoint` 暴露）。支持 `id_token_hint`（支持已过期令牌，按 `sid` 精准注销）、`client_id + session_scope=app`（精准退出指定应用独立会话，绝不清除门户 `sso_session`）、自定义 App Scheme `post_logout_redirect_uri` 与 `state` 透传；并对 `app` 会话仅向所属 `client_id` 推送精确 `sub + aud + sid` 的 Back-channel Logout。

### 个人账号管理接口
* **`GET /api/user/profile`**：获取当前账户详情。
* **`PUT /api/user/profile`**：更新用户资料（支持更新绑定邮箱、手机、修改密码）。
* **`GET /api/user/sessions`**：双轨返回当前账户的活跃会话（含 `portal_limit`、`portal_count`、`portal_sessions`、`app_groups`，同时保留兼容 `sessions` 数组），支持按 ID 注销单条会话（`DELETE /api/user/sessions/{id}`）。
* **`DELETE /api/user/sessions/apps/{clientId}`**：一键下线当前用户在指定应用下的全部独立设备会话（不影响门户与其他应用）。
* **`DELETE /api/user/consents/{id}`**：主动撤销对某一个客户端应用的授权绑定。

### 小程序 / 原生 App 端点（SDK）
* **`POST /api/miniapp/login`**：小程序原生登录。入参 `client_id` + `wx.login()` 的 `code`（可选 `phone_code` / `nickname` / `avatar_url`），服务端代为执行 `jscode2session` 后返回三态之一；机密客户端需附 `client_secret`，公开客户端免密钥。
* **`POST /api/miniapp/phone-bind`**：微信手机号快捷绑定。`Bearer Token` + `{ client_id, code }`，返回绑定后的手机号与验证状态；号码冲突返回 409，code 失效返回 400。
* **`GET/PUT /api/user/profile`**、**`POST /api/user/upload-avatar`**、**`GET/DELETE /api/user/sessions`**：小程序 / App 使用 `Bearer Access Token` 直接复用，无需 Cookie 与设备指纹。
* **`POST /api/auth/miniapp/exchange`**：兼容入口，由业务后端直传 `unionid` 换票（Server-to-Server，按规约不记录带 IP 的用户审计）。

### AI Agent 接入端点（Device Flow / Client Credentials / 委托授权）
* **`POST /api/oauth/device_authorization`**：设备授权端点（RFC 8628）。入参 client 认证 + `scope`，返回 `device_code` / `user_code` / `verification_uri(_complete)` / `interval`。
* **`GET /api/oauth/device/verify`**：浏览器确认页读取待授权请求的只读展示信息（应用名、scope）。
* **`POST /api/oauth/device/approve` · `/deny`**：已登录用户在 `/device` 页批准或拒绝设备登录。
* **`POST /api/oauth/token`**（`grant_type=urn:ietf:params:oauth:grant-type:device_code`）：设备轮询换取令牌，标准状态机（`authorization_pending` / `slow_down` / `access_denied` / `expired_token`）。
* **`POST /api/oauth/token`**（`grant_type=client_credentials`）：机密客户端获取纯机器令牌（`act` 声明标识 Agent）。
* **`POST /api/oauth/register`**：动态客户端注册（RFC 7591）。供 MCP 客户端、自助接入的 Agent 无需管理员介入即可注册 OAuth 客户端，返回 `client_id`（机密客户端另含一次性明文 `client_secret`）。**默认关闭**，需管理员在「系统设置 → 动态客户端注册」开启；关闭时返回 403，开启后仅广播在 OIDC discovery 的 `registration_endpoint` 中。
* **`POST /api/agent-auth/request`**：Agent 用 client 凭证发起委托请求（`target_email`/`target_phone` + `action` + `scopes`），系统向目标用户下发确认码。
* **`POST /api/agent-auth/confirm` · `/deny`**：目标用户凭确认码批准 / 拒绝委托（需登录）。
* **`POST /api/agent-auth/poll`**：Agent 轮询领取委托令牌（校验归属，原子消费防重复领取）。
* **`GET /api/user/agent-delegations`**：用户在「Agent 授权」页查看自己的委托记录。

### 管理员后台控制接口
* **`GET /api/admin/users`**：获取、检索系统注册用户列表（服务端分页）。
* **`PUT /api/admin/users/{id}/status`**：动态启用/禁用特定账户状态。
* **`GET/POST/PUT /api/admin/apps`**：创建、查询及更新注册的 OAuth 客户端应用（支持设置应用主页 Homepage URL、分类展示图标、BackchannelLogoutURI，以及应用级会话策略 `session_mode`、`max_app_sessions_per_user`、`app_session_ttl_hours`）。
* **`DELETE /api/admin/users/{id}/sessions/apps/{clientId}`**：强制下线目标用户在指定应用下的全部独立设备会话（受超级管理员保护守卫限制）。
* **`GET /api/admin/logs`**：全站行为审计日志审计。
* **`POST /api/admin/settings`**：全站系统设置（安全参数、SMTP发件、SMS、三方平台 Keys 等）数据库热写入。
* **`GET/PUT /api/admin/apps/{id}/miniapp-credentials`**：读写应用级微信小程序凭据（AppSecret 加密存储、只回传掩码，提交掩码值不会覆盖原密钥，提交 `clear` 可清除）。
* **`GET /api/admin/ai/report`**：规则化安全巡检报告（`?window=24` 指定分析窗口小时数），返回结构化 findings + 健康评分（含门户/应用独立会话拆分统计）+ Markdown。
* **`POST /api/admin/ai/chat`**：对话式 AI 运维助手（LLM function calling，内置 `search_users`、`query_audit_logs`、`query_user_sessions`、`get_security_report`、`get_platform_stats` 五项只读工具）。
* **`POST /api/admin/ai/action`**：AI 建议写操作的二段确认执行（`disable_user` / `enable_user` / `revoke_user_sessions`；其中 `revoke_user_sessions` 支持可选 `client_id` 仅强退指定应用的独立会话）。

---

## 🔒 安全部署建议

### HTTPS 配置

本服务默认使用 HTTP。生产环境部署时 **必须** 通过反向代理（如 Nginx）配置 TLS 终止：

```nginx
server {
    listen 443 ssl;
    server_name sso.example.com;
    
    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### 环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `APP_ENV` | 运行环境（development/production） | production |
| `ENCRYPTION_KEY` | 敏感数据加密密钥（**生产环境必填**，缺失拒绝启动） | 无 |
| `SSO_SIGN_KEY` | 接口签名密钥（**生产环境必填**，禁止回落内置默认值） | 无 |
| `TRUSTED_PROXIES` | 可信反向代理 CIDR 白名单（逗号分隔）。仅命中白名单的直连对端才采信 `X-Real-IP`/`X-Forwarded-For`，防止伪造头绕过 IP 限流 | 空（仅用 RemoteAddr） |
| `RSA_PRIVATE_KEY_PATH` | JWT RS256 私钥路径（首启自动生成） | `./data/jwt_rsa.pem` |
| `RSA_PREVIOUS_PUBLIC_KEY_PATH` | 密钥轮换：上一代公钥路径，过渡期内新旧 kid 同时进 JWKS 并可验签 | 无 |
| `ADMIN_DEFAULT_PASSWORD` | 管理员初始密码 | 自动生成 |
| `ADDITIONAL_CORS_ORIGINS` | 额外允许的跨域来源（逗号分隔） | 无 |
