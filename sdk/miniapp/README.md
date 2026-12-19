# sso-miniapp-sdk

SSO 统一身份认证中心的**小程序 / App / H5 通用客户端 SDK**。零第三方依赖，TypeScript 编写，同时产出 ESM、CommonJS 与 `.d.ts`。

一套代码覆盖：**微信小程序 · uni-app · H5 · React Native · Node 脚本 · 原生 App（走 REST）**。

- 服务端代执行 `jscode2session`，**小程序端不需要自建后端，也不会接触 AppSecret**
- 登录三态（已授权 / 未注册 / 未授权）归一化为可判别的联合类型
- 令牌自动持久化、**到期前自动续期**、401 自动刷新重试、并发刷新单飞
- 用户名 / 昵称 / 头像 / 微信手机号一站式读写

---

## 安装

```bash
npm i sso-miniapp-sdk
```

微信小程序需在开发者工具中执行「工具 → 构建 npm」；也可以直接把 `dist/cjs/` 拷进 `miniprogram_npm/sso-miniapp-sdk/`。

## 30 秒上手（微信小程序）

```js
// utils/sso.js
const { SSOClient } = require('sso-miniapp-sdk');

module.exports.sso = new SSOClient({
  baseUrl: 'https://sso.example.com',
  clientId: 'YOUR_CLIENT_ID',
  // 小程序是公开客户端，不要填 clientSecret
});
```

```js
// pages/profile/profile.js
const { sso } = require('../../utils/sso');

Page({
  async onLoad() {
    const result = await sso.login();          // 自动调用 wx.login

    if (result.status === 'authorized') {
      this.setData({ user: result.user });     // 直接进入
      return;
    }
    if (result.status === 'unregistered') {
      wx.navigateTo({ url: `/pages/webview/index?url=${encodeURIComponent(result.bindUrl)}` });
      return;                                   // 引导注册 / 绑定
    }
    wx.navigateTo({ url: `/pages/webview/index?url=${encodeURIComponent(result.consentUrl)}` });
  },

  // 修改用户名与昵称
  async onSave() {
    try {
      const user = await sso.updateProfile({ username: 'new_name', displayName: '新昵称' });
      wx.showToast({ title: '已保存' });
    } catch (err) {
      wx.showToast({ title: err.message, icon: 'none' });   // 后端中文原因可直接展示
    }
  },

  // <button open-type="getPhoneNumber" bindgetphonenumber="onPhone">
  async onPhone(e) {
    if (!e.detail.code) return;
    const res = await sso.bindPhone(e.detail.code);
    console.log('已绑定手机号', res.phone, res.phoneVerified);
  },
});
```

## H5 / uni-app / React Native

同一套 API，传输层自动切到 `fetch`：

```ts
import { SSOClient } from 'sso-miniapp-sdk';

const sso = new SSOClient({
  baseUrl: 'https://sso.example.com',
  clientId: 'YOUR_CLIENT_ID',
});

// H5 无法调用 wx.login，需要自行取得 code（例如通过后端换票或扫码流程）
const result = await sso.login({ code });
```

> uni-app 小程序端会自动探测到 `wx`；H5 端请自行传入 `code`，或改用标准 OIDC 授权码 + PKCE 流程。

## API

### 构造参数 `SSOClientOptions`

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `baseUrl` | string | SSO 服务地址（必填） |
| `clientId` | string | 应用 Client ID（必填） |
| `clientSecret` | string | 仅机密客户端需要；**小程序 / App 请勿填写** |
| `storage` | TokenStorage | 令牌存储，默认 `wx.storage → localStorage → 内存` 自动选择 |
| `transport` | Transport | 网络层，默认 `wx.request → fetch` 自动选择 |
| `timeout` | number | 请求超时，默认 15000ms |
| `autoRelogin` | boolean | 401 且刷新失败时在小程序环境自动重登，默认 true |
| `onLoginState` | fn | 登录态变化回调 |

### 方法

