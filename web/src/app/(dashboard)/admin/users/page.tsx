'use client';

import { useState, useEffect, useCallback, Fragment, useRef } from 'react';
import Toast from '@/components/ui/Toast';
import { useRouter } from 'next/navigation';
import { formatUA, formatProviderName } from '@/lib/utils';
import Avatar from '@/components/ui/Avatar';
import Badge from '@/components/ui/Badge';
import Card from '@/components/ui/Card';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Pagination from '@/components/ui/Pagination';
import EmptyState from '@/components/ui/EmptyState';
import AppLogo from '@/components/ui/AppLogo';
import Switch from '@/components/ui/Switch';
import TableSkeleton from '@/components/skeleton/TableSkeleton';
import { CompactTableSkeleton } from '@/components/skeleton/CardListSkeleton';
import Skeleton from '@/components/ui/Skeleton';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Modal from '@/components/ui/Modal';
import Collapsible from '@/components/ui/Collapsible';
import Select from '@/components/ui/Select';
import { Icon } from '@iconify/react';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { InfoModule, AdminActivityModule } from '@/components/layout/modules';
import SegmentedControl from '@/components/ui/SegmentedControl';
import { peekPrefetched } from '@/lib/prefetch-pool';

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  email: string;
  phone: string;
  role: 'user' | 'admin';
  is_active: boolean;
  two_factor_enabled?: boolean;
  two_factor_mode?: 'loose' | 'smart' | 'strict';
  email_verified?: boolean;
  phone_verified?: boolean;
  has_totp_secret?: boolean;
  avatar_url: string | null;
  created_at: string;
  last_active_at?: string;
}

interface LogEntry {
  id: string;
  user_id: string;
  user?: {
    username: string;
    display_name: string;
    avatar_url: string | null;
  };
  action: string;
  ip_address: string;
  location?: string;
  user_agent: string;
  metadata: string;
  created_at: string;
}

interface IPHistory {
  ip_address: string;
  location: string;
  created_at: string;
}

interface UserSession {
  id: string;
  user_id: string;
  session_type?: 'portal' | 'app' | string;
  client_id?: string;
  client_name?: string;
  client_logo_url?: string;
  client_platform?: string;
  app_max_sessions?: number;
  portal_limit?: number;
  ip_address: string;
  last_active_ip?: string;
  location?: string;
  last_active_location?: string;
  user_agent: string;
  device_id?: string;
  expires_at: string;
  last_active_at: string;
  created_at: string;
  ip_history?: IPHistory[];
}


const actionTypeLabels: Record<string, string> = {
  login: '用户登录',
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
  upload_ip2region_db: '上传IP数据库',
  update_social_config: '更新三方配置',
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
  admin_reset_2fa: '管理员重置2FA',
  admin_unbind_totp: '管理员解绑验证器',
  admin_revoke_session: '管理员强退会话',
  admin_revoke_app_sessions: '管理员强退应用会话',
  admin_generate_password_reset_code: '生成密码重置码',
  reset_password_by_admin_code: '重置码重设密码',
  relay_login: '跨端链接登录',
  relay_login_approve: '确认跨端登录',
  relay_login_deny: '拒绝跨端登录',
  login_2fa: '两步验证登录',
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
  login_2fa_passkey: '通行密钥两步验证登录',
  social_bind_passkey: '通行密钥绑定三方',
  social_bind_exist: '关联绑定已有账号',
  social_bind_new: '创建并关联新账号',
  app_authorize: '授权应用',
  app_login: '应用登录',
  miniapp_login: '小程序登录',
  miniapp_auto_register: '小程序自动建号',
  bind_phone_miniapp: '小程序绑定手机',
  update_app_miniapp_credentials: '更新小程序凭据',
  app_unauthorize: '撤销应用授权',
  admin_unbind_passkey: '解绑用户通行密钥',
  session_auto_revoke: '自动清理超限会话',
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
};

const actionTypeBadge: Record<string, 'default' | 'success' | 'warning' | 'error' | 'primary'> = {
  login: 'success',
  login_code: 'success',
  logout: 'default',
  register: 'primary',
  social_login: 'success',
  social_link: 'primary',
  social_unlink: 'warning',
  app_create: 'primary',
  app_update: 'default',
  app_delete: 'error',
  user_enable: 'success',
  user_disable: 'error',
  upload_ip2region_db: 'warning',
  update_social_config: 'warning',
  bind_email: 'primary',
  unbind_email: 'error',
  bind_phone: 'primary',
  unbind_phone: 'error',
  update_password: 'warning',
  cancel_account: 'error',
  recover_account: 'success',
  update_system_settings: 'warning',
  admin_unbind_social: 'error',
  admin_unbind_email: 'error',
  admin_unbind_phone: 'error',
  admin_delete_user: 'error',
  admin_reset_2fa: 'error',
  admin_unbind_totp: 'error',
  admin_revoke_session: 'error',
  admin_revoke_app_sessions: 'error',
  admin_generate_password_reset_code: 'warning',
  reset_password_by_admin_code: 'warning',
  relay_login: 'success',
  relay_login_approve: 'warning',
  relay_login_deny: 'warning',
  login_2fa: 'success',
  enable_2fa: 'success',
  disable_2fa: 'error',
  update_2fa_mode: 'warning',
  revoke_other_sessions: 'warning',
  revoke_app_sessions: 'warning',
  unbind_totp: 'error',
  bind_passkey: 'primary',
  login_passkey: 'success',
  unbind_passkey: 'error',
  security_verify_passkey: 'success',
  login_2fa_passkey: 'success',
  social_bind_passkey: 'success',
  social_bind_exist: 'success',
  social_bind_new: 'success',
  app_authorize: 'primary',
  app_login: 'success',
  miniapp_login: 'success',
  miniapp_auto_register: 'primary',
  bind_phone_miniapp: 'primary',
  update_app_miniapp_credentials: 'warning',
  app_unauthorize: 'warning',
  admin_unbind_passkey: 'error',
  session_auto_revoke: 'warning',
  device_flow_approve: 'success',
  device_flow_deny: 'warning',
  device_flow_token: 'success',
  agent_delegation_request: 'primary',
  agent_delegation_approve: 'success',
  agent_delegation_deny: 'warning',
  agent_delegation_consume: 'success',
  ai_assistant_chat: 'default',
  ai_assistant_disable_user: 'error',
  ai_assistant_enable_user: 'success',
  ai_assistant_revoke_sessions: 'warning',
  dynamic_client_register: 'primary',
};

