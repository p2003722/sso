# SSO 客户端 SDK

面向接入方的官方客户端 SDK 与接入文档。

| 目标端 | 用法 | 位置 |
| :--- | :--- | :--- |
| **微信小程序 / uni-app / H5 / React Native / Node** | `sso-miniapp-sdk`（零依赖 TS SDK，ESM + CJS + d.ts） | [`miniapp/`](./miniapp/README.md) |
| **iOS / Android / Flutter / 任意 HTTP 客户端** | 直接调用 REST 接口，附 Swift / Kotlin / Dart 示例 | [`docs/REST.md`](./docs/REST.md) |
| **标准 Web 后端（Next.js / Auth.js / Python / Go）** | OIDC 授权码 + PKCE | 根目录 [`skill.md`](../skill.md)、[`sso_sdk_examples.md`](../sso_sdk_examples.md) |

## SDK 能做什么

- **登录**：小程序端 `wx.login` 的 code 直接交给 SSO 服务端换票（服务端代执行 `jscode2session`），客户端**无需自建后端、不接触 AppSecret**
- **手机号**：直接复用微信「手机号快捷验证」能力，一次 `bindPhone(code)` 完成真实号码绑定与冲突校验
- **资料维护**：用户名、昵称、头像（含图片上传）、邮箱 / 手机号绑定状态、活动会话查看与下线
- **令牌治理**：自动持久化、到期前自动续期、401 自动刷新重试、并发刷新单飞、登出清理

## 快速开始

```bash
cd miniapp && npm i && npm run build && npm test
```

```js
const { SSOClient } = require('sso-miniapp-sdk');

const sso = new SSOClient({ baseUrl: 'https://sso.example.com', clientId: 'YOUR_CLIENT_ID' });

const result = await sso.login();                       // 自动 wx.login
if (result.status === 'authorized') {
  await sso.updateProfile({ username: 'new_name' });    // 改用户名
  await sso.bindPhone(phoneCodeFromButton);             // 绑微信手机号
}
```

完整示例见 [`miniapp/examples/wechat-miniprogram/`](./miniapp/examples/wechat-miniprogram/README.md)。
