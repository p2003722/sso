import { formatProviderName } from './utils';

export type AuditBadgeVariant = 'default' | 'success' | 'warning' | 'error' | 'primary';

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  login: '用户登录',
  login_failed: '登录失败',
  login_code: '验证码登录',
  logout: '用户登出',
  register: '用户注册',
  social_login: '第三方登录',
  social_link: '绑定第三方',
  social_unlink: '解绑第三方',
  app_create: '创建应用',
  app_update: '更新应用',
  app_delete: '删除应用',
  user_enable: '启用用户',
  user_disable: '禁用用户',
  upload_ip2region_db: '上传 IP 数据库',
  update_social_config: '更新三方配置',
  admin_test_sms: '测试短信发送',
  admin_test_smtp: '测试邮件发送',
  bind_email: '绑定邮箱',
  unbind_email: '解绑邮箱',
  bind_phone: '绑定手机',
  unbind_phone: '解绑手机',
  update_password: '修改密码',
  cancel_account: '申请注销',
  recover_account: '恢复账号',
  update_system_settings: '更新系统设置',
  admin_unbind_social: '解绑用户社交',
  admin_unbind_email: '解绑用户邮箱',
  admin_unbind_phone: '解绑用户手机',
  admin_delete_user: '删除用户账号',
  admin_reset_2fa: '管理员重置 2FA',
  admin_unbind_totp: '管理员解绑验证器',
  admin_revoke_session: '管理员强退会话',
  admin_revoke_app_sessions: '管理员强退应用会话',
  login_2fa: '两步验证登录',
  login_2fa_failed: '两步验证失败',
  enable_2fa: '开启两步验证',
  disable_2fa: '关闭两步验证',
  update_2fa_mode: '更新两步验证模式',
  revoke_other_sessions: '下线其他设备',
  revoke_app_sessions: '下线应用全部设备',
  unbind_totp: '解绑验证器',
  bind_passkey: '绑定通行密钥',
  login_passkey: '通行密钥登录',
  unbind_passkey: '解绑通行密钥',
  security_verify_passkey: '通行密钥安全核验',
  login_2fa_passkey: '通行密钥两步验证',
  social_bind_passkey: '通行密钥绑定三方',
  social_bind_exist: '关联绑定已有账号',
  social_bind_new: '创建并关联新账号',
  app_authorize: '授权应用',
  app_login: '应用登录',
  miniapp_auto_register: '小程序自动建号',
  bind_phone_miniapp: '小程序绑定手机',
  update_app_miniapp_credentials: '更新小程序凭据',
  miniapp_login: '小程序登录',
  miniapp_authorize: '小程序授权',
  app_unauthorize: '撤销应用授权',
  admin_unbind_passkey: '解绑用户通行密钥',
  admin_generate_password_reset_code: '生成密码重置码',
  reset_password_by_admin_code: '重置码重设密码',
  relay_login: '跨端链接登录',
  relay_login_approve: '确认跨端登录',
  relay_login_deny: '拒绝跨端登录',
  session_auto_revoke: '自动清理超限会话',
  session_browser_changed: '会话浏览器变更',
  device_flow_approve: '设备登录授权',
  device_flow_deny: '拒绝设备登录',
  device_flow_token: '设备令牌发放',
  agent_delegation_request: 'Agent 委托请求',
  agent_delegation_approve: '批准 Agent 委托',
  agent_delegation_deny: '拒绝 Agent 委托',
  agent_delegation_consume: 'Agent 领取委托令牌',
  ai_assistant_chat: 'AI 助手对话',
  ai_assistant_disable_user: 'AI 助手禁用用户',
  ai_assistant_enable_user: 'AI 助手启用用户',
  ai_assistant_revoke_sessions: 'AI 助手强退会话',
  dynamic_client_register: '动态注册客户端',
  upload_avatar: '更新头像',
  update_profile: '更新资料',
};

const TWO_FACTOR_MODE_LABELS: Record<string, string> = {
  off: '已关闭',
  smart: '智能模式',
  strict: '严格模式',
};