function getActionDescription(log: LogEntry) {
  const name = log.user?.display_name || log.user?.username || `用户 (${log.user_id.slice(0, 8)})`;
  
  let provider = '';
  let email = '';
  let phone = '';
  let type = '';
  let targetUsername = '';
  let sessionExpiry = '';
  let deletedUsername = '';
  let requires2fa = false;
  let displayName = '';
  let appName = '';
  let clientName = '';
  let mode = '';
  let clientId = '';
  let delegatedAction = '';
  let expiresInMinutes = 0;
  let requesterIP = '';
  let authProvider = '';
  if (log.metadata) {
    try {
      const meta = JSON.parse(log.metadata);
      if (meta) {
        if (meta.provider) provider = meta.provider;
        if (meta.email) email = meta.email;
        if (meta.phone) phone = meta.phone;
        if (meta.type) type = meta.type;
        if (meta.target_username) targetUsername = meta.target_username;
        if (meta.session_expiry) sessionExpiry = meta.session_expiry;
        if (meta.deleted_username) deletedUsername = meta.deleted_username;
        if (meta.requires_2fa) requires2fa = true;
        if (meta.display_name) displayName = meta.display_name;
        if (meta.app_name) appName = meta.app_name;
        if (meta.client_name) clientName = meta.client_name;
        if (meta.mode) mode = meta.mode;
        if (meta.client_id) clientId = meta.client_id;
        if (meta.action) delegatedAction = meta.action;
        if (meta.expires_in_minutes) expiresInMinutes = Number(meta.expires_in_minutes) || 0;
        if (meta.requester_ip) requesterIP = meta.requester_ip;
        if (meta.auth_provider) authProvider = meta.auth_provider;
      }
    } catch {
      // ignore
    }
  }

  switch (log.action) {
    case 'login':
      if (requires2fa) return `${name} 验证密码成功（需进行两步验证）`;
      return `${name} 登录了系统`;
    case 'login_code':
      if (requires2fa) return `${name} 校验验证码成功（需进行两步验证）`;
      return `${name} 通过验证码登录了系统`;
    case 'logout':
      if (clientName) return `${name} 登出了系统（渠道：${clientName}）`;
      return `${name} 登出了系统`;
    case 'app_authorize':
      return `${name} 授权了应用 [${appName || '未知应用'}]`;
    case 'app_login':
      return `${name} 登录了应用 [${appName || '未知应用'}]`;
    case 'app_unauthorize':
      return `${name} 撤销了对应用 [${appName || '未知应用'}] 的访问授权`;
    case 'register':
      return `${name} 注册了新账号`;
    case 'social_login':
      if (requires2fa) return `${name} 通过 ${provider || '第三方'} 登录校验成功（需进行两步验证）`;
      return `${name} 通过 ${provider || '第三方'} 登录了系统`;
    case 'social_link':
      return `${name} 绑定了 ${provider || '第三方'} 账号`;
    case 'social_unlink':
      return `${name} 解绑了 ${provider || '第三方'} 账号`;
    case 'app_create':
      return `${name} 注册了新客户端应用`;
    case 'app_delete':
      return `${name} 删除了客户端应用`;
    case 'update_social_config':
      return `${name} 更新了 ${provider || '三方'} 登录配置`;
    case 'upload_ip2region_db':
      return `${name} 上传了 IPv${type === 'v6' ? '6' : '4'} 定位数据库`;
    case 'bind_email':
      return `${name} 绑定了电子邮箱 ${email || ''}`;
    case 'unbind_email':
      return `${name} 解绑了电子邮箱`;
    case 'bind_phone':
      return `${name} 绑定了手机号码 ${phone || ''}`;
    case 'miniapp_auto_register':
      return `${name} 通过微信小程序免绑建号并登录`;
    case 'bind_phone_miniapp':
      return `${name} 使用微信手机号快捷验证绑定了手机号 ${phone || ''}`;
    case 'update_app_miniapp_credentials':
      return `${name} 更新了应用 [${appName || '未知应用'}] 的微信小程序凭据`;
    case 'unbind_phone':
      return `${name} 解绑了手机号码`;
    case 'update_password':
      return `${name} 修改了账号密码`;
    case 'cancel_account':
      return `${name} 提交了账号注销申请`;
    case 'recover_account':
      return `${name} 恢复了处于注销冷静期内的账号`;
    case 'update_system_settings':
      return `${name} 更新了全局系统设置，将会话过期时间设置为 ${sessionExpiry}`;
    case 'admin_unbind_social':
      return `${name} 解绑了用户 @${targetUsername} 的 ${provider ? provider.toUpperCase() : '第三方'} 社交账号`;
    case 'admin_unbind_email':
      return `${name} 解绑了用户 @${targetUsername} 的电子邮箱 ${email || ''}`;
    case 'admin_unbind_phone':
      return `${name} 解绑了用户 @${targetUsername} 的手机号码 ${phone || ''}`;
    case 'admin_delete_user':
      return `${name} 彻底删除了用户账号 @${deletedUsername || ''}`;
    case 'admin_reset_2fa':
      return `${name} 重置了用户 @${targetUsername} 的两步验证 (2FA)`;
    case 'admin_generate_password_reset_code':
      return `${name} 为用户 @${targetUsername || '未知用户'} 生成了找回密码重置码${expiresInMinutes ? `（有效期 ${expiresInMinutes} 分钟）` : ''}`;
    case 'reset_password_by_admin_code':
      return `${name} 使用管理员重置码完成了密码重设`;
    case 'relay_login':
      return `${name} 通过跨端链接授权登录了系统${authProvider ? `（渠道：${authProvider === 'session' ? '已登录会话' : formatProviderName(authProvider)}）` : ''}`;
    case 'relay_login_approve':
      return `${name} 经二次确认后放行了跨端登录请求${requesterIP ? `（来源 IP：${requesterIP}）` : ''}`;
    case 'relay_login_deny':
      return `${name} 拒绝了一次跨端登录请求${requesterIP ? `（来源 IP：${requesterIP}）` : ''}`;
    case 'login_2fa':
      return `${name} 完成了两步验证登录`;
    case 'enable_2fa':
      return `${name} 开启了两步验证 (2FA)`;
    case 'disable_2fa':
      return `${name} 关闭了两步验证 (2FA)`;
    case 'update_2fa_mode':
      const modeText = mode === 'strict' ? '严格模式' : (mode === 'smart' ? '智能模式' : mode);
      return `${name} 将两步验证模式更新为 [${modeText || '未知模式'}]`;
    case 'session_auto_revoke':
      return `${name} 的部分早期活动会话因超出会话限制被系统自动清理`;
    case 'device_flow_approve':
      return `${name} 批准了设备 [${clientId || '未知设备'}] 的登录授权`;
    case 'device_flow_deny':
      return `${name} 拒绝了一次设备登录授权请求`;
    case 'device_flow_token':
      return `设备 [${clientId || '未知'}] 通过 ${name} 的授权换取了访问令牌`;
    case 'agent_delegation_request':
      return `Agent [${clientId || '未知'}] 请求代表 ${name} 执行「${delegatedAction || '未知操作'}」`;
    case 'agent_delegation_approve':
      return `${name} 批准了 Agent 的委托请求「${delegatedAction || ''}」`;
    case 'agent_delegation_deny':
      return `${name} 拒绝了一次 Agent 委托请求`;
    case 'agent_delegation_consume':
      return `Agent [${clientId || '未知'}] 领取了 ${name} 签发的委托令牌（${delegatedAction || ''}）`;
    case 'ai_assistant_chat':
      return `${name} 与 AI 运维助手进行了对话`;
    case 'ai_assistant_disable_user':
      return `${name} 通过 AI 助手禁用了用户 @${targetUsername}`;
    case 'ai_assistant_enable_user':
      return `${name} 通过 AI 助手启用了用户 @${targetUsername}`;
    case 'ai_assistant_revoke_sessions':
      return `${name} 通过 AI 助手强退了目标用户的全部会话`;
    case 'dynamic_client_register':
      return `客户端 [${clientId || '未知'}] 通过动态注册端点 (RFC 7591) 自助注册`;
    case 'revoke_other_sessions':
      return `${name} 强制下线了该账号的其他所有活动会话`;
    case 'revoke_app_sessions':
      return `${name} 下线了应用 [${clientName || clientId || '未知应用'}] 的全部独立会话`;
    case 'unbind_totp':
      return `${name} 解绑了身份验证器 App (TOTP)`;
    case 'bind_passkey':
      return `${name} 绑定了通行密钥`;
    case 'login_passkey':
      return `${name} 使用通行密钥登录了系统`;
    case 'unbind_passkey':
      return `${name} 解绑了通行密钥`;
    case 'security_verify_passkey':
      return `${name} 完成了通行密钥安全核验`;
    case 'login_2fa_passkey':
      return `${name} 使用通行密钥完成了两步验证登录`;
    case 'social_bind_passkey':
      return `${name} 使用通行密钥绑定了 ${formatProviderName(provider)} 账号`;
    case 'social_bind_exist':
      return `${name} 关联绑定了已有的 ${formatProviderName(provider)} 账号`;
    case 'social_bind_new':
      return `${name} 创建并关联了新的 ${formatProviderName(provider)} 账号`;
    case 'admin_unbind_passkey':
      return `${name} 解绑了用户 @${targetUsername} 的通行密钥 ${displayName ? `[${displayName}]` : ''}`;
    case 'admin_unbind_totp':
      return `${name} 解绑了用户 @${targetUsername} 的身份验证器 App (TOTP)`;
    case 'admin_revoke_session':
      return `${name} 强制下线了用户 @${targetUsername} 的活动会话`;
    case 'admin_revoke_app_sessions':
      return `${name} 强退了用户 @${targetUsername} 在应用 [${clientName || clientId || '未知应用'}] 的全部独立会话`;
    default:
      return `${name} 进行了 [${actionTypeLabels[log.action] || log.action}] 操作`;
  }
}



function formatDateTime(iso: string | undefined) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatFullDateTime(iso: string | undefined) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (isNaN(date.getTime())) return '—';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

const providerLabels: Record<string, string> = {
  github: 'GitHub',
  wechat: '微信',
  wechat_mp: '微信',
  feishu: '飞书',
  dingtalk: '钉钉',
  alipay: '支付宝',
  qq: 'QQ',
};

function getActionLabel(action: string, metadataStr: string) {
  const label = actionTypeLabels[action] || action;
  if (metadataStr) {
    try {
      const meta = JSON.parse(metadataStr);
      if (meta && meta.provider) {
        const getProviderName = (p: string) => providerLabels[p] || (p ? p.toUpperCase() : '未知渠道');
        if (action === 'social_login') {
          return `通过 ${getProviderName(meta.provider)} 登录`;
        } else if (action === 'social_link') {
          return `绑定 ${getProviderName(meta.provider)}`;
        } else if (action === 'social_unlink') {
          return `解绑 ${getProviderName(meta.provider)}`;
        }
      }
    } catch {}
  }
  return label;
}

const isSuperAdminAccount = (u?: { username?: string; email?: string } | null) =>
  Boolean(u && (u.username === 'admin' || u.email === 'admin@sso.local'));

