# 微信小程序接入示例

一个可直接拷贝进小程序工程的「账号资料」页面，演示 SDK 的完整用法：
微信登录、三态引导、资料修改、头像上传、手机号快捷绑定、退出登录。

## 目录

```
wechat-miniprogram/
├── utils/sso.js                  # SSOClient 单例（改 baseUrl / clientId 即可）
└── pages/profile/                # 账号资料页
    ├── profile.js
    ├── profile.wxml
    ├── profile.wxss
    └── profile.json
```

## 接入步骤

1. 拷贝 `utils/` 与 `pages/profile/` 到你的小程序工程；
2. 安装 SDK（三选一）：
   - npm：`npm i sso-miniapp-sdk`，然后在微信开发者工具中执行「工具 → 构建 npm」；
   - 直接拷贝 `dist/cjs/*` 到 `miniprogram_npm/sso-miniapp-sdk/`；
   - 或拷贝 `dist/esm/*` 后按 ESM 方式 import；
3. 修改 `utils/sso.js` 中的 `baseUrl` 与 `clientId`；
4. 在 `app.json` 的 `pages` 中注册 `pages/profile/profile`；
5. 在微信公众平台「开发管理 → 服务器域名 → request 合法域名」中登记你的 SSO 域名（必须 HTTPS）。

## 后端准备（管理后台）

| 配置项 | 说明 |
| :--- | :--- |
| 应用类型 | 建议设为**公开客户端**（小程序无法安全保存 client_secret） |
| 微信小程序 AppID / AppSecret | 应用管理 → 编辑应用 → 微信小程序凭据；AppSecret 以 AES-256-GCM 加密存储 |
| 微信免密无感登录（自动建号） | 开启后新用户无需跳转绑定页，直接建号登录 |
| request 合法域名 | SSO 服务域名需为 HTTPS 且证书有效 |

## 手机号快捷绑定的两个前提

1. 小程序需为**已认证的非个人主体**，并开通「手机号快捷验证」能力（微信侧按次计费）；
2. 必须由用户点击 `<button open-type="getPhoneNumber">` 触发，`e.detail.code` 为一次性凭证（约 5 分钟有效，只能使用一次），SDK 会把它交给 SSO 服务端换取真实号码。
