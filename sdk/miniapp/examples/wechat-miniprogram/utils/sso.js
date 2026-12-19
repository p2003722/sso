/**
 * SSO 客户端单例。
 *
 * 在小程序中推荐全局只创建一个实例：SDK 内部会按 clientId 持久化令牌，
 * 页面之间共享登录态，冷启动时无需重新登录。
 */
const { SSOClient } = require('sso-miniapp-sdk');

const sso = new SSOClient({
  // SSO 服务地址（需在小程序后台「request 合法域名」中登记）
  baseUrl: 'https://sso.example.com',
  // 管理后台创建应用后得到的 Client ID
  clientId: 'YOUR_CLIENT_ID',
  // ⚠️ 小程序属于公开客户端，请勿在此填写 clientSecret
  // clientSecret: '',
});

module.exports = { sso };
