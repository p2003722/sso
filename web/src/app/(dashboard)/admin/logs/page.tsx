'use client';
 
import { useState, useEffect, useCallback } from 'react';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { InfoModule, LinksModule, AdminActivityModule } from '@/components/layout/modules';
import { useRouter } from 'next/navigation';
import Avatar from '@/components/ui/Avatar';
import Badge from '@/components/ui/Badge';
import Button from '@/components/ui/Button';
import Pagination from '@/components/ui/Pagination';
import TableSkeleton from '@/components/skeleton/TableSkeleton';
import Select from '@/components/ui/Select';
import Card from '@/components/ui/Card';
import EmptyState from '@/components/ui/EmptyState';
import AuditLogDetailModal from '@/components/audit/AuditLogDetailModal';
import { Icon } from '@iconify/react';
import { formatProviderName } from '@/lib/utils';
import { peekPrefetched } from '@/lib/prefetch-pool';

type ActionType = 
  | 'login' 
  | 'login_code' 
  | 'logout' 
  | 'register' 
  | 'social_login' 
  | 'social_link' 
  | 'social_unlink' 
  | 'app_create' 
  | 'app_update' 
  | 'app_delete' 
  | 'user_enable' 
  | 'user_disable'
  | 'upload_ip2region_db'
  | 'update_social_config'
  | 'bind_email'
  | 'unbind_email'
  | 'bind_phone'
  | 'unbind_phone'
  | 'update_password'
  | 'cancel_account'
  | 'recover_account'
  | 'update_system_settings'
  | 'admin_unbind_social'
  | 'admin_unbind_email'
  | 'admin_unbind_phone'
  | 'admin_delete_user'
  | 'admin_reset_2fa'
  | 'login_2fa'
  | 'enable_2fa'
  | 'disable_2fa'
  | 'revoke_other_sessions'
  | 'unbind_totp'
  | 'bind_passkey'
  | 'login_passkey'
  | 'unbind_passkey'
  | 'security_verify_passkey'
  | 'login_2fa_passkey'
  | 'social_bind_passkey'
  | 'social_bind_exist'
  | 'social_bind_new'
  | 'app_authorize'
  | 'app_login'
  | 'miniapp_login'
  | 'miniapp_auto_register'
  | 'bind_phone_miniapp'
  | 'update_app_miniapp_credentials'
  | 'miniapp_authorize'
  | 'app_unauthorize'
  | 'admin_unbind_passkey'
  | 'admin_unbind_totp'
  | 'admin_revoke_session'
  | 'admin_revoke_app_sessions'
  | 'revoke_app_sessions'
  | 'admin_generate_password_reset_code'
  | 'reset_password_by_admin_code'
  | 'relay_login'
  | 'relay_login_approve'
  | 'relay_login_deny'
  | 'update_2fa_mode'
  | 'session_auto_revoke'
  | 'session_browser_changed'
  | 'device_flow_approve'
  | 'device_flow_deny'
  | 'device_flow_token'
  | 'agent_delegation_request'
  | 'agent_delegation_approve'
  | 'agent_delegation_deny'
  | 'agent_delegation_consume'
  | 'ai_assistant_chat'
  | 'ai_assistant_disable_user'
  | 'ai_assistant_enable_user'
  | 'ai_assistant_revoke_sessions'
  | 'dynamic_client_register';