| 方法 | 说明 |
| :--- | :--- |
| `login(options?)` | 登录。省略 `code` 时自动 `wx.login`；传 `phoneCode` 可「登录 + 绑手机号」一次完成 |
| `getAccessToken()` | 取可用令牌，必要时自动刷新；无登录态返回 `null` |
| `isAuthenticated()` | 是否已有本地登录态（不发请求） |
| `getCachedUser()` | 读取缓存资料 |
| `getProfile()` | 拉取最新资料 |
| `updateProfile({username, displayName, avatarUrl})` | 修改资料；用户名 30 天限改一次，失败抛出可直接展示的中文原因 |
| `bindPhone(phoneCode)` | 用微信 `getPhoneNumber` 的 code 绑定真实手机号 |
| `uploadAvatar(filePathOrFile)` | 上传头像（小程序传 `tempFilePath`，H5 传 `File`，自动注入安全签名） |
| `bindExist({tempToken, identifier, password})` | **原生绑定已有账号**（免跳 WebView，成功直接转为已登录态） |
| `bindNew({tempToken, username, password, ...})` | **原生注册并绑定新账号**（免跳 WebView，成功直接转为已登录态） |
| `getConsentInfo(consentToken)` | 获取应用授权确认信息（展示请求的权限范围） |
| `approveConsent({consentToken, scopes?})` | 原生确认授权 |
| `getSessions()` / `revokeSession(id)` | 活动会话查看与强制下线 |
| `logout()` | 服务端登出 + 清空本地令牌 |
| `refresh()` | 手动刷新令牌（一般无需调用） |
| `request(method, path, body?)` | 通用逃生舱：自带鉴权、加签与自动续期，可调用未封装接口 |

### 原生 WXML 登录与绑定（免跳 WebView）

当 `sso.login()` 返回 `status === 'unregistered'`（有 `tempToken`）时，可通过小程序原生弹窗或表单直接完成绑定：

```js
// 1. 原生绑定已有账号
const res = await sso.bindExist({
  tempToken: result.tempToken,
  identifier: 'user123',
  password: 'password123',
});
// 成功后已直接处于已登录态 (res.status === 'authorized')，可以直接使用！

// 2. 原生注册新账号并绑定
const res = await sso.bindNew({
  tempToken: result.tempToken,
  username: 'new_user',
  password: 'password123',
  displayName: '新用户昵称',
});
```

### 错误处理

所有失败都会抛出 `SSOError`：

```ts
try {
  await sso.bindPhone(code);
} catch (err) {
  err.status;   // 409 = 手机号被占用；400 = code 失效；401 = 未登录
  err.message;  // 后端返回的中文提示，可直接 toast
  err.data;     // 原始响应体
}
```

## 后端需要准备什么

管理后台「应用管理 → 编辑应用」：

1. **微信小程序 AppID / AppSecret**（AppSecret 以 AES-256-GCM 加密落库，接口只回传掩码）；也可在「系统设置」里配置全局兜底凭据 `wechat_miniapp_app_id` / `wechat_miniapp_app_secret`
2. 应用类型建议设为**公开客户端**（否则小程序必须携带 client_secret，存在泄露风险）
3. 需要「零点击建号」时开启**微信免密无感登录（自动建号）**
4. 微信公众平台登记 **request 合法域名**（HTTPS）

对应端点：

| 用途 | 端点 |
| :--- | :--- |
| 小程序原生登录 | `POST /api/miniapp/login` |
| 手机号快捷绑定 | `POST /api/miniapp/phone-bind` |
| 资料读写 | `GET/PUT /api/user/profile` |
| 头像上传 | `POST /api/user/upload-avatar` |
| 令牌刷新 | `POST /api/oauth/token`（`grant_type=refresh_token`） |

## 自定义存储 / 传输

```ts
import { SSOClient, type TokenStorage, type Transport } from 'sso-miniapp-sdk';

const secureStorage: TokenStorage = {
  get: async (k) => myKeychain.read(k),
  set: async (k, v) => myKeychain.write(k, v),
  remove: async (k) => myKeychain.delete(k),
};

const uniTransport: Transport = async (req) =>
  new Promise((resolve, reject) => {
    uni.request({
      url: req.url,
      method: req.method,
      data: req.body,
      header: req.headers,
      success: (res) => resolve({ status: res.statusCode, body: String(res.data) }),
      fail: reject,
    });
  });

const sso = new SSOClient({ baseUrl, clientId, storage: secureStorage, transport: uniTransport });
```

## 开发与测试

```bash
npm run typecheck   # 严格模式类型检查
npm run build       # 产出 dist/{esm,cjs,types}
npm test            # 构建后运行 node:test 单元测试（18 个用例）
```

## 目录

```
miniapp/
├── src/
│   ├── client.ts      # SSOClient 主体：登录、续期、资料读写、401 重试
│   ├── platform.ts    # 平台适配：wx / fetch / 存储 / 上传
│   ├── types.ts       # 严格类型与 SSOError
│   └── index.ts       # 统一导出
├── test/client.test.js
└── examples/wechat-miniprogram/
```