export default function AdminUsersPage() {
  const router = useRouter();
  const [initialUsersResp] = useState<{ users?: UserRow[]; total?: number } | null>(() =>
    peekPrefetched<{ users?: UserRow[]; total?: number }>('/api/admin/users?page=1&page_size=10'),
  );
  const [search, setSearch] = useState('');
  const [users, setUsers] = useState<UserRow[]>(() => initialUsersResp?.users || []);
  const [loading, setLoading] = useState(() => !initialUsersResp);
  const prevSearchRef = useRef(search);
  const [total, setTotal] = useState(() => initialUsersResp?.total || 0);

  // Current logged in user info (to check superadmin privilege)
  const [currentUser, setCurrentUser] = useState<{ id: string; username: string; email: string } | null>(null);

  // Toast notifications state
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  
  // Custom Confirm Modal state
  const [confirmModal, setConfirmModal] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({
    open: false,
    title: '',
    message: '',
    onConfirm: () => {},
  });

  // Edit Modal state
  const [editModal, setEditModal] = useState<{
    open: boolean;
    user: UserRow | null;
  }>({ open: false, user: null });
  const [editForm, setEditForm] = useState({
    display_name: '',
    username: '',
    email: '',
    phone: '',
    role: 'user' as 'user' | 'admin',
  });
  const [editSaving, setEditSaving] = useState(false);

  // Modal Tab state
  const [modalTab, setModalTab] = useState<'info' | 'bindings' | 'loginLogs' | 'operationLogs' | 'sessions'>('info');
  // 管理员生成密码重置码状态
  const [resetCodeTTL, setResetCodeTTL] = useState('30');
  const [generatingResetCode, setGeneratingResetCode] = useState(false);
  const [generatedResetCode, setGeneratedResetCode] = useState<{
    userId: string;
    code: string;
    expiresAt: string;
    resetPath: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<'code' | 'link' | null>(null);
  // User identities (social bindings) state
  const [identities, setIdentities] = useState<{ id: string; provider: string; provider_name: string; created_at: string }[]>([]);
  const [loadingIdentities, setLoadingIdentities] = useState(false);
  const [passkeys, setPasskeys] = useState<{ id: string; display_name: string; created_at: string }[]>([]);
  const [loadingPasskeys, setLoadingPasskeys] = useState(false);

  // User audit logs and active sessions states
  const [userLogs, setUserLogs] = useState<LogEntry[]>([]);
  const [loadingUserLogs, setLoadingUserLogs] = useState(false);
  const [userSessions, setUserSessions] = useState<UserSession[]>([]);
  const [loadingUserSessions, setLoadingUserSessions] = useState(false);
  const [expandedSessions, setExpandedSessions] = useState<Record<string, boolean>>({});
  const toggleSessionExpand = (id: string) => {
    setExpandedSessions(prev => ({ ...prev, [id]: !prev[id] }));
  };
  const [selectedSubLog, setSelectedSubLog] = useState<LogEntry | null>(null);
  const [selectedSession, setSelectedSession] = useState<UserSession | null>(null);

  // Pagination states
  const [usersPage, setUsersPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [loginLogsPage, setLoginLogsPage] = useState(1);
  const [operationLogsPage, setOperationLogsPage] = useState(1);
  const [sessionsPage, setSessionsPage] = useState(1);
  const [identitiesPage, setIdentitiesPage] = useState(1);
  const [passkeysPage, setPasskeysPage] = useState(1);

  const fetchUserIdentities = async (userId: string) => {
    try {
      setLoadingIdentities(true);
      const res = await fetch(`/api/admin/users/${userId}/identities`, { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setIdentities(data || []);
      }
    } catch {
      // error handled silently
    } finally {
      setLoadingIdentities(false);
    }
  };

  const fetchUserPasskeys = async (userId: string) => {
    try {
      setLoadingPasskeys(true);
      const res = await fetch(`/api/admin/users/${userId}/passkeys`, { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setPasskeys(data || []);
      }
    } catch {
      // error handled silently
    } finally {
      setLoadingPasskeys(false);
    }
  };

  const fetchUserLogs = async (userId: string) => {
    try {
      setLoadingUserLogs(true);
      const res = await fetch(`/api/admin/logs?user_id=${userId}&page_size=100`, { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setUserLogs(data.logs || []);
      }
    } catch {
      // error handled silently
    } finally {
      setLoadingUserLogs(false);
    }
  };

  const fetchUserSessions = async (userId: string) => {
    try {
      setLoadingUserSessions(true);
      const res = await fetch(`/api/admin/users/${userId}/sessions`, { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setUserSessions(data || []);
      }
    } catch {
      // error handled silently
    } finally {
      setLoadingUserSessions(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    if (!editModal.user) return;
    if (isSuperAdminAccount(editModal.user) && !isSuperAdmin) {
      showToast('无权操作超级管理员账号', 'error');
      return;
    }
    showConfirm(
      '强退会话',
      '确定要强制下线/强退该活动会话吗？该设备上的用户将被要求重新登录。',
      async () => {
        try {
          const res = await fetch(`/api/admin/users/${editModal.user!.id}/sessions/${sessionId}`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (res.ok) {
            showToast('会话已成功强退', 'success');
            fetchUserSessions(editModal.user!.id);
          } else {
            const data = await res.json();
            showToast(data.error || '强退失败', 'error');
          }
        } catch {
          showToast('强退请求失败', 'error');
        }
      }
    );
  };

  const handleRevokeAppSessions = async (clientId: string, appName: string) => {
    if (!editModal.user) return;
    if (isSuperAdminAccount(editModal.user) && !isSuperAdmin) {
      showToast('无权操作超级管理员账号', 'error');
      return;
    }
    showConfirm(
      `强退「${appName}」全部会话`,
      `确定要强制下线该用户在应用「${appName}」下的全部独立设备会话吗？不会影响网页门户或其他应用。`,
      async () => {
        try {
          const res = await fetch(
            `/api/admin/users/${editModal.user!.id}/sessions/apps/${encodeURIComponent(clientId)}`,
            {
              method: 'DELETE',
              credentials: 'include',
            },
          );
          if (res.ok) {
            showToast(`已强退「${appName}」的全部独立会话`, 'success');
            fetchUserSessions(editModal.user!.id);
          } else {
            const data = await res.json();
            showToast(data.error || '强退失败', 'error');
          }
        } catch {
          showToast('强退请求失败', 'error');
        }
      },
    );
  };

  const modalTabKey = editModal.open && editModal.user ? `${editModal.user.id}:${modalTab}` : '';
  const [prevModalTabKey, setPrevModalTabKey] = useState(modalTabKey);
  if (modalTabKey !== prevModalTabKey) {
    setPrevModalTabKey(modalTabKey);
    if (modalTabKey) {
      if (modalTab === 'bindings') {
        setIdentitiesPage(1);
        setPasskeysPage(1);
      } else if (modalTab === 'loginLogs' || modalTab === 'operationLogs') {
        setLoginLogsPage(1);
        setOperationLogsPage(1);
      } else if (modalTab === 'sessions') {
        setSessionsPage(1);
      }
    }
  }

  useEffect(() => {
    if (!editModal.user || !editModal.open) return;
    const targetUserId = editModal.user.id;
    const timer = setTimeout(() => {
      if (modalTab === 'bindings') {
        void fetchUserIdentities(targetUserId);
        void fetchUserPasskeys(targetUserId);
      } else if (modalTab === 'loginLogs' || modalTab === 'operationLogs') {
        void fetchUserLogs(targetUserId);
      } else if (modalTab === 'sessions') {
        void fetchUserSessions(targetUserId);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [modalTab, editModal.user, editModal.open]);

  const handleUnbindPasskey = async (passkeyId: string, displayName: string) => {
    if (!editModal.user) return;
    if (isSuperAdminAccount(editModal.user) && !isSuperAdmin) {
      showToast('无权操作超级管理员账号', 'error');
      return;
    }
    
    showConfirm(
      '解绑通行密钥',
      `确定要解绑该用户的通行密钥 [${displayName || '未命名'}] 吗？解绑后用户将无法使用此密钥进行登录或安全核验。`,
      async () => {
        try {
          const res = await fetch(`/api/admin/users/${editModal.user!.id}/passkeys/${passkeyId}`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (res.ok) {
            showToast('通行密钥解绑成功', 'success');
            fetchUserPasskeys(editModal.user!.id);
          } else {
            const data = await res.json();
            showToast(data.error || '解绑失败', 'error');
          }
        } catch {
          showToast('解绑请求失败', 'error');
        }
      }
    );
  };

  const handleUnbindSocial = async (identityId: string, provider: string) => {
    if (!editModal.user) return;
    if (isSuperAdminAccount(editModal.user) && !isSuperAdmin) {
      showToast('无权操作超级管理员账号', 'error');
      return;
    }
    
    showConfirm(
      '解绑社交账号',
      `确定要解绑该用户的 ${provider.toUpperCase()} 社交账号吗？解绑后用户将无法使用该社交账号登录。`,
      async () => {
        try {
          const res = await fetch(`/api/admin/users/${editModal.user!.id}/identities/${identityId}`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (res.ok) {
            showToast('已成功解绑社交账号', 'success');
            fetchUserIdentities(editModal.user!.id);
          } else {
            const data = await res.json();
            showToast(data.error || '解绑失败', 'error');
          }
        } catch {
          showToast('解绑请求失败', 'error');
        }
      }
    );
  };

  const handleUnbindEmail = async () => {
    if (!editModal.user) return;
    if (isSuperAdminAccount(editModal.user)) {
      showToast(isSuperAdmin ? '不能解绑超级管理员的邮箱' : '无权操作超级管理员账号', 'error');
      return;
    }
    if (!editForm.email) return;

    showConfirm(
      '解绑电子邮箱',
      `确定要解绑该用户的邮箱 ${editForm.email} 吗？`,
      async () => {
        try {
          const res = await fetch(`/api/admin/users/${editModal.user!.id}/email`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (res.ok) {
            showToast('电子邮箱已成功解绑', 'success');
            setEditForm((p) => ({ ...p, email: '' }));
            setUsers((prev) =>
              prev.map((u) => (u.id === editModal.user!.id ? { ...u, email: '' } : u))
            );
          } else {
            const data = await res.json();
            showToast(data.error || '解绑失败', 'error');
          }
        } catch {
          showToast('解绑请求失败', 'error');
        }
      }
    );
  };

  const handleUnbindPhone = async () => {
    if (!editModal.user) return;
    if (isSuperAdminAccount(editModal.user)) {
      showToast(isSuperAdmin ? '不能解绑超级管理员的手机号' : '无权操作超级管理员账号', 'error');
      return;
    }
    if (!editForm.phone) return;

    showConfirm(
      '解绑手机号码',
      `确定要解绑该用户的手机号码 ${editForm.phone} 吗？`,
      async () => {
        try {
          const res = await fetch(`/api/admin/users/${editModal.user!.id}/phone`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (res.ok) {
            showToast('手机号码已成功解绑', 'success');
            setEditForm((p) => ({ ...p, phone: '' }));
            setUsers((prev) =>
              prev.map((u) => (u.id === editModal.user!.id ? { ...u, phone: '' } : u))
            );
          } else {
            const data = await res.json();
            showToast(data.error || '解绑失败', 'error');
          }
        } catch {
          showToast('解绑请求失败', 'error');
        }
      }
    );
  };

  const handleResetUser2FA = async (userId: string) => {
    if (isSuperAdminAccount(editModal.user) && !isSuperAdmin) {
      showToast('无权操作超级管理员账号', 'error');
      return;
    }
    showConfirm(
      '重置两步验证 (2FA)',
      '确定要为该用户强行重置并关闭两步验证 (2FA) 吗？重置后，该用户登录将不再需要进行身份验证器校验。',
      async () => {
        try {
          const res = await fetch(`/api/admin/users/${userId}/2fa/disable`, {
            method: 'POST',
            credentials: 'include',
          });
          if (res.ok) {
            showToast('该用户两步验证已重置为禁用状态', 'success');
            setUsers((prev) =>
              prev.map((u) => (u.id === userId ? { ...u, two_factor_enabled: false } : u))
            );
            if (editModal.user && editModal.user.id === userId) {
              setEditModal((prev) => ({
                ...prev,
                user: prev.user ? { ...prev.user, two_factor_enabled: false } : null,
              }));
            }
          } else {
            const data = await res.json();
            showToast(data.error || '重置两步验证失败', 'error');
          }
        } catch {
          showToast('重置两步验证请求失败', 'error');
        }
      }
    );
  };

  const handleCopyResetValue = async (text: string, field: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      showToast(field === 'code' ? '已复制重置码' : '已复制重置链接', 'success');
      setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 2000);
    } catch {
      showToast('复制失败', 'error');
    }
  };

  const handleGeneratePasswordResetCode = (targetUser: UserRow) => {
    if (isSuperAdminAccount(targetUser) && !isSuperAdmin) {
      showToast('无权为超级管理员生成密码重置码', 'error');
      return;
    }
    const ttlMinutes = Number(resetCodeTTL) || 30;
    const ttlLabel =
      ttlMinutes === 15
        ? '15 分钟'
        : ttlMinutes === 30
          ? '30 分钟'
          : ttlMinutes === 60
            ? '1 小时'
            : '24 小时';

    showConfirm(
      '生成找回密码重置码',
      `确定要为用户 @${targetUser.username} 生成一次性找回密码重置码（有效期 ${ttlLabel}）吗？生成后将自动作废此前未使用的重置码，用户重设密码后所有活动会话将被强制下线。`,
      async () => {
        try {
          setGeneratingResetCode(true);
          const res = await fetch(`/api/admin/users/${targetUser.id}/password-reset-code`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ expires_in_minutes: ttlMinutes }),
          });
          const data = await res.json();
          if (res.ok && data.code) {
            setGeneratedResetCode({
              userId: targetUser.id,
              code: data.code,
              expiresAt: data.expires_at,
              resetPath: data.reset_path || `/reset-password?code=${data.code}`,
            });
            setCopiedField(null);
            showToast('已生成一次性密码重置码，请及时发送给用户', 'success');
          } else {
            showToast(data.error || '生成密码重置码失败', 'error');
          }
        } catch {
          showToast('生成密码重置码请求失败', 'error');
        } finally {
          setGeneratingResetCode(false);
        }
      }
    );
  };

  const handleUnbindTOTP = async (userId: string) => {
    if (isSuperAdminAccount(editModal.user) && !isSuperAdmin) {
      showToast('无权操作超级管理员账号', 'error');
      return;
    }
    showConfirm(
      '解绑身份验证器 App (TOTP)',
      '确定要解绑该用户的身份验证器吗？解绑后将清除该用户的身份验证器密钥。',
      async () => {
        try {
          const res = await fetch(`/api/admin/users/${userId}/totp`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (res.ok) {
            showToast('已成功解绑该用户的身份验证器', 'success');
            setUsers((prev) =>
              prev.map((u) => (u.id === userId ? { ...u, has_totp_secret: false } : u))
            );
            if (editModal.user && editModal.user.id === userId) {
              setEditModal((prev) => ({
                ...prev,
                user: prev.user ? { ...prev.user, has_totp_secret: false } : null,
              }));
            }
          } else {
            const data = await res.json();
            showToast(data.error || '解绑失败', 'error');
          }
        } catch {
          showToast('解绑请求失败', 'error');
        }
      }
    );
  };

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
  };

  
  useEffect(() => {
    fetch('/api/auth/me', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setCurrentUser(data);
      })
      .catch(() => {});
  }, []);

  const showConfirm = (title: string, message: string, onConfirm: () => void) => {
    setConfirmModal({
      open: true,
      title,
      message,
      onConfirm: () => {
        onConfirm();
        setConfirmModal((prev) => ({ ...prev, open: false }));
      },
    });
  };

  const fetchUsers = useCallback(async (query: string, page: number, size: number) => {
    try {
      setLoading(true);
      const params = new URLSearchParams();
      if (query.trim()) params.set('search', query.trim());
      params.set('page', String(page));
      params.set('page_size', String(size));
      const url = `/api/admin/users?${params.toString()}`;
      const res = await fetch(url, { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setUsers(data.users || []);
        setTotal(data.total || 0);
        setUsersPage(page);
      } else if (res.status === 401 || res.status === 403) {
        router.replace('/login');
      }
    } catch {
      // error handled silently
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    const isSearchChanged = prevSearchRef.current !== search;
    prevSearchRef.current = search;
    const delay = isSearchChanged ? 300 : 0;
    const timer = setTimeout(() => {
      void fetchUsers(search, 1, pageSize);
    }, delay);
    return () => clearTimeout(timer);
  }, [search, pageSize, fetchUsers]);

  const handlePageChange = (page: number) => {
    fetchUsers(search, page, pageSize);
  };

  const handlePageSizeChange = (size: number) => {
    setPageSize(size);
  };

  const toggleStatus = async (user: UserRow) => {
    if (isSuperAdminAccount(user)) {
      showToast(isSuperAdmin ? '不能修改超级管理员的启用状态' : '无权操作超级管理员账号', 'error');
      return;
    }
    const nextActive = !user.is_active;
    const actionLabel = nextActive ? '启用' : '禁用';
    const confirmMsg = `确定要${actionLabel}用户 ${user.display_name || user.username} 吗？`;

    showConfirm(
      `${actionLabel}用户`,
      confirmMsg,
      async () => {
        try {
          const res = await fetch(`/api/admin/users/${user.id}/status`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ is_active: nextActive }),
          });
          if (res.ok) {
            setUsers((prev) =>
              prev.map((u) => (u.id === user.id ? { ...u, is_active: nextActive } : u))
            );
            showToast(`用户已成功${actionLabel}`, 'success');
          } else {
            const data = await res.json();
            showToast(data.error || `更新状态失败`, 'error');
          }
        } catch {
          showToast(`更新状态失败`, 'error');
        }
      }
    );
  };

  const openEditModal = (user: UserRow) => {
    setEditForm({
      display_name: user.display_name || '',
      username: user.username || '',
      email: user.email || '',
      phone: user.phone || '',
      role: user.role,
    });
    setModalTab('info');
    setIdentities([]);
    setUserLogs([]);
    setUserSessions([]);
    setSelectedSubLog(null);
    setSelectedSession(null);
    setGeneratedResetCode(null);
    setCopiedField(null);
    setEditModal({ open: true, user });
    fetchUserIdentities(user.id);
  };

  const saveEdit = async () => {
    if (!editModal.user) return;
    if (isSuperAdminAccount(editModal.user) && !isSuperAdmin) {
      showToast('无权操作超级管理员账号', 'error');
      return;
    }
    setEditSaving(true);

    try {
      const res = await fetch(`/api/admin/users/${editModal.user.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(editForm),
      });

      if (res.ok) {
        const updated: UserRow = await res.json();
        setUsers((prev) =>
          prev.map((u) => (u.id === updated.id ? { ...u, ...updated } : u))
        );
        setEditModal({ open: false, user: null });
        showToast('用户信息已更新', 'success');
      } else {
        const data = await res.json();
        showToast(data.error || '更新失败', 'error');
      }
    } catch {
      showToast('更新失败', 'error');
    } finally {
      setEditSaving(false);
    }
  };

  const isSuperAdmin = isSuperAdminAccount(currentUser);
  const isTargetSuperAdmin = isSuperAdminAccount(editModal.user);
  const isReadOnlySuperAdmin = isTargetSuperAdmin && !isSuperAdmin;

  const handleDeleteUser = async (user: UserRow) => {
    if (!isSuperAdmin) return;
    if (user.id === currentUser?.id) {
      showToast('不能删除超级管理员自身账号', 'error');
      return;
    }

    showConfirm(
      '删除用户账号',
      `警告：确定要彻底删除用户 ${user.display_name || user.username} (@${user.username}) 吗？此操作将永久清除该用户的个人资料、所有第三方社交绑定、应用授权记录及登录会话，且不可逆！`,
      async () => {
        try {
          const res = await fetch(`/api/admin/users/${user.id}`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (res.ok) {
            showToast('用户已成功删除', 'success');
            setUsers((prev) => prev.filter((u) => u.id !== user.id));
            setTotal((prev) => prev - 1);
            setEditModal({ open: false, user: null });
          } else {
            const data = await res.json();
            showToast(data.error || '删除用户失败', 'error');
          }
        } catch {
          showToast('删除请求失败', 'error');
        }
      }
    );
  };

  if (loading && users.length === 0) {
    return (
      <TableSkeleton
        columns={6}
        rows={8}
        headerTitle="用户管理"
        headerSubtitle="管理系统中的所有用户"
        showSearch
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <ModulesPortal>
        <InfoModule
          title="用户管理提示"
          items={[
            { icon: 'lucide:users', hue: 'accent', text: <span>点击用户行展开<strong>详情与审计</strong></span> },
            { icon: 'lucide:user-check', hue: 'accent', text: <span>禁用后该用户无法登录任何应用</span> },
            { icon: 'lucide:shield', hue: 'accent', text: <span>2FA 全局策略在系统设置配置</span> },
          ]}
        />
        <AdminActivityModule />
      </ModulesPortal>

      {/* Header Banner */}
      <PageHeadPortal>
        <div className="pb-1">
          <div className="flex flex-wrap items-center gap-2">
            <MobileBackButton />
            <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
              用户资产与安全控制台
            </h1>
            <Badge variant="success">共 {total} 位用户</Badge>
          </div>
          <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
            全面管控全站数字身份凭证、多因素防御状态与会话生命周期
          </p>
        </div>
      </PageHeadPortal>

      {/* User Security Health Stats Bar */}
      <div className="grid grid-cols-2 gap-3 @4xl:grid-cols-4">
        <Card padding="sm" className="flex items-center gap-3.5 px-4 py-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-sm)] bg-[var(--accent-soft)] text-[var(--accent)]">
            <Icon icon="lucide:users" width={19} height={19} />
          </div>
          <div className="min-w-0">
            <div className="truncate text-[12px] font-medium text-[var(--ink-3)]">数字身份总数</div>
            <div className="tnum font-mono text-[22px] font-semibold tracking-[-0.02em] text-[var(--ink-1)]">
              {total}
            </div>
          </div>
        </Card>

        <Card padding="sm" className="flex items-center gap-3.5 px-4 py-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-sm)] bg-[var(--ok-soft)] text-[var(--ok)]">
            <Icon icon="lucide:shield-check" width={19} height={19} />
          </div>
          <div className="min-w-0">
            <div className="truncate text-[12px] font-medium text-[var(--ink-3)]">2FA 强认证用户</div>
            <div className="tnum font-mono text-[22px] font-semibold tracking-[-0.02em] text-[var(--ink-1)]">
              {users.filter((u) => u.two_factor_enabled).length}
            </div>
          </div>
        </Card>

        <Card padding="sm" className="flex items-center gap-3.5 px-4 py-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-sm)] bg-[var(--accent-soft)] text-[var(--accent)]">
            <Icon icon="lucide:user-check" width={19} height={19} />
          </div>
          <div className="min-w-0">
            <div className="truncate text-[12px] font-medium text-[var(--ink-3)]">正常可用身份</div>
            <div className="tnum font-mono text-[22px] font-semibold tracking-[-0.02em] text-[var(--ink-1)]">
              {users.filter((u) => u.is_active).length}
            </div>
          </div>
        </Card>

        <Card padding="sm" className="flex items-center gap-3.5 px-4 py-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-sm)] bg-[var(--warn-soft)] text-[var(--warn)]">
            <Icon icon="lucide:shield-alert" width={19} height={19} />
          </div>
          <div className="min-w-0">
            <div className="truncate text-[12px] font-medium text-[var(--ink-3)]">安全限制/禁用</div>
            <div className="tnum font-mono text-[22px] font-semibold tracking-[-0.02em] text-[var(--ink-1)]">
              {users.filter((u) => !u.is_active).length}
            </div>
          </div>
        </Card>
      </div>

      {/* Search & Filter Bar */}
      <div className="max-w-[560px]">
        <Input
          icon="lucide:search"
          placeholder="搜索用户名、邮箱、手机号或 UID…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {/* Table (桌面端宽表) */}
      <Card padding="none" className="hidden overflow-hidden md:block">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[12px] font-medium text-[var(--ink-3)]">
                <th className="px-4 py-3">用户</th>
                <th className="px-4 py-3">角色</th>
                <th className="px-4 py-3">状态</th>
                <th className="px-4 py-3">2FA</th>
                <th className="px-4 py-3">注册时间</th>
                <th className="px-4 py-3">最近活跃时间</th>
                <th className="w-[188px] px-4 py-3">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {users.map((user) => (
                <tr key={user.id} className="transition-colors hover:bg-[var(--bg-hover)]">
                  <td className="px-4 py-3.5">
                    <button
                      type="button"
                      onClick={() => openEditModal(user)}
                      className="flex cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left"
                    >
                      <Avatar
                        src={user.avatar_url}
                        name={user.display_name || user.username}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <div className="truncate text-[14px] font-medium text-[var(--ink-1)] hover:text-[var(--accent)]">
                          {user.display_name || user.username}
                        </div>
                        <div className="truncate text-[12px] text-[var(--ink-3)]">@{user.username}</div>
                      </div>
                    </button>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5">
                    <Badge variant={user.username === 'admin' ? 'success' : user.role === 'admin' ? 'primary' : 'default'}>
                      {user.username === 'admin' ? '超级管理员' : user.role === 'admin' ? '管理员' : '普通用户'}
                    </Badge>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5">
                    <Badge variant={user.is_active ? 'success' : 'error'}>
                      {user.is_active ? '正常' : '禁用'}
                    </Badge>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5">
                    <Badge variant={user.two_factor_enabled ? 'success' : 'default'}>
                      {user.two_factor_enabled ? '已开启' : '未开启'}
                    </Badge>
                  </td>
                  <td className="tnum whitespace-nowrap px-4 py-3.5 font-mono text-[12px] text-[var(--ink-3)]">
                    {formatFullDateTime(user.created_at)}
                  </td>
                  <td className="tnum whitespace-nowrap px-4 py-3.5 font-mono text-[12px] text-[var(--ink-3)]">
                    {formatFullDateTime(user.last_active_at)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5">
                    <div className="flex items-center gap-2">
                      {isSuperAdminAccount(user) && !isSuperAdmin ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          icon={<Icon icon="lucide:eye" width={13} height={13} />}
                          onClick={() => openEditModal(user)}
                          title="查看超级管理员详情（只读）"
                        >
                          查看
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          icon={<Icon icon="lucide:pencil" width={13} height={13} />}
                          onClick={() => openEditModal(user)}
                          title="编辑用户"
                        >
                          编辑
                        </Button>
                      )}

                      {isSuperAdmin && currentUser?.id !== user.id && !isSuperAdminAccount(user) && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          icon={<Icon icon="lucide:trash-2" width={13} height={13} />}
                          onClick={() => handleDeleteUser(user)}
                          title="删除用户"
                          className="text-[var(--err)] hover:bg-[var(--err-soft)] hover:text-[var(--err)]"
                        >
                          删除
                        </Button>
                      )}

                      <Switch
                        size="sm"
                        checked={user.is_active}
                        disabled={isSuperAdminAccount(user) || currentUser?.id === user.id}
                        onChange={() => toggleStatus(user)}
                        ariaLabel={user.is_active ? '禁用用户' : '启用用户'}
                      />
                    </div>
                  </td>
                </tr>
              ))}

              {users.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-2 text-center text-[var(--ink-3)]">
                    <EmptyState size="md" title="未搜索到相关用户" />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* 手机端微缝分段卡片 */}
      <div className="md:hidden">
        {users.length === 0 ? (
          <div className="m3-seg-card">
            <EmptyState size="md" title="未搜索到相关用户" />
          </div>
        ) : (
          <div className="m3-seg-list">
            {users.map((user) => (
              <div
                key={user.id}
                className="m3-seg-item flex items-center justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-[var(--bg-hover)]/45"
              >
                <button
                  type="button"
                  onClick={() => openEditModal(user)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 border-0 bg-transparent p-0 text-left"
                >
                  <Avatar
                    src={user.avatar_url}
                    name={user.display_name || user.username}
                    size="sm"
                    className="!h-10 !w-10 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[15px] font-medium text-[var(--ink-1)]">
                        {user.display_name || user.username}
                      </span>
                      <Badge variant={user.username === 'admin' ? 'success' : user.role === 'admin' ? 'primary' : 'default'}>
                        {user.username === 'admin' ? '超管' : user.role === 'admin' ? '管理员' : '用户'}
                      </Badge>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-3)]">
                      <span className="truncate">@{user.username}</span>
                      <span>·</span>
                      <span className={user.two_factor_enabled ? 'text-[var(--ok)]' : undefined}>
                        {user.two_factor_enabled ? '已开 2FA' : '未开 2FA'}
                      </span>
                      {!user.is_active && (
                        <>
                          <span>·</span>
                          <span className="text-[var(--err)]">已禁用</span>
                        </>
                      )}
                    </div>
                  </div>
                </button>

                <Switch
                  size="sm"
                  checked={user.is_active}
                  disabled={isSuperAdminAccount(user) || currentUser?.id === user.id}
                  onChange={() => toggleStatus(user)}
                  ariaLabel={user.is_active ? '禁用用户' : '启用用户'}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {total > 0 && (
        <div className="m3-seg-card px-4 py-3">
          <Pagination
            page={usersPage}
            total={total}
            pageSize={pageSize}
            onPageChange={handlePageChange}
            onPageSizeChange={handlePageSizeChange}
            pageSizeOptions={[10, 20, 50]}
            loading={loading}
          />
        </div>
      )}

      {/* Custom Toast */}
      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast(null)}
        />
      )}

      {/* Radix ConfirmDialog */}
      <ConfirmDialog
        open={confirmModal.open}
        onClose={() => setConfirmModal((prev) => ({ ...prev, open: false }))}
        title={confirmModal.title}
        message={confirmModal.message}
        onConfirm={confirmModal.onConfirm}
        confirmLabel="确定"
        confirmVariant="danger"
      />

      {/* Edit User Modal */}
      <Modal
        open={editModal.open}
        onClose={() => {
          setEditModal({ open: false, user: null });
          setGeneratedResetCode(null);
          setCopiedField(null);
        }}
        title="用户详情与管理"
        size="lg"
        preventCloseOnOverlayClick={true}
      >
        <div className="flex flex-col gap-4">
          {editModal.user && (
            <div className="flex items-center gap-3 pb-1">
              <Avatar
                src={editModal.user.avatar_url}
                name={editModal.user.display_name || editModal.user.username}
                size="md"
              />
              <div className="min-w-0">
                <div className="truncate font-semibold text-[var(--ink-1)]">
                  {editModal.user.display_name || editModal.user.username}
                </div>
                <div className="tnum truncate font-mono text-[12px] text-[var(--ink-3)]">
                  ID: {editModal.user.id}
                </div>
              </div>
            </div>
          )}

          {isReadOnlySuperAdmin && (
            <div className="flex items-start gap-2.5 rounded-[var(--rad-sm)] border border-[var(--warn)]/30 bg-[var(--warn-soft)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--ink-1)]">
              <Icon icon="lucide:shield-alert" width={16} height={16} className="mt-0.5 shrink-0 text-[var(--warn)]" />
              <span>
                当前查看的是超级管理员账号。普通管理员仅支持只读查看，无权执行资料修改、凭据解绑、会话强退或重置操作。
              </span>
            </div>
          )}

          {/* Modal Tabs */}
          <div>
            <SegmentedControl
              options={[
                { key: 'info' as const, label: '基本资料' },
                { key: 'bindings' as const, label: '安全与绑定' },
                { key: 'loginLogs' as const, label: '登录日志' },
                { key: 'operationLogs' as const, label: '操作日志' },
                { key: 'sessions' as const, label: '活动会话' },
              ]}
              value={modalTab}
              onChange={(v) => setModalTab(v)}
              size="sm"
            />
          </div>

          {modalTab === 'info' && (
            <div className="flex flex-col gap-4">
              <Input
                label="昵称"
                value={editForm.display_name}
                onChange={(e) => setEditForm((p) => ({ ...p, display_name: e.target.value }))}
                placeholder="用户昵称"
                disabled={isReadOnlySuperAdmin}
              />

              <Input
                label="用户名"
                value={editForm.username}
                onChange={(e) => setEditForm((p) => ({ ...p, username: e.target.value }))}
                placeholder="登录用户名"
                disabled={isTargetSuperAdmin}
              />

              <Input
                label="邮箱"
                value={editForm.email}
                onChange={(e) => setEditForm((p) => ({ ...p, email: e.target.value }))}
                placeholder="用户邮箱"
                disabled={isTargetSuperAdmin}
              />

              <Input
                label="手机号"
                value={editForm.phone}
                onChange={(e) => setEditForm((p) => ({ ...p, phone: e.target.value }))}
                placeholder="用户手机号"
                disabled={isTargetSuperAdmin}
              />

              <div className="flex flex-col gap-1.5">
                <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
                  角色
                </label>
                <Select
                  options={
                    isTargetSuperAdmin
                      ? [{ value: 'admin', label: '超级管理员' }]
                      : [
                          { value: 'user', label: '普通用户' },
                          { value: 'admin', label: '管理员' },
                        ]
                  }
                  value={editForm.role}
                  onChange={(val) => setEditForm((p) => ({ ...p, role: val as 'user' | 'admin' }))}
                  disabled={isTargetSuperAdmin}
                />
              </div>

              <div className="mt-2 flex flex-wrap items-center justify-end gap-2.5">
                {isSuperAdmin && editModal.user && currentUser?.id !== editModal.user.id && !isTargetSuperAdmin && (
                  <Button
                    type="button"
                    variant="danger-outline"
                    onClick={() => handleDeleteUser(editModal.user!)}
                    className="mr-auto"
                  >
                    删除用户
                  </Button>
                )}
                <Button type="button" variant="secondary" onClick={() => setEditModal({ open: false, user: null })}>
                  {isReadOnlySuperAdmin ? '关闭' : '取消'}
                </Button>
                {!isReadOnlySuperAdmin && (
                  <Button type="button" variant="primary" onClick={saveEdit} loading={editSaving} disabled={editSaving}>
                    {editSaving ? '保存中…' : '保存修改'}
                  </Button>
                )}
              </div>
            </div>
          )}

          {modalTab === 'bindings' && (
            <div className="flex min-h-[260px] flex-col gap-4">
              <div>
                <h4 className="mb-2 text-[13px] font-semibold text-[var(--ink-1)]">核心账号绑定</h4>
                <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px]">
                  {/* Email Binding */}
                  <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="font-medium text-[var(--ink-1)]">电子邮箱</span>
                      <span className="truncate text-[var(--ink-3)]">{editForm.email || '未绑定'}</span>
                    </div>
                    {editForm.email && !isTargetSuperAdmin && (
                      <Button
                        type="button"
                        variant="danger-outline"
                        size="sm"
                        onClick={handleUnbindEmail}
                      >
                        解绑
                      </Button>
                    )}
                  </div>

                  {/* Phone Binding */}
                  <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="font-medium text-[var(--ink-1)]">手机号码</span>
                      <span className="tnum truncate text-[var(--ink-3)]">{editForm.phone || '未绑定'}</span>
                    </div>
                    {editForm.phone && !isTargetSuperAdmin && (
                      <Button
                        type="button"
                        variant="danger-outline"
                        size="sm"
                        onClick={handleUnbindPhone}
                      >
                        解绑
                      </Button>
                    )}
                  </div>

                  {/* TOTP Binding */}
                  <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="font-medium text-[var(--ink-1)]">身份验证器 App (TOTP)</span>
                      <span className="text-[var(--ink-3)]">
                        {editModal.user?.has_totp_secret ? '已绑定' : '未绑定'}
                      </span>
                    </div>
                    {editModal.user?.has_totp_secret && !isReadOnlySuperAdmin && (
                      <Button
                        type="button"
                        variant="danger-outline"
                        size="sm"
                        onClick={() => handleUnbindTOTP(editModal.user!.id)}
                      >
                        解绑
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              <div>
                <h4 className="mb-2 text-[13px] font-semibold text-[var(--ink-1)]">核心账号安全 (2FA)</h4>
                <div
                  className={`rounded-[var(--rad-sm)] border border-[var(--border-hairline)] p-3.5 text-[13px] ${
                    editModal.user?.two_factor_enabled ? 'bg-[var(--ok-soft)]/50' : 'bg-[var(--bg-surface)]'
                  }`}
                >
                  <div className={`flex flex-wrap items-center justify-between gap-2 ${editModal.user?.two_factor_enabled ? 'mb-3' : ''}`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-[var(--ink-1)]">两步验证 (2FA)</span>
                      <Badge variant={editModal.user?.two_factor_enabled ? 'success' : 'default'}>
                        {editModal.user?.two_factor_enabled ? '已启用' : '未启用'}
                      </Badge>
                      {editModal.user?.two_factor_enabled && (
                        <Badge variant="primary">
                          {editModal.user?.two_factor_mode === 'strict'
                            ? '严格模式 (Strict)'
                            : editModal.user?.two_factor_mode === 'smart'
                              ? '智能模式 (Smart)'
                              : editModal.user?.two_factor_mode === 'loose'
                                ? '松散模式 (Loose)'
                                : '严格模式 (Strict)'}
                        </Badge>
                      )}
                    </div>
                    {editModal.user?.two_factor_enabled && !isReadOnlySuperAdmin && (
                      <Button
                        type="button"
                        variant="danger-outline"
                        size="sm"
                        onClick={() => handleResetUser2FA(editModal.user!.id)}
                      >
                        重置 2FA
                      </Button>
                    )}
                  </div>

                  {editModal.user?.two_factor_enabled && (
                    <div className="mt-2.5 border-t border-dashed border-[var(--border-hairline)] pt-2.5">
                      <div className="mb-2 text-[12px] font-medium text-[var(--ink-3)]">可用验证通道：</div>
                      <div className="flex flex-wrap gap-1.5">
                        {editModal.user?.has_totp_secret ? (
                          <Badge variant="success">身份验证器 (TOTP)</Badge>
                        ) : (
                          <Badge variant="default" className="opacity-65">未配置 TOTP</Badge>
                        )}

                        {editModal.user?.email && editModal.user?.email_verified ? (
                          <Badge variant="success">邮箱验证码</Badge>
                        ) : (
                          <Badge variant="default" className="opacity-65">未激活邮箱验证</Badge>
                        )}

                        {editModal.user?.phone && editModal.user?.phone_verified ? (
                          <Badge variant="success">短信验证码</Badge>
                        ) : (
                          <Badge variant="default" className="opacity-65">未激活短信验证</Badge>
                        )}

                        {passkeys.length > 0 ? (
                          <Badge variant="success">通行密钥 (Passkey)</Badge>
                        ) : (
                          <Badge variant="default" className="opacity-65">未绑定通行密钥</Badge>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <h4 className="mb-2 text-[13px] font-semibold text-[var(--ink-1)]">找回密码重置码</h4>
                <div className="flex flex-col gap-3 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5 text-[13px]">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-[var(--ink-1)]">离线辅助重设密码</div>
                      <div className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                        协助未绑定或无法接收手机/邮箱验证码的用户使用一次性重置码重设密码。
                      </div>
                    </div>
                    {isReadOnlySuperAdmin ? (
                      <Badge variant="warning" dot={false}>仅超级管理员可操作</Badge>
                    ) : (
                      <div className="flex shrink-0 items-center gap-2">
                        <div className="w-[116px]">
                          <Select
                            options={[
                              { value: '15', label: '15 分钟' },
                              { value: '30', label: '30 分钟' },
                              { value: '60', label: '1 小时' },
                              { value: '1440', label: '24 小时' },
                            ]}
                            value={resetCodeTTL}
                            onChange={setResetCodeTTL}
                            className="!h-8 text-[12px]"
                            disabled={generatingResetCode || !editModal.user?.is_active}
                          />
                        </div>
                        <Button
                          type="button"
                          variant="primary-outline"
                          size="sm"
                          icon={<Icon icon="lucide:key-round" width={14} height={14} />}
                          loading={generatingResetCode}
                          disabled={generatingResetCode || !editModal.user?.is_active}
                          onClick={() => editModal.user && handleGeneratePasswordResetCode(editModal.user)}
                        >
                          生成重置码
                        </Button>
                      </div>
                    )}
                  </div>

                  {editModal.user && !editModal.user.is_active && (
                    <div className="text-[12px] text-[var(--warn)]">
                      该用户当前已被禁用，请先启用账号后再生成重置码。
                    </div>
                  )}
                  {isReadOnlySuperAdmin && (
                    <div className="text-[12px] text-[var(--warn)]">
                      仅超级管理员可为超级管理员账号生成重置码。
                    </div>
                  )}

                  {generatedResetCode && generatedResetCode.userId === editModal.user?.id && (
                    <div className="flex flex-col gap-2.5 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[12px] font-medium text-[var(--ink-2)]">一次性密码重置码</span>
                        <span className="tnum font-mono text-[11.5px] text-[var(--ink-3)]">
                          有效期至：{new Date(generatedResetCode.expiresAt).toLocaleString('zh-CN')}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2.5">
                        <code className="tnum select-all font-mono text-[18px] font-semibold tracking-[0.12em] text-[var(--ink-1)]">
                          {generatedResetCode.code}
                        </code>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            icon={<Icon icon={copiedField === 'code' ? 'lucide:check' : 'lucide:copy'} width={13} height={13} />}
                            onClick={() => handleCopyResetValue(generatedResetCode.code, 'code')}
                          >
                            {copiedField === 'code' ? '已复制重置码' : '复制重置码'}
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            icon={<Icon icon={copiedField === 'link' ? 'lucide:check' : 'lucide:link'} width={13} height={13} />}
                            onClick={() => {
                              const fullUrl =
                                typeof window !== 'undefined'
                                  ? `${window.location.origin}${generatedResetCode.resetPath}`
                                  : generatedResetCode.resetPath;
                              handleCopyResetValue(fullUrl, 'link');
                            }}
                          >
                            {copiedField === 'link' ? '已复制链接' : '复制重置链接'}
                          </Button>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 text-[12px] text-[var(--warn)]">
                        <Icon icon="lucide:alert-triangle" width={13} height={13} className="shrink-0" />
                        <span>该重置码仅展示一次，关闭弹窗后无法再次查看；使用后立即失效，重置时需用户手动输入本人用户名、已绑定邮箱或手机号确认账号归属。</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <h4 className="mb-2 text-[13px] font-semibold text-[var(--ink-1)]">通行密钥 (Passkey)</h4>
                {loadingPasskeys ? (
                  <Skeleton height="40px" variant="rectangular" />
                ) : passkeys.length === 0 ? (
                  <div className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] px-3.5 py-2.5 text-[13px] text-[var(--ink-3)]">
                    未绑定任何通行密钥
                  </div>
                ) : (() => {
                  const pageSizeVal = 5;
                  const paginatedPasskeys = passkeys.slice((passkeysPage - 1) * pageSizeVal, passkeysPage * pageSizeVal);
                  return (
                    <div className="flex flex-col gap-2">
                      <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px]">
                        {paginatedPasskeys.map((pk) => (
                          <div key={pk.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                            <div className="flex min-w-0 flex-col">
                              <span className="truncate font-medium text-[var(--ink-1)]">
                                {pk.display_name || '未命名凭证'}
                              </span>
                              <span className="tnum mt-0.5 text-[11px] text-[var(--ink-3)]">
                                绑定于：{new Date(pk.created_at).toLocaleString('zh-CN')}
                              </span>
                            </div>
                            {!isReadOnlySuperAdmin && (
                              <Button
                                type="button"
                                variant="danger-outline"
                                size="sm"
                                onClick={() => handleUnbindPasskey(pk.id, pk.display_name)}
                              >
                                解绑
                              </Button>
                            )}
                          </div>
                        ))}
                      </div>
                      {passkeys.length > pageSizeVal && (
                        <Pagination
                          page={passkeysPage}
                          total={passkeys.length}
                          pageSize={pageSizeVal}
                          onPageChange={setPasskeysPage}
                          showPageNumbers={false}
                          unitLabel="个凭证"
                        />
                      )}
                    </div>
                  );
                })()}
              </div>

              <div>
                <h4 className="mb-2 text-[13px] font-semibold text-[var(--ink-1)]">社交账号绑定</h4>
                {loadingIdentities ? (
                  <div className="flex flex-col gap-2">
                    <Skeleton height="40px" variant="rectangular" />
                    <Skeleton height="40px" variant="rectangular" />
                  </div>
                ) : identities.length === 0 ? (
                  <div className="rounded-[var(--rad-sm)] border border-dashed border-[var(--border-hairline)] py-4 text-center text-[13px] text-[var(--ink-3)]">
                    未绑定任何社交账号
                  </div>
                ) : (() => {
                  const pageSizeVal = 5;
                  const paginatedIdentities = identities.slice((identitiesPage - 1) * pageSizeVal, identitiesPage * pageSizeVal);
                  return (
                    <div className="flex flex-col gap-2">
                      <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px]">
                        {paginatedIdentities.map((identity) => (
                          <div key={identity.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="rounded-[var(--rad-xs)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--ink-1)] uppercase">
                                {identity.provider}
                              </span>
                              <span className="truncate text-[var(--ink-1)]">
                                {identity.provider_name || '已绑定'}
                              </span>
                            </div>
                            {!isReadOnlySuperAdmin && (
                              <Button
                                type="button"
                                variant="danger-outline"
                                size="sm"
                                onClick={() => handleUnbindSocial(identity.id, identity.provider)}
                              >
                                解绑
                              </Button>
                            )}
                          </div>
                        ))}
                      </div>
                      {identities.length > pageSizeVal && (
                        <Pagination
                          page={identitiesPage}
                          total={identities.length}
                          pageSize={pageSizeVal}
                          onPageChange={setIdentitiesPage}
                          showPageNumbers={false}
                          unitLabel="个绑定"
                        />
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="mt-auto flex justify-end border-t border-[var(--border-hairline)] pt-4">
                <Button type="button" variant="secondary" onClick={() => setEditModal({ open: false, user: null })}>
                  关闭
                </Button>
              </div>
            </div>
          )}

          {modalTab === 'loginLogs' && (() => {
            const filteredLogs = userLogs.filter((log) =>
              ['login', 'login_2fa', 'login_code', 'logout', 'register', 'social_login'].includes(log.action),
            );
            const pageSizeVal = 10;
            const paginatedLogs = filteredLogs.slice((loginLogsPage - 1) * pageSizeVal, loginLogsPage * pageSizeVal);
            return (
              <div className="flex min-h-[320px] flex-col gap-3">
                <h4 className="text-[13px] font-semibold text-[var(--ink-1)]">最近登录日志</h4>
                {loadingUserLogs ? (
                  <CompactTableSkeleton columns={4} rows={5} />
                ) : (
                  <>
                    <div className="max-h-[350px] overflow-auto rounded-[var(--rad-sm)] border border-[var(--border-hairline)]">
                      <table className="w-full min-w-[460px] border-collapse text-left text-[12px]">
                        <thead>
                          <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[var(--ink-3)]">
                            <th className="px-3 py-2 font-medium">时间</th>
                            <th className="px-3 py-2 font-medium">类型</th>
                            <th className="px-3 py-2 font-medium">IP / 物理地点</th>
                            <th className="px-3 py-2 font-medium">客户端</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-hairline)]">
                          {paginatedLogs.map((log) => (
                            <tr
                              key={log.id}
                              onClick={() => setSelectedSubLog(log)}
                              className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                            >
                              <td className="tnum whitespace-nowrap px-3 py-2.5 font-mono text-[var(--ink-3)]">
                                {formatDateTime(log.created_at)}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2.5">
                                <Badge variant={actionTypeBadge[log.action] || 'default'}>
                                  {getActionLabel(log.action, log.metadata)}
                                </Badge>
                              </td>
                              <td className="px-3 py-2.5">
                                <div className="tnum font-mono text-[var(--ink-1)]">{log.ip_address || '—'}</div>
                                {log.location && <div className="text-[11px] text-[var(--ink-3)]">{log.location}</div>}
                              </td>
                              <td className="max-w-[140px] truncate px-3 py-2.5 text-[var(--ink-2)]" title={log.user_agent}>
                                {formatUA(log.user_agent)}
                              </td>
                            </tr>
                          ))}
                          {filteredLogs.length === 0 && (
                            <tr>
                              <td colSpan={4} className="px-3 py-2 text-center text-[var(--ink-3)]">
                                <EmptyState size="sm" title="暂无登录日志" />
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    {filteredLogs.length > 0 && (
                      <Pagination
                        page={loginLogsPage}
                        total={filteredLogs.length}
                        pageSize={pageSizeVal}
                        onPageChange={setLoginLogsPage}
                        showPageNumbers={false}
                      />
                    )}
                  </>
                )}
                <div className="mt-auto flex justify-end border-t border-[var(--border-hairline)] pt-4">
                  <Button type="button" variant="secondary" onClick={() => setEditModal({ open: false, user: null })}>
                    关闭
                  </Button>
                </div>
              </div>
            );
          })()}

          {modalTab === 'operationLogs' && (() => {
            const filteredLogs = userLogs.filter(
              (log) => !['login', 'login_2fa', 'login_code', 'logout', 'register', 'social_login'].includes(log.action),
            );
            const pageSizeVal = 10;
            const paginatedLogs = filteredLogs.slice((operationLogsPage - 1) * pageSizeVal, operationLogsPage * pageSizeVal);
            return (
              <div className="flex min-h-[320px] flex-col gap-3">
                <h4 className="text-[13px] font-semibold text-[var(--ink-1)]">最近操作日志</h4>
                {loadingUserLogs ? (
                  <CompactTableSkeleton columns={4} rows={5} />
                ) : (
                  <>
                    <div className="max-h-[350px] overflow-auto rounded-[var(--rad-sm)] border border-[var(--border-hairline)]">
                      <table className="w-full min-w-[460px] border-collapse text-left text-[12px]">
                        <thead>
                          <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[var(--ink-3)]">
                            <th className="px-3 py-2 font-medium">时间</th>
                            <th className="px-3 py-2 font-medium">类型</th>
                            <th className="px-3 py-2 font-medium">操作描述</th>
                            <th className="px-3 py-2 font-medium">IP / 物理地点</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-hairline)]">
                          {paginatedLogs.map((log) => (
                            <tr
                              key={log.id}
                              onClick={() => setSelectedSubLog(log)}
                              className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                            >
                              <td className="tnum whitespace-nowrap px-3 py-2.5 font-mono text-[var(--ink-3)]">
                                {formatDateTime(log.created_at)}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2.5">
                                <Badge variant={actionTypeBadge[log.action] || 'default'}>
                                  {getActionLabel(log.action, log.metadata)}
                                </Badge>
                              </td>
                              <td className="px-3 py-2.5 text-[var(--ink-2)]">{getActionDescription(log)}</td>
                              <td className="whitespace-nowrap px-3 py-2.5">
                                <div className="tnum font-mono text-[var(--ink-1)]">{log.ip_address || '—'}</div>
                                {log.location && <div className="text-[11px] text-[var(--ink-3)]">{log.location}</div>}
                              </td>
                            </tr>
                          ))}
                          {filteredLogs.length === 0 && (
                            <tr>
                              <td colSpan={4} className="px-3 py-2 text-center text-[var(--ink-3)]">
                                <EmptyState size="sm" title="暂无操作日志" />
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    {filteredLogs.length > 0 && (
                      <Pagination
                        page={operationLogsPage}
                        total={filteredLogs.length}
                        pageSize={pageSizeVal}
                        onPageChange={setOperationLogsPage}
                        showPageNumbers={false}
                      />
                    )}
                  </>
                )}
                <div className="mt-auto flex justify-end border-t border-[var(--border-hairline)] pt-4">
                  <Button type="button" variant="secondary" onClick={() => setEditModal({ open: false, user: null })}>
                    关闭
                  </Button>
                </div>
              </div>
            );
          })()}

          {modalTab === 'sessions' && (() => {
            const portalSessions = userSessions.filter((s) => s.session_type !== 'app');
            const portalLimit = portalSessions[0]?.portal_limit || userSessions[0]?.portal_limit || 10;
            const appGroupMap = new Map<
              string,
              {
                clientId: string;
                appName: string;
                appLogoUrl?: string;
                maxSessions: number;
                sessions: UserSession[];
              }
            >();
            for (const s of userSessions) {
              if (s.session_type !== 'app' || !s.client_id) continue;
              const existing = appGroupMap.get(s.client_id);
              if (existing) {
                existing.sessions.push(s);
              } else {
                appGroupMap.set(s.client_id, {
                  clientId: s.client_id,
                  appName: s.client_name || s.client_id,
                  appLogoUrl: s.client_logo_url,
                  maxSessions: s.app_max_sessions ?? 0,
                  sessions: [s],
                });
              }
            }
            const appGroups = Array.from(appGroupMap.values());
            const formatPlatform = (plat?: string) => {
              const p = (plat || '').trim().toLowerCase();
              if (p === 'android') return 'Android';
              if (p === 'ios') return 'iOS';
              if (p === 'windows') return 'Windows';
              if (p === 'macos' || p === 'mac') return 'macOS';
              if (p === 'linux') return 'Linux';
              if (p === 'tv') return 'TV';
              if (p === 'wechat' || p === 'miniapp') return '微信';
              if (p === 'web') return 'Web';
              return plat ? plat.toUpperCase() : '未知端';
            };
            const pageSizeVal = 5;
            const paginatedPortal = portalSessions.slice((sessionsPage - 1) * pageSizeVal, sessionsPage * pageSizeVal);

            const renderSessionRows = (items: UserSession[], isApp: boolean) =>
              items.map((session) => {
                const isExpanded = expandedSessions[session.id];
                return (
                  <Fragment key={session.id}>
                    <tr
                      onClick={() => setSelectedSession(session)}
                      className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <td className="break-all px-3 py-2.5">
                        <div className="tnum font-mono text-[11px] text-[var(--ink-1)]">
                          <div>
                            活跃: {session.last_active_ip || session.ip_address}{' '}
                            {session.last_active_location ? ` ${session.last_active_location}` : ''}
                          </div>
                          <div className="mt-0.5 text-[var(--ink-3)]">
                            登录: {session.ip_address} {session.location ? ` ${session.location}` : ''}
                          </div>
                          {session.ip_history && session.ip_history.length > 1 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleSessionExpand(session.id);
                              }}
                              className="mt-1 inline-flex cursor-pointer items-center gap-0.5 border-0 bg-transparent p-0 font-sans text-[11px] font-medium text-[var(--accent)] hover:underline"
                            >
                              <Icon
                                icon="lucide:chevron-down"
                                width={12}
                                height={12}
                                className={`transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
                              />
                              {isExpanded ? '收起轨迹' : `IP 轨迹 (${session.ip_history.length})`}
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-[var(--ink-2)]" title={session.user_agent}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate">{formatUA(session.user_agent)}</span>
                          {isApp && (
                            <Badge variant="primary" dot={false}>
                              {formatPlatform(session.client_platform)}
                            </Badge>
                          )}
                        </div>
                        {session.device_id && (
                          <div
                            className="tnum mt-1 truncate font-mono text-[10.5px] text-[var(--ink-3)]"
                            title={`完整设备指纹: ${session.device_id}`}
                          >
                            指纹: {session.device_id.slice(0, 8)}...{session.device_id.slice(-8)}
                          </div>
                        )}
                      </td>
                      <td className="tnum px-3 py-2.5 font-mono text-[11px] text-[var(--ink-3)]">
                        <div className="whitespace-nowrap">活动: {formatDateTime(session.last_active_at)}</div>
                        <div className="whitespace-nowrap">登录: {formatDateTime(session.created_at)}</div>
                        <div
                          className={`whitespace-nowrap ${
                            new Date(session.expires_at) < new Date() ? 'text-[var(--err)]' : 'text-[var(--ink-3)]'
                          }`}
                        >
                          过期: {formatDateTime(session.expires_at)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <div
                          className="flex items-center justify-center gap-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => setSelectedSession(session)}
                          >
                            详情
                          </Button>
                          {!isReadOnlySuperAdmin && (
                            <Button
                              type="button"
                              variant="danger-outline"
                              size="sm"
                              onClick={() => handleRevokeSession(session.id)}
                            >
                              强退
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>

                    {/* Collapsible IP History Timeline Row */}
                    {session.ip_history && session.ip_history.length > 1 && (
                      <tr className="bg-[var(--bg-sunken)]">
                        <td
                          colSpan={4}
                          className={`p-0 ${isExpanded ? 'border-t border-[var(--border-hairline)]' : 'border-0'}`}
                        >
                          <Collapsible open={Boolean(isExpanded)}>
                            <div className="px-4 py-3">
                              <div className="mb-2.5 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-2)]">
                                <Icon icon="lucide:route" width={13} height={13} />
                                <span>该会话的 IP 漂移轨迹</span>
                              </div>
                              <div className="flex flex-col">
                                {session.ip_history.map((hist, index) => (
                                  <div key={index} className="flex min-h-[40px] gap-3">
                                    <div className="flex w-4 shrink-0 flex-col items-center">
                                      <div
                                        className={`h-2 w-0.5 ${
                                          index === 0 ? 'bg-transparent' : 'bg-[var(--border-hairline)]'
                                        }`}
                                      />
                                      <div
                                        className={`h-2.5 w-2.5 shrink-0 rounded-full border-2 ${
                                          index === 0
                                            ? 'border-[var(--accent)] bg-[var(--accent)]'
                                            : 'border-[var(--border-strong)] bg-[var(--bg-surface)]'
                                        }`}
                                      />
                                      <div
                                        className={`w-0.5 flex-1 ${
                                          index === session.ip_history!.length - 1
                                            ? 'bg-transparent'
                                            : 'bg-[var(--border-hairline)]'
                                        }`}
                                      />
                                    </div>
                                    <div
                                      className={`flex-1 text-[11.5px] ${
                                        index === session.ip_history!.length - 1 ? 'pb-0' : 'pb-3'
                                      }`}
                                    >
                                      <div className="flex flex-wrap items-center gap-2 leading-snug">
                                        <span className="tnum font-mono font-medium text-[var(--ink-1)]">
                                          {hist.ip_address}
                                        </span>
                                        <span className="text-[11px] text-[var(--ink-3)]">
                                          {hist.location || '未知归属地'}
                                        </span>
                                        {index === 0 && (
                                          <Badge variant="primary" dot={false}>
                                            最新活跃
                                          </Badge>
                                        )}
                                        {index === session.ip_history!.length - 1 && (
                                          <Badge variant="default" dot={false}>
                                            登录初始
                                          </Badge>
                                        )}
                                      </div>
                                      <div className="tnum mt-1 font-mono text-[10.5px] text-[var(--ink-3)]">
                                        记录时间: {new Date(hist.created_at).toLocaleString('zh-CN')}
                                      </div>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </Collapsible>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              });

            return (
              <div className="flex min-h-[320px] flex-col gap-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-[13px] font-semibold text-[var(--ink-1)]">网页门户会话</h4>
                    <Badge variant="default" dot={false} className="tnum">
                      {portalSessions.length} / {portalLimit}
                    </Badge>
                  </div>
                  {isReadOnlySuperAdmin && (
                    <Badge variant="default" dot={false}>只读查看</Badge>
                  )}
                </div>
                {loadingUserSessions ? (
                  <CompactTableSkeleton columns={4} rows={4} />
                ) : (
                  <>
                    <div className="max-h-[260px] overflow-auto rounded-[var(--rad-sm)] border border-[var(--border-hairline)]">
                      <table className="w-full min-w-[500px] table-fixed border-collapse text-left text-[12px]">
                        <thead>
                          <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[var(--ink-3)]">
                            <th className="w-[34%] px-3 py-2 font-medium">IP / 物理地点</th>
                            <th className="w-[24%] px-3 py-2 font-medium">客户端</th>
                            <th className="w-[22%] px-3 py-2 font-medium">最近活动 / 过期</th>
                            <th className="w-[20%] px-3 py-2 text-center font-medium">操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-hairline)]">
                          {renderSessionRows(paginatedPortal, false)}
                          {portalSessions.length === 0 && (
                            <tr>
                              <td colSpan={4} className="px-3 py-2 text-center text-[var(--ink-3)]">
                                <EmptyState size="sm" title="暂无网页门户会话" />
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    {portalSessions.length > pageSizeVal && (
                      <Pagination
                        page={sessionsPage}
                        total={portalSessions.length}
                        pageSize={pageSizeVal}
                        onPageChange={setSessionsPage}
                        showPageNumbers={false}
                        unitLabel="个门户会话"
                      />
                    )}

                    {/* 各应用独立会话 */}
                    <div className="flex flex-col gap-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-[13px] font-semibold text-[var(--ink-1)]">各应用独立会话</h4>
                        <Badge variant="primary" dot={false} className="tnum">
                          {appGroups.length} 个应用 · {userSessions.length - portalSessions.length} 台设备
                        </Badge>
                      </div>

                      {appGroups.length === 0 ? (
                        <div className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] px-3 py-2">
                          <EmptyState size="sm" title="暂无应用独立会话" />
                        </div>
                      ) : (
                        <div className="flex flex-col gap-3">
                          {appGroups.map((group) => (
                            <div
                              key={group.clientId}
                              className="overflow-hidden rounded-[var(--rad-sm)] border border-[var(--border-hairline)]"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-3 py-2">
                                <div className="flex min-w-0 items-center gap-2">
                                  <AppLogo src={group.appLogoUrl} name={group.appName} size="xs" />
                                  <span className="truncate text-[12.5px] font-semibold text-[var(--ink-1)]">
                                    {group.appName}
                                  </span>
                                  <Badge variant="primary" dot={false} className="tnum">
                                    {group.sessions.length} / {group.maxSessions === 0 ? '不限' : group.maxSessions}
                                  </Badge>
                                </div>
                                {!isReadOnlySuperAdmin && (
                                  <Button
                                    type="button"
                                    variant="danger-outline"
                                    size="sm"
                                    onClick={() => handleRevokeAppSessions(group.clientId, group.appName)}
                                  >
                                    强退该应用全部设备
                                  </Button>
                                )}
                              </div>
                              <div className="max-h-[240px] overflow-auto">
                                <table className="w-full min-w-[500px] table-fixed border-collapse text-left text-[12px]">
                                  <thead>
                                    <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-3)]">
                                      <th className="w-[34%] px-3 py-2 font-medium">IP / 物理地点</th>
                                      <th className="w-[24%] px-3 py-2 font-medium">客户端 / 平台</th>
                                      <th className="w-[22%] px-3 py-2 font-medium">最近活动 / 过期</th>
                                      <th className="w-[20%] px-3 py-2 text-center font-medium">操作</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[var(--border-hairline)]">
                                    {renderSessionRows(group.sessions, true)}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
                <div className="mt-auto flex justify-end border-t border-[var(--border-hairline)] pt-4">
                  <Button type="button" variant="secondary" onClick={() => setEditModal({ open: false, user: null })}>
                    关闭
                  </Button>
                </div>
              </div>
            );
          })()}
        </div>
      </Modal>

      {/* Sub Log Details Modal */}
      <Modal
        open={!!selectedSubLog}
        onClose={() => setSelectedSubLog(null)}
        title="日志详情"
        size="md"
      >
        {selectedSubLog && (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 text-[13px] sm:grid-cols-[96px_1fr]">
              <div className="font-medium text-[var(--ink-3)]">时间：</div>
              <div className="tnum font-mono text-[var(--ink-1)]">
                {new Date(selectedSubLog.created_at).toLocaleString()}
              </div>

              <div className="font-medium text-[var(--ink-3)]">操作类型：</div>
              <div>
                <Badge variant={actionTypeBadge[selectedSubLog.action] || 'default'}>
                  {getActionLabel(selectedSubLog.action, selectedSubLog.metadata)}
                </Badge>
              </div>

              <div className="font-medium text-[var(--ink-3)]">操作描述：</div>
              <div className="font-medium text-[var(--ink-1)]">{getActionDescription(selectedSubLog)}</div>

              <div className="font-medium text-[var(--ink-3)]">IP 地址：</div>
              <div className="tnum font-mono text-[var(--ink-1)]">
                {selectedSubLog.ip_address || '—'} {selectedSubLog.location ? `(${selectedSubLog.location})` : ''}
              </div>

              <div className="font-medium text-[var(--ink-3)]">客户端 UA：</div>
              <div className="break-all font-mono text-[12px] text-[var(--ink-2)]">
                {selectedSubLog.user_agent || '—'}
              </div>

              {selectedSubLog.metadata && selectedSubLog.metadata !== '{}' && (
                <>
                  <div className="font-medium text-[var(--ink-3)]">详细数据：</div>
                  <div className="min-w-0">
                    <pre className="m-0 overflow-x-auto rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-3 font-mono text-[12px] leading-relaxed text-[var(--ink-1)]">
                      {(() => {
                        try {
                          return JSON.stringify(JSON.parse(selectedSubLog.metadata), null, 2);
                        } catch {
                          return selectedSubLog.metadata;
                        }
                      })()}
                    </pre>
                  </div>
                </>
              )}
            </div>

            <div className="mt-2 flex justify-end">
              <Button type="button" variant="secondary" onClick={() => setSelectedSubLog(null)}>
                关闭
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* 会话详细信息弹窗 */}
      <Modal
        open={!!selectedSession}
        onClose={() => setSelectedSession(null)}
        title="会话详细信息"
        size="md"
      >
        {selectedSession && (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 text-[13px] sm:grid-cols-[104px_1fr]">
              <div className="font-medium text-[var(--ink-3)]">会话 ID：</div>
              <div className="tnum break-all font-mono text-[var(--ink-1)]">{selectedSession.id}</div>

              <div className="font-medium text-[var(--ink-3)]">会话类型：</div>
              <div className="flex flex-wrap items-center gap-2 text-[var(--ink-1)]">
                {selectedSession.session_type === 'app' ? (
                  <>
                    <Badge variant="primary" dot={false}>应用独立会话</Badge>
                    <span className="text-[12.5px] font-medium">
                      {selectedSession.client_name || selectedSession.client_id || '未知应用'}
                    </span>
                    {selectedSession.client_platform && (
                      <Badge variant="default" dot={false}>
                        {selectedSession.client_platform}
                      </Badge>
                    )}
                  </>
                ) : (
                  <Badge variant="default" dot={false}>网页门户会话</Badge>
                )}
              </div>

              <div className="font-medium text-[var(--ink-3)]">设备指纹：</div>
              <div className="break-all font-mono text-[var(--ink-1)]">
                {selectedSession.device_id || '无设备指纹'}
              </div>

              <div className="font-medium text-[var(--ink-3)]">登录初始 IP：</div>
              <div className="tnum font-mono text-[var(--ink-1)]">
                {selectedSession.ip_address} {selectedSession.location ? `(${selectedSession.location})` : ''}
              </div>

              <div className="font-medium text-[var(--ink-3)]">最近活跃 IP：</div>
              <div className="tnum font-mono text-[var(--ink-1)]">
                {selectedSession.last_active_ip || selectedSession.ip_address}{' '}
                {selectedSession.last_active_location ? `(${selectedSession.last_active_location})` : ''}
              </div>

              <div className="font-medium text-[var(--ink-3)]">登录初始时间：</div>
              <div className="tnum font-mono text-[var(--ink-1)]">{formatFullDateTime(selectedSession.created_at)}</div>

              <div className="font-medium text-[var(--ink-3)]">最近活跃时间：</div>
              <div className="tnum font-mono text-[var(--ink-1)]">{formatFullDateTime(selectedSession.last_active_at)}</div>

              <div className="font-medium text-[var(--ink-3)]">过期失效时间：</div>
              <div
                className={`tnum font-mono ${
                  new Date(selectedSession.expires_at) < new Date() ? 'text-[var(--err)]' : 'text-[var(--ink-1)]'
                }`}
              >
                {formatFullDateTime(selectedSession.expires_at)}{' '}
                {new Date(selectedSession.expires_at) < new Date() && '(已过期)'}
              </div>

              <div className="font-medium text-[var(--ink-3)]">客户端 UA：</div>
              <div className="min-w-0 text-[12px]">
                <div className="mb-1 font-medium text-[var(--ink-1)]">{formatUA(selectedSession.user_agent)}</div>
                <div className="break-all font-mono text-[var(--ink-3)]">{selectedSession.user_agent}</div>
              </div>
            </div>

            <div className="mt-2 flex justify-end">
              <Button type="button" variant="secondary" onClick={() => setSelectedSession(null)}>
                关闭
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
