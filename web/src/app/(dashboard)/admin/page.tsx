'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Avatar from '@/components/ui/Avatar';
import Badge from '@/components/ui/Badge';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import EmptyState from '@/components/ui/EmptyState';
import Toast from '@/components/ui/Toast';
import { Icon } from '@iconify/react';
import AdminDashboardSkeleton from '@/components/skeleton/AdminDashboardSkeleton';
import { formatProviderName } from '@/lib/utils';
import { AUDIT_ACTION_LABELS, formatAuditActionLabel } from '@/lib/audit-labels';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { LinksModule, AdminActivityModule } from '@/components/layout/modules';
import { peekPrefetched } from '@/lib/prefetch-pool';

interface StatsData {
  total_users: number;
  today_users: number;
  active_sessions: number;
  total_apps: number;
  recent_logs: {
    id: string;
    user_id: string;
    action: string;
    ip_address: string;
    metadata?: string;
    created_at: string;
    user?: {
      username: string;
      display_name: string;
      avatar_url: string;
    };
  }[];
}

const actionBadge: Record<string, 'default' | 'success' | 'warning' | 'error' | 'primary'> = {
  login: 'success',
  login_failed: 'error',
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
  admin_test_sms: 'default',
  admin_test_smtp: 'default',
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
  login_2fa_failed: 'error',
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
  miniapp_login: 'success',
  miniapp_auto_register: 'primary',
  bind_phone_miniapp: 'primary',
  update_app_miniapp_credentials: 'warning',
  app_unauthorize: 'warning',
  admin_unbind_passkey: 'error',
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
  const now = new Date();
  const diff = now.getTime() - d.getTime();

  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  return d.toLocaleDateString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getActionDescription(log: {
  user_id: string;
  action: string;
  metadata?: string;
  user?: {
    username: string;
    display_name: string;
  };
}) {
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
        if (meta.db_type || meta.type) type = meta.db_type || meta.type;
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
    case 'admin_test_smtp':
      return `${name} 发送了 SMTP 测试邮件`;
    case 'admin_test_sms':
      return `${name} 发送了短信通道测试`;
    case 'login_failed':
      return `${name} 登录验证失败`;
    case 'login_2fa_failed':
      return `${name} 两步验证失败`;
    default:
      return `${name} 进行了 [${AUDIT_ACTION_LABELS[log.action] || log.action}] 操作`;
  }
}