const BROWSER_FAMILY_LABELS: Record<string, string> = {
  Other: '其他 / 非浏览器客户端',
  WeChat: '微信内置浏览器',
  Edge: 'Microsoft Edge',
  Chrome: 'Google Chrome',
  Safari: 'Safari',
  Firefox: 'Firefox',
  Opera: 'Opera',
};

const METADATA_FIELD_LABELS: Record<string, string> = {
  app_name: '应用名称',
  client_id: '应用 Client ID',
  redirect_uri: '回调地址',
  scope: '授权权限范围',
  scopes: '授权权限范围',
  silent: '授权方式',
  pkce: 'PKCE 校验',
  session_id: '会话 ID',
  session_type: '会话类型',
  client_platform: '客户端平台',
  device_id: '设备指纹 ID',
  from_browser: '原浏览器',
  to_browser: '变更后浏览器',
  from_ua: '原客户端 UA',
  to_ua: '新客户端 UA',
  request_path: '触发接口路径',
  provider: '社交渠道',
  mode: '两步验证模式',
  method: '验证方式',
  target_user: '目标用户',
  target_user_id: '目标用户 ID',
  target_username: '目标用户名',
  target_email: '目标邮箱',
  target_phone: '目标手机号',
  email: '邮箱',
  phone: '手机号',
  reason: '原因',
  expires_at: '过期时间',
  ip: 'IP 地址',
  location: '归属地',
  count: '数量',
  fields: '变更字段',
  changed_fields: '变更字段',
  passkey_name: '通行密钥名称',
  credential_id: '凭证 ID',
  relay_id: '跨端会话 ID',
  user_code: '设备确认码',
  delegation_id: '委托记录 ID',
  agent_name: 'Agent 名称',
  action: '子操作',
  filename: '文件名',
  file_size: '文件大小',
  db_type: 'IP 库类型',
  type: 'IP 库类型',
  setting_key: '配置项',
  updated_keys: '更新配置项',
  role: '角色',
  status: '状态',
  host: '服务器地址',
  port: '端口',
  to: '收件人',
  success: '是否成功',
  code_id: '重置码 ID',
  created_by: '操作管理员',
  error: '错误信息',
};

const COPYABLE_FIELDS = new Set([
  'client_id',
  'redirect_uri',
  'session_id',
  'device_id',
  'from_ua',
  'to_ua',
  'target_user_id',
  'credential_id',
  'relay_id',
  'delegation_id',
  'code_id',
]);

const MONO_FIELDS = new Set([
  'client_id',
  'redirect_uri',
  'scope',
  'scopes',
  'session_id',
  'device_id',
  'from_ua',
  'to_ua',
  'request_path',
  'target_user_id',
  'credential_id',
  'relay_id',
  'user_code',
  'delegation_id',
  'ip',
  'code_id',
]);