interface LogEntry {
  id: string;
  user_id: string;
  user?: {
    username: string;
    display_name: string;
    email?: string;
    avatar_url: string | null;
  };
  action: ActionType;
  ip_address: string;
  location?: string;
  user_agent: string;
  metadata: string;
  created_at: string;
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
  revoke_app_sessions: '下线应用全部设备',
  login_2fa: '两步验证登录',
  enable_2fa: '开启两步验证',
  disable_2fa: '关闭两步验证',
  update_2fa_mode: '更新两步验证模式',
  revoke_other_sessions: '下线其他设备',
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
  login_2fa: 'success',
  enable_2fa: 'success',
  disable_2fa: 'error',
  update_2fa_mode: 'warning',
  revoke_other_sessions: 'warning',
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
  miniapp_auto_register: 'primary',
  bind_phone_miniapp: 'primary',
  update_app_miniapp_credentials: 'warning',
  miniapp_login: 'success',
  miniapp_authorize: 'primary',
  app_unauthorize: 'warning',
  admin_unbind_passkey: 'error',
  admin_unbind_totp: 'error',
  admin_revoke_session: 'error',
  admin_revoke_app_sessions: 'error',
  revoke_app_sessions: 'warning',
  admin_generate_password_reset_code: 'warning',
  reset_password_by_admin_code: 'warning',
  relay_login: 'success',
  relay_login_approve: 'warning',
  relay_login_deny: 'warning',
  session_auto_revoke: 'warning',
  session_browser_changed: 'warning',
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

function formatTime(iso: string) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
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
  let browserFrom = '';
  let browserTo = '';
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
        if (meta.from_browser) browserFrom = meta.from_browser;
        if (meta.to_browser) browserTo = meta.to_browser;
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
    case 'miniapp_authorize':
      return `${name} 授权了应用 [${appName || '微信小程序'}]`;
    case 'app_login':
    case 'miniapp_login':
      return `${name} 登录了应用 [${appName || '微信小程序'}]`;
    case 'app_unauthorize':
      return `${name} 撤销了对应用 [${appName || '未知应用'}] 的访问授权`;
    case 'register':
      return `${name} 注册了新账号`;
    case 'social_login':
      if (requires2fa) return `${name} 通过 ${formatProviderName(provider)} 登录校验成功（需进行两步验证）`;
      return `${name} 通过 ${formatProviderName(provider)} 登录了系统`;
    case 'social_link':
      return `${name} 绑定了 ${formatProviderName(provider)} 账号`;
    case 'social_unlink':
      return `${name} 解绑了 ${formatProviderName(provider)} 账号`;
    case 'app_create':
      return `${name} 注册了新客户端应用`;
    case 'app_delete':
      return `${name} 删除了客户端应用`;
    case 'update_social_config':
      return `${name} 更新了 ${formatProviderName(provider)} 登录配置`;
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
      return `${name} 解绑了用户 @${targetUsername} 的 ${formatProviderName(provider)} 社交账号`;
    case 'admin_unbind_email':
      return `${name} 解绑了用户 @${targetUsername} 的电子邮箱 ${email || ''}`;
    case 'admin_unbind_phone':
      return `${name} 解绑了用户 @${targetUsername} 的手机号码 ${phone || ''}`;
    case 'admin_delete_user':
      return `${name} 彻底删除了用户账号 @${deletedUsername || ''}`;
    case 'admin_reset_2fa':
      return `${name} 重置了用户 @${targetUsername} 的两步验证 (2FA)`;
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
    case 'session_browser_changed':
      return `${name} 的活动会话检测到浏览器变更（${browserFrom || '未知'} → ${browserTo || '未知'}），会话保持有效`;
    case 'revoke_other_sessions':
      return `${name} 强制下线了该账号的其他所有活动会话`;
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
      return `${name} 强制下线了用户 @${targetUsername} 的应用独立会话`;
    case 'revoke_app_sessions':
      return `${name} 下线了指定应用的全部独立设备会话`;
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
    default:
      return `${name} 进行了 [${actionTypeLabels[log.action] || log.action}] 操作`;
  }
}