export default function AdminDashboardPage() {
  const router = useRouter();
  const [initialStats] = useState<StatsData | null>(() =>
    peekPrefetched<StatsData>('/api/admin/stats'),
  );
  const [stats, setStats] = useState<StatsData | null>(() => initialStats);
  const [loadedAt, setLoadedAt] = useState<Date | null>(() => (initialStats ? new Date() : null));
  const [loading, setLoading] = useState(() => !initialStats);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const fetchStats = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const res = await fetch('/api/admin/stats', { credentials: 'include' });
      if (res.status === 401) {
        router.replace('/login?redirect=%2Fadmin');
        return;
      }
      if (res.status === 403) {
        setToast({ message: '无权限访问管理控制台，正在返回首页', type: 'error' });
        router.replace('/home');
        return;
      }
      if (!res.ok) {
        if (manual) setToast({ message: '刷新控制面板数据失败', type: 'error' });
        return;
      }
      const data = (await res.json()) as StatsData;
      setStats(data);
      setLoadedAt(new Date());
    } catch {
      if (manual) setToast({ message: '网络异常，无法读取控制面板数据', type: 'error' });
    } finally {
      setLoading(false);
      if (manual) setRefreshing(false);
    }
  }, [router]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchStats(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchStats]);

  if (loading) {
    return <AdminDashboardSkeleton />;
  }

  return (
    <div className="flex flex-col gap-5">
      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}

      <ModulesPortal>
        <AdminActivityModule />
        <LinksModule
          title="接入与文档"
          links={[
            { href: '/api/docs/ai', icon: 'lucide:book-open', hue: 'accent', external: true, label: <span><strong>AI 接入文档</strong>（OIDC/小程序）</span> },
            { href: '/admin/apps', icon: 'lucide:layout-grid', hue: 'accent', label: <span>管理<strong>接入应用</strong></span> },
          ]}
        />
      </ModulesPortal>

      {/* Header Banner */}
      <PageHeadPortal>
        <div className="pb-1">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <MobileBackButton />
              <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
                控制面板
              </h1>
              {loadedAt && (
                <span className="tnum inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--ink-3)]">
                  <Icon icon="lucide:clock" width={12} height={12} />
                  更新于 {loadedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={refreshing}
              disabled={refreshing}
              icon={<Icon icon="lucide:refresh-cw" width={13} height={13} />}
              onClick={() => void fetchStats(true)}
            >
              刷新
            </Button>
          </div>
          <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">系统核心运行态势与管理控制中枢</p>
        </div>
      </PageHeadPortal>

      {/* 非对称 12 列态势栅格 */}
      <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2 @4xl:grid-cols-12">
        {/* 主指标：当前活动会话 */}
        <Card className="@lg:col-span-2 @4xl:col-span-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--ink-3)]">
                <Icon icon="lucide:radio" width={15} height={15} className="text-[var(--ok)]" />
                <span>当前活动会话</span>
              </div>
              <div className="tnum mt-2.5 font-mono text-[34px] font-bold leading-none tracking-[-0.03em] text-[var(--ink-1)]">
                {stats ? stats.active_sessions : 0}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-3)]">
                <Badge variant="success">实时在线</Badge>
                <span>多端设备会话已同步保持</span>
              </div>
            </div>
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--rad-sm)] bg-[var(--ok-soft)] text-[var(--ok)]">
              <Icon icon="lucide:monitor-smartphone" width={22} height={22} />
            </div>
          </div>
        </Card>

        {/* 副指标：总用户数 */}
        <Card className="@4xl:col-span-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[13px] font-medium text-[var(--ink-3)]">总用户数</div>
              <div className="tnum mt-2.5 font-mono text-[28px] font-semibold leading-none tracking-[-0.025em] text-[var(--ink-1)]">
                {stats ? stats.total_users : 0}
              </div>
              <div className="mt-3 text-[12px] text-[var(--ink-3)]">
                今日新增{' '}
                <strong className="tnum font-semibold text-[var(--accent)]">
                  +{stats ? stats.today_users : 0}
                </strong>
              </div>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-sm)] bg-[var(--accent-soft)] text-[var(--accent)]">
              <Icon icon="lucide:users" width={19} height={19} />
            </div>
          </div>
        </Card>

        {/* 副指标：接入应用数 */}
        <Card className="@4xl:col-span-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[13px] font-medium text-[var(--ink-3)]">接入应用数</div>
              <div className="tnum mt-2.5 font-mono text-[28px] font-semibold leading-none tracking-[-0.025em] text-[var(--ink-1)]">
                {stats ? stats.total_apps : 0}
              </div>
              <div className="mt-3 text-[12px] text-[var(--ink-3)]">OAuth / OIDC 客户端</div>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-sm)] bg-[var(--bg-sunken)] text-[var(--ink-2)]">
              <Icon icon="lucide:layout-grid" width={19} height={19} />
            </div>
          </div>
        </Card>
      </div>

      {/* 快捷指令台（Hairline 单层拼格，杜绝卡片套卡片） */}
      <Card>
        <div className="mb-3 text-[12px] font-medium tracking-[0.02em] text-[var(--ink-3)] uppercase">
          快捷指令台
        </div>
        <div className="grid grid-cols-1 gap-px overflow-hidden rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--border-hairline)] @lg:grid-cols-2 @4xl:grid-cols-4">
          {[
            { href: '/admin/apps', label: '注册新客户端', icon: 'lucide:plus-circle', desc: '添加 OAuth 应用' },
            { href: '/admin/users', label: '用户账号管理', icon: 'lucide:user-cog', desc: '查询与授权用户' },
            { href: '/admin/logs', label: '审计追溯日志', icon: 'lucide:shield-alert', desc: '查看全量安全记录' },
            { href: '/admin/settings', label: '系统安全策略', icon: 'lucide:sliders', desc: '2FA / OAuth / 限流' },
          ].map((action) => (
            <Link
              key={action.href}
              href={action.href}
              className="group flex items-center gap-3 bg-[var(--bg-surface)] px-4 py-3.5 transition-colors hover:bg-[var(--bg-hover)]"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--rad-sm)] bg-[var(--bg-sunken)] text-[var(--accent)] transition-colors group-hover:bg-[var(--accent-soft)]">
                <Icon icon={action.icon} width={17} height={17} />
              </div>
              <div className="min-w-0">
                <div className="truncate text-[13.5px] font-semibold text-[var(--ink-1)]">
                  {action.label}
                </div>
                <div className="truncate text-[11.5px] text-[var(--ink-3)]">{action.desc}</div>
              </div>
            </Link>
          ))}
        </div>
      </Card>

      {/* 实时安全动态流 */}
      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-6 py-4">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--ink-1)]">实时安全动态流</h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--ink-3)]">
              系统最近触发的用户登录、应用授权与安全敏感事件
            </p>
          </div>
          <Link
            href="/admin/logs"
            className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--accent)] hover:underline"
          >
            <span>查看全部审计日志</span>
            <Icon icon="lucide:arrow-right" width={14} height={14} />
          </Link>
        </div>

        {stats?.recent_logs && stats.recent_logs.length > 0 ? (
          <div className="divide-y divide-[var(--border-hairline)]">
            {stats.recent_logs.map((log) => (
              <div
                key={log.id}
                className="flex items-center justify-between gap-3 px-6 py-3.5 transition-colors hover:bg-[var(--bg-hover)]"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <Avatar
                    src={log.user?.avatar_url}
                    name={log.user?.display_name || log.user?.username || '用户'}
                    size="sm"
                  />
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <Badge variant={actionBadge[log.action] || 'default'}>
                      {formatAuditActionLabel(log.action, log.metadata)}
                    </Badge>
                    <span className="truncate text-[13px] text-[var(--ink-1)]">
                      {getActionDescription(log)}
                    </span>
                  </div>
                </div>

                <span className="tnum shrink-0 whitespace-nowrap font-mono text-[12px] text-[var(--ink-3)]">
                  {formatTime(log.created_at)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState size="sm" title="暂无安全日志记录" />
        )}
      </Card>
    </div>
  );
}
