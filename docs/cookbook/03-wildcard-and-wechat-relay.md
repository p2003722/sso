# 配方 03：泛域名回调与微信服务号授权域名中继

## 场景 A：WebVPN / 动态预览环境的泛域名回调

自建 WebVPN、Kubernetes PR 预览环境或 Cloudflare Pages Preview 通常拥有大量动态子域名（如 `https://10-10-0-1-s-p3100.proxy.example.com/__webvpn/callback`），逐条维护白名单几乎不可行。

### 配置方法

在 SSO 管理后台 -> **应用管理** -> 编辑对应应用 -> **回调地址** 中直接填入泛域名通配符：

```text
https://*.proxy.example.com/__webvpn/callback
```

### 内置安全边界（防止开放重定向攻击）

1. **禁止裸顶级通配**：不允许 `https://*.com/callback` 或 `https://*.co.uk/callback`。
2. **仅匹配单级子域**：`https://*.proxy.example.com/callback` 只匹配 `foo.proxy.example.com`，不匹配多级嵌套 `a.b.proxy.example.com` 也不匹配裸域 `proxy.example.com`。
3. **协议防降级**：配置为 `https://` 时拒绝 `http://` 请求；配置为 `http://` 时可自适应升级至 `https://`。
4. **路径精确匹配**：`/callback` 不允许绕过至 `/callback/../../evil`。

---

## 场景 B：突破微信服务号“2 个网页授权域名”上限

微信公众号（服务号）后台只允许填写 **2 个**网页授权域名。当你同时部署了 SSO、PayGate 支付网关以及多个 H5 应用时，名额瞬间用完。

### 解决方案：SSO 内置微信 OAuth 中继端点

1. 在微信公众平台将 **SSO 域名**（如 `sso.example.com`）设为服务号唯一的网页授权域名。
2. 在 PayGate 控制台 -> **系统设置 -> 微信服务号** 中，将 **OAuth 中继地址** 设为：

```text
https://sso.example.com/api/social/wechat-oa-relay
```

3. 后续任何已登记在 SSO 应用列表（且非动态注册 `is_dynamic=false`）的业务域名，都可以通过该中继安全获取微信 `code` 与 `openid`：
   - SSO 会严格校验中继目标域名是否在已登记应用的白名单内，防止任意域名盗用你的服务号授权额度；
   - **重要**：反向代理（如 Nginx）必须对 `/api/` 下发防缓存头（`Cache-Control: private, no-cache, no-store, must-revalidate, max-age=0`、`CDN-Cache-Control: no-store`），防止 302 跳转携带的 `state` 被 CDN 缓存导致跨用户登录异常。