export default function AdminLogsPage() {
  const router = useRouter();
  const [initialLogsResp] = useState<{ logs?: LogEntry[]; total?: number } | null>(() =>
    peekPrefetched<{ logs?: LogEntry[]; total?: number }>('/api/admin/logs?page=1&page_size=20'),
  );
  const [actionFilter, setActionFilter] = useState<string>('all');
  const [logs, setLogs] = useState<LogEntry[]>(() => initialLogsResp?.logs || []);
  const [loading, setLoading] = useState(() => !initialLogsResp);
  const [logsPage, setLogsPage] = useState(1);
  const [logsTotal, setLogsTotal] = useState(() => initialLogsResp?.total || 0);
  const [pageSize, setPageSize] = useState(20);
  
  const [selectedLog, setSelectedLog] = useState<LogEntry | null>(null);
  const [showDetailModal, setShowDetailModal] = useState(false);

  const fetchLogs = useCallback(async (action: string, page: number, size: number) => {
    try {
      const apiAction = action === 'all' ? '' : action;
      const params = new URLSearchParams();
      if (apiAction) params.set('action', apiAction);
      params.set('page', String(page));
      params.set('page_size', String(size));
      const url = `/api/admin/logs?${params.toString()}`;
      const res = await fetch(url, { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setLogs(data.logs || []);
        setLogsTotal(data.total || 0);
        setLogsPage(page);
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
    const timer = setTimeout(() => {
      setLoading(true);
      void fetchLogs(actionFilter, 1, pageSize);
    }, 0);
    return () => clearTimeout(timer);
  }, [actionFilter, pageSize, fetchLogs]);

  const handlePageChange = (page: number) => {
    setLoading(true);
    fetchLogs(actionFilter, page, pageSize);
  };

  const handlePageSizeChange = (size: number) => {
    setPageSize(size);
  };

  if (loading && logs.length === 0) {
    return (
      <TableSkeleton
        columns={5}
        rows={10}
        headerTitle="审计日志"
        headerSubtitle="系统操作记录与安全审计"
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Header Banner */}
      <PageHeadPortal>
        <div className="pb-1">
          <div className="flex flex-wrap items-center gap-2">
            <MobileBackButton />
            <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
              SOC 安全审计与溯源中枢
            </h1>
            <Badge variant="success">共 {logsTotal} 条审计事件</Badge>
          </div>
          <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
            实时监控并追溯全站多维度身份鉴权、异常风控拦截与凭证生命周期操作
          </p>
        </div>
      </PageHeadPortal>

      <ModulesPortal>
        <AdminActivityModule />
        <LinksModule
          title="相关操作"
          links={[
            { href: '/admin/users', icon: 'lucide:users', hue: 'accent', label: <span>管理<strong>用户</strong>与权限</span> },
            { href: '/admin/apps', icon: 'lucide:boxes', hue: 'accent', label: <span>管理<strong>应用</strong>注册</span> },
            { href: '/admin/settings', icon: 'lucide:settings', hue: 'accent', label: <span>调整<strong>系统设置</strong></span> },
          ]}
        />
        <InfoModule
          title="审计指引"
          items={[
            { icon: 'lucide:search-check', hue: 'accent', text: <span><strong>陌生归属地</strong>登录立即核实并改密</span> },
            { icon: 'lucide:file-down', hue: 'accent', text: <span>导出功能支持<strong>离线合规</strong>审计</span> },
            { icon: 'lucide:clock', hue: 'warn', text: <span>日志长期留存，可按<strong>时间/用户</strong>溯源</span> },
          ]}
        />
      </ModulesPortal>

      {/* Security Logs Filter Bar */}
      <Card padding="sm" className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[13px] font-medium text-[var(--ink-2)]">
            事件类型筛选:
          </span>
          <Select
            options={[
              { value: 'all', label: '所有安全事件' },
              ...Object.entries(actionTypeLabels).map(([key, label]) => ({
                value: key,
                label: label,
              })),
            ]}
            value={actionFilter}
            onChange={(val) => setActionFilter(val)}
            className="w-full sm:w-[210px]"
          />
          {actionFilter !== 'all' && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setActionFilter('all')}
            >
              重置筛选
            </Button>
          )}
        </div>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon={<Icon icon="lucide:refresh-cw" width={14} height={14} />}
          onClick={() => fetchLogs(actionFilter, logsPage, pageSize)}
          disabled={loading}
        >
          刷新
        </Button>
      </Card>

      {/* Logs Table (桌面端宽表 + 手机端微缝分段卡片，共用底部分页) */}
      {logs.length === 0 ? (
        <div className="m3-seg-card">
          <EmptyState size="md" title="没有匹配的日志记录" />
        </div>
      ) : (
        <>
          <Card padding="none" className="hidden overflow-hidden md:block">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[12px] font-medium text-[var(--ink-3)]">
                    <th className="px-4 py-3">时间</th>
                    <th className="px-4 py-3">操作用户</th>
                    <th className="px-4 py-3">操作类型</th>
                    <th className="px-4 py-3">操作描述</th>
                    <th className="px-4 py-3">IP 地址 / 地点</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {logs.map((log) => (
                    <tr
                      key={log.id}
                      onClick={() => {
                        setSelectedLog(log);
                        setShowDetailModal(true);
                      }}
                      className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <td className="tnum whitespace-nowrap px-4 py-3.5 align-middle font-mono text-[12px] text-[var(--ink-3)]">
                        {formatTime(log.created_at)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 align-middle">
                        <div className="flex items-center gap-2">
                          <Avatar
                            src={log.user?.avatar_url}
                            name={log.user?.display_name || log.user?.username || '用户'}
                            size="sm"
                          />
                          <span className="font-medium text-[var(--ink-1)]">
                            {log.user?.display_name || log.user?.username || '系统用户'}
                          </span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 align-middle">
                        <Badge variant={actionTypeBadge[log.action] || 'default'}>
                          {getActionLabel(log.action, log.metadata)}
                        </Badge>
                      </td>
                      <td className="min-w-[200px] px-4 py-3.5 align-middle text-[var(--ink-2)]">
                        {getActionDescription(log)}
                      </td>
                      <td className="px-4 py-3.5 align-middle">
                        <div className="tnum font-mono text-[12.5px] text-[var(--ink-1)]">
                          {log.ip_address || '—'}
                        </div>
                        {log.location && (
                          <div className="mt-0.5 text-[11.5px] text-[var(--ink-3)]">
                            {log.location}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="m3-seg-list md:hidden">
            {logs.map((log) => (
              <button
                key={log.id}
                type="button"
                onClick={() => {
                  setSelectedLog(log);
                  setShowDetailModal(true);
                }}
                className="m3-seg-item flex w-full cursor-pointer flex-col gap-2 px-4 py-3.5 text-left transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Avatar
                      src={log.user?.avatar_url}
                      name={log.user?.display_name || log.user?.username || '用户'}
                      size="sm"
                      className="!h-7 !w-7 shrink-0"
                    />
                    <span className="truncate text-[14px] font-medium text-[var(--ink-1)]">
                      {log.user?.display_name || log.user?.username || '系统用户'}
                    </span>
                  </div>
                  <Badge variant={actionTypeBadge[log.action] || 'default'}>
                    {getActionLabel(log.action, log.metadata)}
                  </Badge>
                </div>
                <div className="text-[13px] leading-snug text-[var(--ink-2)]">
                  {getActionDescription(log)}
                </div>
                <div className="tnum flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--ink-3)]">
                  <span className="truncate font-mono">
                    {log.ip_address || '—'}
                    {log.location ? ` · ${log.location}` : ''}
                  </span>
                  <span className="shrink-0 font-mono">{formatTime(log.created_at)}</span>
                </div>
              </button>
            ))}
          </div>

          {logsTotal > 0 && (
            <div className="m3-seg-card px-4 py-3">
              <Pagination
                page={logsPage}
                total={logsTotal}
                pageSize={pageSize}
                onPageChange={handlePageChange}
                onPageSizeChange={handlePageSizeChange}
                pageSizeOptions={[10, 20, 50]}
                loading={loading}
              />
            </div>
          )}
        </>
      )}

      {/* Log Details Modal */}
      <AuditLogDetailModal
        open={showDetailModal}
        onClose={() => {
          setShowDetailModal(false);
          setSelectedLog(null);
        }}
        log={selectedLog}
        badgeVariant={selectedLog ? actionTypeBadge[selectedLog.action] || 'default' : 'default'}
        description={selectedLog ? getActionDescription(selectedLog) : undefined}
      />
    </div>
  );
}