function safeParseMetadata(metadataStr?: string): Record<string, unknown> | null {
  if (!metadataStr || metadataStr === '{}') return null;
  try {
    const parsed: unknown = JSON.parse(metadataStr);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 动态生成中文审计动作标签（如将 social_login 细化为「通过 GitHub 登录」）。
 */
export function formatAuditActionLabel(action: string, metadataStr?: string): string {
  const baseLabel = AUDIT_ACTION_LABELS[action] || action;
  const meta = safeParseMetadata(metadataStr);
  if (!meta) return baseLabel;

  if (typeof meta.provider === 'string' && meta.provider) {
    const providerName = formatProviderName(meta.provider);
    if (action === 'social_login') return `通过 ${providerName} 登录`;
    if (action === 'social_link') return `绑定 ${providerName}`;
    if (action === 'social_unlink') return `解绑 ${providerName}`;
  }
  if (action === 'update_2fa_mode' && typeof meta.mode === 'string' && meta.mode) {
    return `两步验证：${TWO_FACTOR_MODE_LABELS[meta.mode] || meta.mode}`;
  }
  return baseLabel;
}

export interface AuditMetadataEntry {
  key: string;
  label: string;
  value: string;
  copyable?: boolean;
  mono?: boolean;
  badge?: 'default' | 'success' | 'warning' | 'primary';
}

/**
 * 将审计日志 metadata JSON 转换为结构化中文展示项。
 */
export function formatAuditMetadataEntries(metadataStr?: string): AuditMetadataEntry[] {
  const meta = safeParseMetadata(metadataStr);
  if (!meta) return [];

  const entries: AuditMetadataEntry[] = [];
  const hasDbType = meta.db_type !== undefined && meta.db_type !== null && meta.db_type !== '';
  for (const [key, raw] of Object.entries(meta)) {
    if (raw === undefined || raw === null || raw === '') continue;
    // 同时存在 db_type 与旧键 type 时去重
    if (key === 'type' && hasDbType) continue;

    const label = METADATA_FIELD_LABELS[key] || key;
    let value = '';
    let badge: AuditMetadataEntry['badge'];

    if (key === 'silent' && typeof raw === 'boolean') {
      value = raw ? '静默无感授权' : '用户手动确认';
      badge = raw ? 'default' : 'primary';
    } else if (key === 'pkce' && typeof raw === 'boolean') {
      value = raw ? '已启用' : '未启用';
      badge = raw ? 'success' : 'default';
    } else if ((key === 'from_browser' || key === 'to_browser') && typeof raw === 'string') {
      value = BROWSER_FAMILY_LABELS[raw] || raw;
      badge = raw === 'Other' ? 'warning' : 'default';
    } else if (key === 'provider' && typeof raw === 'string') {
      value = formatProviderName(raw);
    } else if (key === 'mode' && typeof raw === 'string') {
      value = TWO_FACTOR_MODE_LABELS[raw] || raw;
    } else if (typeof raw === 'boolean') {
      value = raw ? '是' : '否';
    } else if (Array.isArray(raw)) {
      value = raw
        .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
        .join(', ');
    } else if (typeof raw === 'object') {
      value = JSON.stringify(raw);
    } else {
      value = String(raw);
    }

    entries.push({
      key,
      label,
      value,
      copyable: COPYABLE_FIELDS.has(key),
      mono: MONO_FIELDS.has(key),
      badge,
    });
  }

  return entries;
}

/**
 * 统一审计动作语义徽章映射（供个人日志页与全部管理后台页共享）。
 */
export const AUDIT_ACTION_BADGES: Record<string, AuditBadgeVariant> = {
  login: 'success',
  login_code: 'success',
  login_passkey: 'success',
  login_2fa: 'success',
  login_2fa_passkey: 'success',
  social_login: 'success',
  app_login: 'success',
  miniapp_login: 'success',
  relay_login: 'success',
  register: 'success',
  miniapp_auto_register: 'success',
  recover_account: 'success',
  bind_email: 'success',
  bind_phone: 'success',
  bind_phone_miniapp: 'success',
  bind_passkey: 'success',
  enable_2fa: 'success',
  social_link: 'success',
  social_bind_exist: 'success',
  social_bind_new: 'success',
  social_bind_passkey: 'success',
  user_enable: 'success',
  app_create: 'success',
  app_authorize: 'primary',
  miniapp_authorize: 'primary',
  device_flow_approve: 'success',
  device_flow_token: 'primary',
  agent_delegation_request: 'primary',
  agent_delegation_approve: 'success',
  agent_delegation_consume: 'primary',
  relay_login_approve: 'success',
  dynamic_client_register: 'primary',
  security_verify_passkey: 'primary',
  update_2fa_mode: 'warning',
  update_password: 'warning',
  update_profile: 'default',
  upload_avatar: 'default',
  logout: 'default',
  revoke_other_sessions: 'warning',
  revoke_app_sessions: 'warning',
  session_auto_revoke: 'warning',
  session_browser_changed: 'warning',
  unbind_email: 'warning',
  unbind_phone: 'warning',
  unbind_totp: 'warning',
  unbind_passkey: 'warning',
  disable_2fa: 'warning',
  social_unlink: 'warning',
  app_unauthorize: 'warning',
  app_update: 'default',
  update_system_settings: 'warning',
  update_social_config: 'default',
  update_app_miniapp_credentials: 'default',
  upload_ip2region_db: 'default',
  admin_test_sms: 'default',
  admin_test_smtp: 'default',
  admin_reset_2fa: 'warning',
  admin_unbind_totp: 'warning',
  admin_unbind_social: 'warning',
  admin_unbind_email: 'warning',
  admin_unbind_phone: 'warning',
  admin_unbind_passkey: 'warning',
  admin_revoke_session: 'warning',
  admin_revoke_app_sessions: 'warning',
  admin_generate_password_reset_code: 'warning',
  reset_password_by_admin_code: 'warning',
  ai_assistant_chat: 'default',
  ai_assistant_disable_user: 'error',
  ai_assistant_enable_user: 'success',
  ai_assistant_revoke_sessions: 'warning',
  login_failed: 'error',
  login_2fa_failed: 'error',
  cancel_account: 'error',
  user_disable: 'error',
  app_delete: 'error',
  admin_delete_user: 'error',
  device_flow_deny: 'error',
  agent_delegation_deny: 'error',
  relay_login_deny: 'error',
};

export function getAuditActionBadge(action: string): AuditBadgeVariant {
  return AUDIT_ACTION_BADGES[action] || 'default';
}

/**
 * 统一中文审计日志详情描述（消除 5 个页面各自维护且口径漂移的重复副本）。
 */
export function getAuditActionDescription(
  action: string,
  metadataStr?: string,
  ip?: string,
  location?: string,
): string {
  const meta = safeParseMetadata(metadataStr) || {};
  const str = (k: string) => (typeof meta[k] === 'string' ? (meta[k] as string) : '');
  const appName = str('app_name') || str('client_id') || '应用';
  const provider = str('provider') ? formatProviderName(str('provider')) : '第三方';
  const locSuffix = location && location !== '未知' ? `（${location}）` : ip ? `（${ip}）` : '';

  switch (action) {
    case 'login':
      return `使用账号密码登录${locSuffix}`;
    case 'login_code':
      return `使用验证码登录${locSuffix}`;
    case 'login_failed':
      return `尝试登录失败${locSuffix}`;
    case 'login_2fa':
      return `通过两步验证登录${locSuffix}`;
    case 'login_2fa_failed':
      return `两步验证失败${locSuffix}`;
    case 'login_passkey':
      return `使用通行密钥免密登录${locSuffix}`;
    case 'login_2fa_passkey':
      return `使用通行密钥完成两步验证${locSuffix}`;
    case 'social_login':
      return `通过 ${provider} 账号登录${locSuffix}`;
    case 'relay_login':
      return `通过跨端链接授权登录${locSuffix}`;
    case 'relay_login_approve':
      return `批准了跨端链接登录请求`;
    case 'relay_login_deny':
      return `拒绝了跨端链接登录请求`;
    case 'logout':
      return `已安全退出登录`;
    case 'register':
      return `完成账号注册${locSuffix}`;
    case 'miniapp_auto_register':
      return `通过小程序无感注册账号`;
    case 'miniapp_login':
      return `通过微信小程序登录`;
    case 'miniapp_authorize':
      return `授权微信小程序「${appName}」`;
    case 'app_login':
      return `登录独立应用「${appName}」`;
    case 'app_authorize':
      return meta.silent ? `静默授权应用「${appName}」` : `确认授权应用「${appName}」`;
    case 'app_unauthorize':
      return `撤销了应用「${appName}」的授权`;
    case 'bind_email':
      return `绑定了邮箱 ${str('email')}`;
    case 'unbind_email':
      return `解绑了电子邮箱`;
    case 'bind_phone':
    case 'bind_phone_miniapp':
      return `绑定了手机号 ${str('phone')}`;
    case 'unbind_phone':
      return `解绑了手机号码`;
    case 'bind_passkey':
      return `添加了通行密钥 ${str('passkey_name')}`.trim();
    case 'unbind_passkey':
      return `移除了通行密钥 ${str('passkey_name')}`.trim();
    case 'social_link':
      return `绑定了 ${provider} 账号`;
    case 'social_unlink':
      return `解绑了 ${provider} 账号`;
    case 'social_bind_exist':
      return `将 ${provider} 关联至已有账号`;
    case 'social_bind_new':
      return `通过 ${provider} 创建并关联新账号`;
    case 'social_bind_passkey':
      return `使用通行密钥确认绑定 ${provider}`;
    case 'enable_2fa':
      return `开启了两步验证`;
    case 'disable_2fa':
      return `关闭了两步验证`;
    case 'unbind_totp':
      return `解绑了身份验证器应用`;
    case 'update_2fa_mode':
      return `将两步验证模式调整为「${TWO_FACTOR_MODE_LABELS[str('mode')] || str('mode')}」`;
    case 'update_password':
      return `修改了登录密码`;
    case 'update_profile':
      return `更新了个人资料`;
    case 'upload_avatar':
      return `更换了账号头像`;
    case 'cancel_account':
      return `提交了注销账号申请`;
    case 'recover_account':
      return `取消注销并恢复了账号`;
    case 'revoke_other_sessions':
      return `下线了其他活跃设备`;
    case 'revoke_app_sessions':
      return `下线了应用「${appName}」的全部设备`;
    case 'session_auto_revoke':
      return `因超过会话上限，自动清理了较早会话`;
    case 'session_browser_changed':
      return `检测到会话浏览器变更为 ${str('to_browser') || '其他浏览器'}`;
    case 'device_flow_approve':
      return `批准了设备登录授权（${appName}）`;
    case 'device_flow_deny':
      return `拒绝了设备登录授权（${appName}）`;
    case 'device_flow_token':
      return `向设备发放了授权令牌（${appName}）`;
    case 'agent_delegation_request':
      return `Agent「${appName}」发起了委托请求`;
    case 'agent_delegation_approve':
      return `批准了 Agent 委托授权`;
    case 'agent_delegation_deny':
      return `拒绝了 Agent 委托授权`;
    case 'agent_delegation_consume':
      return `Agent 领取了委托授权令牌`;
    case 'dynamic_client_register':
      return `动态注册了客户端「${appName}」`;
    case 'app_create':
      return `创建了应用「${appName}」`;
    case 'app_update':
      return `更新了应用「${appName}」配置`;
    case 'app_delete':
      return `删除了应用「${appName}」`;
    case 'update_app_miniapp_credentials':
      return `更新了应用「${appName}」的小程序凭据`;
    case 'user_enable':
      return `启用了用户 ${str('target_username') || str('target_user_id')}`.trim();
    case 'user_disable':
      return `禁用了用户 ${str('target_username') || str('target_user_id')}`.trim();
    case 'admin_delete_user':
      return `永久删除了用户 ${str('target_username') || str('target_user_id')}`.trim();
    case 'admin_unbind_totp':
      return `管理员解绑了用户验证器`;
    case 'admin_reset_2fa':
      return `管理员重置了用户两步验证`;
    case 'admin_unbind_email':
      return `管理员解绑了用户邮箱`;
    case 'admin_unbind_phone':
      return `管理员解绑了用户手机`;
    case 'admin_unbind_social':
      return `管理员解绑了用户 ${provider} 账号`;
    case 'admin_unbind_passkey':
      return `管理员解绑了用户通行密钥`;
    case 'admin_revoke_session':
      return `管理员强退了用户会话`;
    case 'admin_revoke_app_sessions':
      return `管理员强退了用户在「${appName}」的独立会话`;
    case 'admin_generate_password_reset_code':
      return `管理员生成了密码重置码`;
    case 'reset_password_by_admin_code':
      return `使用管理员重置码重设了密码`;
    case 'update_system_settings':
      return `更新了系统设置`;
    case 'update_social_config':
      return `更新了 ${provider} 登录通道配置`;
    case 'upload_ip2region_db':
      return `上传了 IP 归属地库（${str('db_type') || str('type') || 'xdb'}）`;
    case 'admin_test_sms':
      return `发送了测试短信`;
    case 'admin_test_smtp':
      return `发送了测试邮件`;
    case 'ai_assistant_chat':
      return `使用了 AI 运维助手对话`;
    case 'ai_assistant_disable_user':
      return `通过 AI 助手禁用了用户 ${str('target_username') || ''}`.trim();
    case 'ai_assistant_enable_user':
      return `通过 AI 助手启用了用户 ${str('target_username') || ''}`.trim();
    case 'ai_assistant_revoke_sessions':
      return `通过 AI 助手强退了用户会话`;
    default:
      return `执行了「${AUDIT_ACTION_LABELS[action] || action}」操作`;
  }
}
