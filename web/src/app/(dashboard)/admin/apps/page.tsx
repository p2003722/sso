'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { InfoModule, LinksModule } from '@/components/layout/modules';
import Toast from '@/components/ui/Toast';
import { useRouter } from 'next/navigation';
import Card from '@/components/ui/Card';
import Button from '@/components/ui/Button';
import Badge from '@/components/ui/Badge';
import Modal from '@/components/ui/Modal';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Pagination from '@/components/ui/Pagination';
import EmptyState from '@/components/ui/EmptyState';
import AppLogo from '@/components/ui/AppLogo';
import Switch from '@/components/ui/Switch';
import Input from '@/components/ui/Input';
import Spinner from '@/components/ui/Spinner';
import { AppCardsSkeleton, CompactTableSkeleton } from '@/components/skeleton/CardListSkeleton';
import Avatar from '@/components/ui/Avatar';
import AvatarCropper from '@/components/ui/AvatarCropper';
import AuditLogDetailModal from '@/components/audit/AuditLogDetailModal';
import { Icon } from '@iconify/react';
import { formatTime, formatProviderName } from '@/lib/utils';
import { AUDIT_ACTION_LABELS, formatAuditActionLabel, getAuditActionBadge } from '@/lib/audit-labels';
import { pageAfterDelete } from '@/lib/pagination';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/hooks/useAuth';
import SegmentedControl from '@/components/ui/SegmentedControl';
import { peekPrefetched } from '@/lib/prefetch-pool';

interface App {
  id: string;
  name: string;
  client_id: string;
  redirect_uris: string; // JSON array or comma-separated
  allowed_scopes: string; // JSON array or space-separated
  is_confidential: boolean;
  backchannel_logout_uri?: string;
  logo_url?: string;
  homepage_url?: string;
  force_https: boolean;
  is_lax_redirect: boolean;
  app_type?: string;
  allow_auto_register?: boolean;
  /** 应用级微信小程序 AppID（AppSecret 永不下发，仅在编辑弹窗内以掩码展示） */
  wechat_miniapp_app_id?: string;
  /** 应用级独立会话模式：portal / app / hybrid */
  session_mode?: 'portal' | 'app' | 'hybrid' | string;
  /** 单用户在该应用下的最大独立会话数（0 表示不限） */
  max_app_sessions_per_user?: number;
  /** 应用独立会话有效期（小时，0 表示沿用系统默认） */
  app_session_ttl_hours?: number;
  /** 优先在 preferred_username / username / login 中返回可读自定义用户名（默认 false 返回不可变 UUID） */
  prefer_custom_username?: boolean;
  created_at: string;
}

interface AuthorizedUser {
  consent_id: string;
  user_id: string;
  username: string;
  display_name: string;
  email: string;
  phone: string;
  avatar_url: string | null;
  granted_scopes: string;
  authorized_at: string;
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
        if (meta.db_type || meta.type) type = meta.db_type || meta.type;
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

function formatDate(iso: string) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('zh-CN');
}

function formatPreciseTime(iso: string) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function renderAppTypeBadge(appType?: string) {
  const t = (appType || 'universal').toLowerCase();
  if (t === 'miniapp') {
    return (
      <Badge variant="success" dot={false} className="gap-1">
        <Icon icon="lucide:boxes" width={12} height={12} />
        微信小程序
      </Badge>
    );
  }
  if (t === 'spa' || t === 'native') {
    return (
      <Badge variant="primary" dot={false} className="gap-1">
        <Icon icon="lucide:smartphone" width={12} height={12} />
        {t === 'spa' ? '单页应用 (SPA)' : '原生移动应用'}
      </Badge>
    );
  }
  if (t === 'web') {
    return (
      <Badge variant="default" dot={false} className="gap-1">
        <Icon icon="lucide:globe" width={12} height={12} />
        Web 应用
      </Badge>
    );
  }
  return (
    <Badge variant="primary" dot={false} className="gap-1">
      <Icon icon="lucide:layers" width={12} height={12} />
      通用全能应用
    </Badge>
  );
}

function renderSessionModeBadge(mode?: string, maxSessions?: number) {
  const m = (mode || 'portal').toLowerCase();
  if (m === 'app') {
    const quota = maxSessions === 0 ? '不限' : `≤${maxSessions ?? 5}`;
    return (
      <Badge variant="success" dot={false} className="gap-1 tnum">
        <Icon icon="lucide:smartphone" width={11} height={11} />
        独立应用会话 ({quota})
      </Badge>
    );
  }
  if (m === 'hybrid') {
    const quota = maxSessions === 0 ? '不限' : `≤${maxSessions ?? 5}`;
    return (
      <Badge variant="warning" dot={false} className="gap-1 tnum">
        <Icon icon="lucide:git-branch" width={11} height={11} />
        混合会话模式 ({quota})
      </Badge>
    );
  }
  return (
    <Badge variant="default" dot={false} className="gap-1">
      <Icon icon="lucide:globe" width={11} height={11} />
      共享门户会话
    </Badge>
  );
}

const isSuperAdminAccount = (u?: { username?: string; email?: string; is_super_admin?: boolean } | null) =>
  Boolean(u && (u.username === 'admin' || u.email === 'admin@sso.local' || u.is_super_admin));

export default function AdminAppsPage() {
  const router = useRouter();
  const { user: currentUser } = useAuth();
  const isSuperAdmin = isSuperAdminAccount(currentUser);
  const [initialAppsResp] = useState<{ applications?: App[] } | null>(() =>
    peekPrefetched<{ applications?: App[] }>('/api/admin/apps'),
  );
  const [apps, setApps] = useState<App[]>(() => initialAppsResp?.applications || []);
  const [loading, setLoading] = useState(() => !initialAppsResp);
  const [showModal, setShowModal] = useState(false);
  const [newApp, setNewApp] = useState({
    name: '',
    redirect_uris: '',
    is_confidential: true,
    allowed_scopes: ['openid', 'profile', 'email'],
    backchannel_logout_uri: '',
    logo_url: '',
    homepage_url: '',
    force_https: false,
    is_lax_redirect: false,
    app_type: 'universal',
    allow_auto_register: false,
    wechat_miniapp_app_id: '',
    wechat_miniapp_app_secret: '',
    session_mode: 'portal' as 'portal' | 'app' | 'hybrid',
    max_app_sessions_per_user: 5,
    app_session_ttl_hours: 0,
    prefer_custom_username: false,
  });
  const [editingApp, setEditingApp] = useState<{
    id: string;
    name: string;
    redirect_uris: string;
    allowed_scopes: string[];
    backchannel_logout_uri: string;
    logo_url?: string;
    homepage_url?: string;
    force_https: boolean;
    is_lax_redirect: boolean;
    app_type?: string;
    allow_auto_register?: boolean;
    is_confidential: boolean;
    session_mode: 'portal' | 'app' | 'hybrid';
    max_app_sessions_per_user: number;
    app_session_ttl_hours: number;
    prefer_custom_username: boolean;
  } | null>(null);
  const [createdResult, setCreatedResult] = useState<{ client_id: string; client_secret: string } | null>(null);
  const [creatingApp, setCreatingApp] = useState(false);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [deletingApp, setDeletingApp] = useState(false);
  const [logsLoadedForAppId, setLogsLoadedForAppId] = useState<string | null>(null);

  // 微信小程序凭据列表（编辑弹窗内独立管理；一个应用可挂多个小程序，
  // 请求到达时以微信客户端 Referer 中的 appid 匹配条目；AppSecret 永不下发明文，只显示掩码）
  const [miniappItems, setMiniappItems] = useState<
    { id: string; wxAppId: string; remark: string; appSecret: string; masked: string }[]
  >([]);
  const [miniappMeta, setMiniappMeta] = useState<{
    globalFallback: boolean;
    loading: boolean;
    saving: boolean;
  }>({ globalFallback: false, loading: false, saving: false });

  // App details modal states
  const [dashboardApp, setDashboardApp] = useState<App | null>(null);
  const [activeTab, setActiveTab] = useState<'users' | 'logs'>('users');
  const [authorizedUsers, setAuthorizedUsers] = useState<AuthorizedUser[]>([]);
  const [appLogs, setAppLogs] = useState<LogEntry[]>([]);
  const [appLogsTotal, setAppLogsTotal] = useState(0);
  const [loadingModalData, setLoadingModalData] = useState(false);
  
  // Sub-modal states
  const [selectedUser, setSelectedUser] = useState<AuthorizedUser | null>(null);
  const [selectedLog, setSelectedLog] = useState<LogEntry | null>(null);

  // Pagination & Search states
  const [searchQuery, setSearchQuery] = useState('');
  const [appsPage, setAppsPage] = useState(1);
  const [appsPageSize, setAppsPageSize] = useState(5);

  const [usersPage, setUsersPage] = useState(1);
  const usersPageSize = 5;

  const [logsPage, setLogsPage] = useState(1);
  const logsPageSize = 5;

  const [userLogsPage, setUserLogsPage] = useState(1);
  const [selectedUserLogs, setSelectedUserLogs] = useState<LogEntry[]>([]);
  const [selectedUserLogsTotal, setSelectedUserLogsTotal] = useState(0);
  const [loadedUserLogsKey, setLoadedUserLogsKey] = useState('');
  const userLogsPageSize = 5;
  const activeUserLogsKey =
    selectedUser && dashboardApp
      ? `${dashboardApp.id}:${selectedUser.user_id}:${userLogsPage}`
      : '';
  const selectedUserLogsLoading =
    Boolean(activeUserLogsKey) && loadedUserLogsKey !== activeUserLogsKey;

  useEffect(() => {
    if (!activeUserLogsKey || !selectedUser || !dashboardApp) {
      return;
    }
    const reqKey = activeUserLogsKey;
    const ctrl = new AbortController();
    fetch(
      `/api/admin/apps/${dashboardApp.id}/logs?user_id=${encodeURIComponent(selectedUser.user_id)}&page=${userLogsPage}&page_size=${userLogsPageSize}`,
      { credentials: 'include', signal: ctrl.signal },
    )
      .then(async (res) => {
        if (!res.ok) {
          if (!ctrl.signal.aborted) {
            setSelectedUserLogs([]);
            setSelectedUserLogsTotal(0);
            setLoadedUserLogsKey(reqKey);
          }
          return;
        }
        const data = await res.json();
        if (!ctrl.signal.aborted) {
          setSelectedUserLogs(Array.isArray(data.logs) ? data.logs : []);
          setSelectedUserLogsTotal(typeof data.total === 'number' ? data.total : 0);
          setLoadedUserLogsKey(reqKey);
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) {
          setSelectedUserLogs([]);
          setSelectedUserLogsTotal(0);
          setLoadedUserLogsKey(reqKey);
        }
      });
    return () => ctrl.abort();
  }, [activeUserLogsKey, selectedUser, dashboardApp, userLogsPage]);

  // Cropper & Logo upload states
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showCropModal, setShowCropModal] = useState(false);
  const [cropImageSrc, setCropImageSrc] = useState('');
  const [uploadTarget, setUploadTarget] = useState<'new' | 'edit' | 'list'>('new');
  const [listAppIdForLogo, setListAppIdForLogo] = useState<string | null>(null);
  const [uploadingLogo, setUploadingLogo] = useState(false);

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

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
  };

  
  const copyToClipboard = async (text: string, label: string) => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        showToast(`${label}已复制`, 'success');
        return;
      }
    } catch {
      // 继续尝试传统降级复制
    }
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (ok) {
        showToast(`${label}已复制`, 'success');
        return;
      }
    } catch {
      // 忽略异常
    }
    showToast('复制失败，请手动复制', 'error');
  };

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

  const fetchApps = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/apps', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setApps(data.applications || []);
      } else if (res.status === 401) {
        return;
      } else if (res.status === 403) {
        showToast('无权限访问应用管理', 'error');
        router.replace('/home');
      } else {
        showToast('加载应用列表失败，请稍后重试', 'error');
      }
    } catch {
      // error handled silently
    } finally {
      setLoading(false);
    }
  }, [router]);

  const fetchAuthorizedUsers = async (appId: string) => {
    setLoadingModalData(true);
    try {
      const res = await fetch(`/api/admin/apps/${appId}/authorized-users`, { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setAuthorizedUsers(data || []);
      }
    } catch {
      // silently handle
    } finally {
      setLoadingModalData(false);
    }
  };

  const fetchAppLogs = async (appId: string, page: number = 1) => {
    setLoadingModalData(true);
    try {
      const res = await fetch(`/api/admin/apps/${appId}/logs?page=${page}&page_size=${logsPageSize}`, { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setAppLogs(data.logs || []);
        setAppLogsTotal(data.total || 0);
        setLogsPage(page);
        setLogsLoadedForAppId(appId);
      }
    } catch {
      // silently handle
    } finally {
      setLoadingModalData(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchApps();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchApps]);

  useEffect(() => {
    const onPullRefresh = (event: Event) => {
      event.preventDefault();
      const done = (event as CustomEvent<{ done?: () => void }>).detail?.done;
      void fetchApps().finally(() => done?.());
    };
    window.addEventListener('sso:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('sso:pull-refresh', onPullRefresh);
  }, [fetchApps]);

  useEffect(() => {
    if (!dashboardApp) return;
    const timer = setTimeout(() => {
      if (activeTab === 'users') {
        void fetchAuthorizedUsers(dashboardApp.id);
      } else {
        void fetchAppLogs(dashboardApp.id, 1);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [dashboardApp, activeTab]);

  // 切换应用详情或页签时重置子分页页码
  const dashboardKey = `${dashboardApp?.id ?? ''}:${activeTab}`;
  const [prevDashboardKey, setPrevDashboardKey] = useState(dashboardKey);
  if (dashboardKey !== prevDashboardKey) {
    setPrevDashboardKey(dashboardKey);
    setUsersPage(1);
    setLogsPage(1);
  }

  const [prevSelectedUser, setPrevSelectedUser] = useState(selectedUser);
  if (selectedUser !== prevSelectedUser) {
    setPrevSelectedUser(selectedUser);
    setUserLogsPage(1);
  }

  // Logo crop handlers
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const file = e.target.files[0];
      if (file.size > 2 * 1024 * 1024) {
        showToast('图片大小不能超过 2MB', 'error');
        return;
      }
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        setCropImageSrc(reader.result?.toString() || '');
        if (uploadTarget === 'list') {
          setShowCropModal(true);
        }
      });
      reader.readAsDataURL(file);
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleCropComplete = async (croppedBlob: Blob) => {
    setUploadingLogo(true);
    setShowCropModal(false);
    setCropImageSrc('');
    
    try {
      const formData = new FormData();
      formData.append('logo', croppedBlob, 'app_logo.png');
      
      const res = await fetch('/api/admin/apps/upload-logo', {
        method: 'POST',
        credentials: 'include',
        body: formData,
      });
      
      if (res.ok) {
        const data = await res.json();
        const uploadedUrl = data.logo_url;
        if (uploadTarget === 'new') {
          setNewApp(prev => ({ ...prev, logo_url: uploadedUrl }));
        } else if (uploadTarget === 'edit' && editingApp) {
          setEditingApp(prev => prev ? { ...prev, logo_url: uploadedUrl } : prev);
        } else if (uploadTarget === 'list' && listAppIdForLogo) {
          await handleUpdateListAppLogo(listAppIdForLogo, uploadedUrl);
          return;
        }
        showToast('图片上传成功', 'success');
      } else {
        showToast('图片上传失败', 'error');
      }
    } catch {
      showToast('图片上传失败', 'error');
    } finally {
      setUploadingLogo(false);
    }
  };

  useEffect(() => {
    if (!selectedUser || !dashboardApp) return;
    if (logsLoadedForAppId === dashboardApp.id) return;
    const timer = setTimeout(() => {
      void fetchAppLogs(dashboardApp.id, 1);
    }, 0);
    return () => clearTimeout(timer);
  }, [selectedUser, dashboardApp, logsLoadedForAppId]);

  const handleUpdateListAppLogo = async (appId: string, newLogoUrl: string) => {
    const targetApp = apps.find(a => a.id === appId);
    if (!targetApp) return;

    try {
      const res = await fetch(`/api/admin/apps/${appId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: targetApp.name,
          redirect_uris: getUrisArray(targetApp.redirect_uris),
          allowed_scopes: getScopesDisplay(targetApp.allowed_scopes),
          backchannel_logout_uri: targetApp.backchannel_logout_uri || '',
          logo_url: newLogoUrl,
          homepage_url: targetApp.homepage_url || '',
          force_https: targetApp.force_https,
          is_lax_redirect: targetApp.is_lax_redirect,
          is_confidential: targetApp.is_confidential ?? true,
          allow_auto_register: targetApp.allow_auto_register ?? false,
          app_type: targetApp.app_type || 'universal',
          session_mode: targetApp.session_mode || 'portal',
          max_app_sessions_per_user: typeof targetApp.max_app_sessions_per_user === 'number' ? targetApp.max_app_sessions_per_user : 5,
          app_session_ttl_hours: typeof targetApp.app_session_ttl_hours === 'number' ? targetApp.app_session_ttl_hours : 0,
        }),
      });

      if (res.ok) {
        const updated = await res.json();
        setApps(prev => prev.map(a => a.id === updated.id ? updated : a));
        if (dashboardApp && dashboardApp.id === updated.id) {
          setDashboardApp(updated);
        }
      } else {
        showToast('更新图标失败', 'error');
      }
    } catch {
      showToast('更新图标失败', 'error');
    }
  };

  const triggerListLogoUpload = (appId: string) => {
    setUploadTarget('list');
    setListAppIdForLogo(appId);
    fileInputRef.current?.click();
  };

  const handleCreateApp = async () => {
    if (creatingApp) return;
    if (!newApp.name.trim() || !newApp.redirect_uris.trim()) {
      showToast('请填写完整的应用名称和回调地址', 'error');
      return;
    }
    if (newApp.allowed_scopes.length === 0) {
      showToast('请至少选择一个授权范围 (Scope)', 'error');
      return;
    }

    const uris = newApp.redirect_uris.split(',').map((u) => u.trim()).filter((u) => u);

    setCreatingApp(true);
    try {
      const res = await fetch('/api/admin/apps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: newApp.name.trim(),
          redirect_uris: uris,
          allowed_scopes: newApp.allowed_scopes,
          is_confidential: newApp.is_confidential,
          backchannel_logout_uri: newApp.backchannel_logout_uri,
          logo_url: newApp.logo_url,
          homepage_url: newApp.homepage_url,
          force_https: newApp.force_https,
          is_lax_redirect: newApp.is_lax_redirect,
          app_type: newApp.app_type,
          allow_auto_register: newApp.allow_auto_register,
          session_mode: newApp.session_mode,
          max_app_sessions_per_user: Math.max(0, Number(newApp.max_app_sessions_per_user) || 0),
          app_session_ttl_hours: Math.max(0, Number(newApp.app_session_ttl_hours) || 0),
          prefer_custom_username: newApp.prefer_custom_username,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        setCreatedResult({
          client_id: data.application?.client_id || '',
          client_secret: data.client_secret || '',
        });

        // 小程序凭据走独立端点：AppSecret 需要加密存储，且不与 client_secret 混在一次响应里
        const wxAppId = newApp.wechat_miniapp_app_id.trim();
        const wxAppSecret = newApp.wechat_miniapp_app_secret.trim();
        if (wxAppId || wxAppSecret) {
          const createdId = data.application?.id as string | undefined;
          if (createdId) {
            try {
              await api.put(`/admin/apps/${createdId}/miniapp-credentials`, {
                items: [{ id: '', wx_app_id: wxAppId, remark: '', app_secret: wxAppSecret }],
              });
            } catch (err) {
              showToast(
                err instanceof ApiError
                  ? err.message
                  : '应用已创建，但微信小程序凭据保存失败，请在编辑应用里重试',
                'error',
              );
            }
          }
        }

        setNewApp({
          name: '',
          redirect_uris: '',
          is_confidential: true,
          allowed_scopes: ['openid', 'profile', 'email'],
          backchannel_logout_uri: '',
          logo_url: '',
          homepage_url: '',
          force_https: false,
          is_lax_redirect: false,
          app_type: 'universal',
          allow_auto_register: false,
          wechat_miniapp_app_id: '',
          wechat_miniapp_app_secret: '',
          session_mode: 'portal',
          max_app_sessions_per_user: 5,
          app_session_ttl_hours: 0,
          prefer_custom_username: false,
        });
        void fetchApps();
        showToast('应用创建成功！', 'success');
      } else {
        const data = await res.json();
        showToast(data.error || '创建应用失败', 'error');
      }
    } catch {
      showToast('创建应用失败', 'error');
    } finally {
      setCreatingApp(false);
    }
  };

  // 打开编辑弹窗时加载该应用的小程序凭据列表（只返回掩码）
  const editingAppId = editingApp?.id;
  const [prevEditingAppId, setPrevEditingAppId] = useState(editingAppId);
  if (editingAppId !== prevEditingAppId) {
    setPrevEditingAppId(editingAppId);
    if (!editingAppId) {
      setMiniappItems([]);
      setMiniappMeta({ globalFallback: false, loading: false, saving: false });
    } else {
      setMiniappMeta((prev) => ({ ...prev, loading: true }));
    }
  }

  useEffect(() => {
    const appId = editingAppId;
    if (!appId) {
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const data = await api.get<{
          items: { id: string; wx_app_id: string; remark: string; app_secret_masked: string }[];
          global_fallback: boolean;
        }>(`/admin/apps/${appId}/miniapp-credentials`);
        if (cancelled) return;
        setMiniappItems(
          (data.items || []).map((it) => ({
            id: it.id,
            wxAppId: it.wx_app_id,
            remark: it.remark || '',
            appSecret: '',
            masked: it.app_secret_masked || '',
          })),
        );
        setMiniappMeta({
          globalFallback: Boolean(data.global_fallback),
          loading: false,
          saving: false,
        });
      } catch {
        if (!cancelled) setMiniappMeta((prev) => ({ ...prev, loading: false }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [editingAppId]);

  // 保存小程序列表：每行 Secret 留空表示不修改原密文；无 id 的行为新建（Secret 必填）
  const handleSaveMiniappCredentials = async () => {
    if (!editingApp?.id) return;
    setMiniappMeta((prev) => ({ ...prev, saving: true }));
    try {
      const data = await api.put<{
        items: { id: string; wx_app_id: string; remark: string; app_secret_masked: string }[];
      }>(`/admin/apps/${editingApp.id}/miniapp-credentials`, {
        items: miniappItems.map((it) => ({
          id: it.id,
          wx_app_id: it.wxAppId.trim(),
          remark: it.remark.trim(),
          app_secret: it.appSecret.trim(),
        })),
      });
      setMiniappItems(
        (data.items || []).map((it) => ({
          id: it.id,
          wxAppId: it.wx_app_id,
          remark: it.remark || '',
          appSecret: '',
          masked: it.app_secret_masked || '',
        })),
      );
      showToast('微信小程序凭据已保存', 'success');
      void fetchApps();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : '保存小程序凭据失败', 'error');
    } finally {
      setMiniappMeta((prev) => ({ ...prev, saving: false }));
    }
  };

  const handleUpdateApp = async () => {
    if (!editingApp || updatingApp) return;
    if (!editingApp.name.trim() || !editingApp.redirect_uris.trim()) {
      showToast('请填写完整的应用名称和回调地址', 'error');
      return;
    }
    if (editingApp.allowed_scopes.length === 0) {
      showToast('请至少选择一个授权范围 (Scope)', 'error');
      return;
    }

    const uris = editingApp.redirect_uris.split(',').map((u) => u.trim()).filter((u) => u);

    setUpdatingApp(true);
    try {
      const res = await fetch(`/api/admin/apps/${editingApp.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: editingApp.name.trim(),
          redirect_uris: uris,
          allowed_scopes: editingApp.allowed_scopes,
          backchannel_logout_uri: editingApp.backchannel_logout_uri,
          logo_url: editingApp.logo_url || '',
          homepage_url: editingApp.homepage_url || '',
          force_https: editingApp.force_https,
          is_lax_redirect: editingApp.is_lax_redirect,
          app_type: editingApp.app_type || 'universal',
          allow_auto_register: editingApp.allow_auto_register ?? false,
          is_confidential: editingApp.is_confidential ?? true,
          session_mode: editingApp.session_mode,
          max_app_sessions_per_user: Math.max(0, Number(editingApp.max_app_sessions_per_user) || 0),
          app_session_ttl_hours: Math.max(0, Number(editingApp.app_session_ttl_hours) || 0),
          prefer_custom_username: editingApp.prefer_custom_username,
        }),
      });

      if (res.ok) {
        const updated = await res.json();
        setApps(prev => prev.map(a => a.id === updated.id ? updated : a));
        if (dashboardApp && dashboardApp.id === updated.id) {
          setDashboardApp(updated);
        }
        setEditingApp(null);
        showToast('应用更新成功！', 'success');
      } else {
        const data = await res.json();
        showToast(data.error || '更新应用失败', 'error');
      }
    } catch {
      showToast('更新应用失败', 'error');
    } finally {
      setUpdatingApp(false);
    }
  };

  const handleDeleteApp = async (e: React.MouseEvent, app: App) => {
    e.stopPropagation();
    if (deletingApp) return;
    showConfirm(
      '删除应用',
      `确定要删除应用「${app.name}」吗？此操作无法撤销，并会导致关联授权与客户端凭据失效。`,
      async () => {
        setDeletingApp(true);
        try {
          const res = await fetch(`/api/admin/apps/${app.id}`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (res.ok) {
            const nextApps = apps.filter((item) => item.id !== app.id);
            setApps(nextApps);
            setAppsPage((prev) => pageAfterDelete(nextApps.length, prev, appsPageSize));
            showToast(`已删除应用「${app.name}」`, 'success');
            if (dashboardApp && dashboardApp.id === app.id) {
              setDashboardApp(null);
            }
          } else {
            const data = await res.json();
            showToast(data.error || '删除应用失败', 'error');
          }
        } catch {
          showToast('删除应用失败', 'error');
        } finally {
          setDeletingApp(false);
        }
      }
    );
  };

  const handleRevokeConsent = async (consentId: string, userDisplayName: string) => {
    if (isSuperAdminAccount(selectedUser) && !isSuperAdmin) {
      showToast('无权撤销超级管理员的应用授权', 'error');
      return;
    }
    showConfirm(
      '撤销用户授权',
      `确定要取消用户 [${userDisplayName}] 对本应用的授权吗？撤销后，该用户下次访问此应用时将重新弹出授权页面。`,
      async () => {
        try {
          const res = await fetch(`/api/admin/consents/${consentId}`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (res.ok) {
            setAuthorizedUsers(prev => prev.filter(u => u.consent_id !== consentId));
            setSelectedUser(null);
            showToast('取消用户授权成功', 'success');
          } else {
            const data = await res.json();
            showToast(data.error || '操作失败', 'error');
          }
        } catch {
          showToast('操作失败，请重试', 'error');
        }
      }
    );
  };

  const getUrisDisplay = (urisStr: string) => {
    try {
      const parsed = JSON.parse(urisStr);
      if (Array.isArray(parsed)) return parsed.join(', ');
      return urisStr;
    } catch {
      return urisStr;
    }
  };

  const getUrisArray = (urisStr: string): string[] => {
    try {
      const parsed = JSON.parse(urisStr);
      if (Array.isArray(parsed)) return parsed;
      return [urisStr];
    } catch {
      if (urisStr) return urisStr.split(',').map(s => s.trim()).filter(Boolean);
      return [];
    }
  };

  const getScopesDisplay = (scopesStr: string): string[] => {
    try {
      const parsed = JSON.parse(scopesStr);
      if (Array.isArray(parsed)) return parsed.map((s) => String(s).trim()).filter(Boolean);
      return scopesStr ? [scopesStr.trim()].filter(Boolean) : [];
    } catch {
      if (scopesStr) return scopesStr.split(',').map((s) => s.trim()).filter(Boolean);
      return [];
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-5">
        <AppCardsSkeleton rows={4} />
      </div>
    );
  }

  // Search & Card Pagination math
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredApps = normalizedQuery
    ? apps.filter(
        (app) =>
          app.name.toLowerCase().includes(normalizedQuery) ||
          app.client_id.toLowerCase().includes(normalizedQuery) ||
          (app.homepage_url || '').toLowerCase().includes(normalizedQuery),
      )
    : apps;
  const paginatedApps = filteredApps.slice((appsPage - 1) * appsPageSize, appsPage * appsPageSize);

  // Users Tab Pagination math
  const paginatedUsers = authorizedUsers.slice((usersPage - 1) * usersPageSize, usersPage * usersPageSize);

  // App Logs Tab Pagination math
  const paginatedLogs = appLogs;

  // User details logs list filtering & pagination math (已改为后端独立按 user_id 查询分页)
  const effectiveSelectedUserLogs =
    activeUserLogsKey && loadedUserLogsKey === activeUserLogsKey ? selectedUserLogs : [];
  const effectiveSelectedUserLogsTotal =
    activeUserLogsKey && loadedUserLogsKey === activeUserLogsKey ? selectedUserLogsTotal : 0;
  const userFilteredLogs = effectiveSelectedUserLogs;
  const paginatedUserLogs = effectiveSelectedUserLogs;

  return (
    <div className="flex flex-col gap-5">
      {/* Header Banner */}
      <PageHeadPortal>
        <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <MobileBackButton href="/admin" />
              <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
                应用生态管理
              </h1>
              <Badge variant="success">{apps.length} 个已注册应用</Badge>
            </div>
            <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
              管理 OAuth 2.0 / OIDC 客户端接入与权限授权策略
            </p>
          </div>
          <Button
            type="button"
            variant="primary"
            icon={<Icon icon="lucide:plus" width={16} height={16} />}
            onClick={() => {
              setCreatedResult(null);
              setShowModal(true);
            }}
          >
            注册新应用
          </Button>
        </div>
      </PageHeadPortal>

      <ModulesPortal>
        <InfoModule
          title="接入指引"
          items={[
            { icon: 'lucide:shield-check', hue: 'accent', text: <span>回调域名须<strong>白名单</strong>，防开放重定向</span> },
            { icon: 'lucide:key-round', hue: 'accent', text: <span>client_secret <strong>仅示一次</strong>，立即加密存储</span> },
            { icon: 'lucide:file-check', hue: 'accent', text: <span>JWKS 公钥本地验签，token <strong>aud 绑定</strong></span> },
          ]}
        />
        <LinksModule
          title="相关操作"
          links={[
            { href: '/admin/logs', icon: 'lucide:scroll-text', hue: 'accent', label: <span>查应用<strong>审计日志</strong></span> },
            { href: '/admin/settings', icon: 'lucide:settings', hue: 'accent', label: <span>令牌有效期与<strong>系统设置</strong></span> },
          ]}
        />
      </ModulesPortal>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="w-full max-w-[340px]">
          <Input
            placeholder="搜索应用名称、Client ID 或主页…"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setAppsPage(1);
            }}
            icon="lucide:search"
          />
        </div>
        {searchQuery.trim() && (
          <div className="flex items-center gap-2 text-[12.5px] text-[var(--ink-3)]">
            <span>匹配 {filteredApps.length} / {apps.length} 个应用</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearchQuery('');
                setAppsPage(1);
              }}
            >
              清空筛选
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3">
        {paginatedApps.map((app) => (
          <Card
            key={app.id}
            padding="sm"
            className="p-5 transition-colors hover:border-[var(--border-strong)]"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex min-w-0 flex-1 items-start gap-4">
                {/* Logo */}
                <button
                  type="button"
                  aria-label={`上传 ${app.name} 应用图标`}
                  disabled={uploadingLogo}
                  className="relative h-[52px] w-[52px] shrink-0 cursor-pointer overflow-hidden rounded-[var(--rad-sm)] border-0 bg-transparent p-0 transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-70"
                  onClick={() => {
                    if (!uploadingLogo) triggerListLogoUpload(app.id);
                  }}
                  title="点击上传应用图标"
                >
                  <AppLogo src={app.logo_url} name={app.name} size="lg" />

                  {uploadingLogo && uploadTarget === 'list' && listAppIdForLogo === app.id && (
                    <div className="absolute inset-0 grid place-items-center bg-[var(--scrim)]">
                      <Spinner size="sm" className="!border-white/30 !border-t-white" />
                    </div>
                  )}
                </button>

                <div className="min-w-0 flex-1">
                  <div className="mb-1.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDashboardApp(app);
                        setActiveTab('users');
                      }}
                      className="cursor-pointer border-0 bg-transparent p-0 text-left text-[16px] font-semibold text-[var(--ink-1)] transition-colors hover:text-[var(--accent)]"
                    >
                      {app.name}
                    </button>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {renderAppTypeBadge(app.app_type)}
                      {renderSessionModeBadge(app.session_mode, app.max_app_sessions_per_user)}
                      <Badge variant="success">活跃</Badge>
                      {app.force_https && <Badge variant="primary">强制 HTTPS</Badge>}
                      {app.is_lax_redirect && <Badge variant="warning">宽松回调</Badge>}
                      {app.allow_auto_register && <Badge variant="success">微信无感</Badge>}
                      {app.wechat_miniapp_app_id && <Badge variant="primary">小程序已配置</Badge>}
                    </div>
                  </div>

                  <div className="mb-1.5 flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px] text-[var(--ink-3)]">
                    <span className="inline-flex items-center gap-1.5">
                      <strong className="font-medium text-[var(--ink-2)]">Client ID:</strong>
                      <code className="tnum rounded-[var(--rad-xs)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--ink-1)]">
                        {app.client_id}
                      </code>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          copyToClipboard(app.client_id, 'Client ID');
                        }}
                        title="复制 Client ID"
                        className="inline-flex cursor-pointer items-center rounded-[var(--rad-xs)] border-0 bg-transparent p-1 text-[var(--ink-3)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
                      >
                        <Icon icon="lucide:copy" width={13} height={13} />
                      </button>
                    </span>
                    <span className="tnum">创建于 {formatDate(app.created_at)}</span>
                  </div>

                  <div className="mb-1.5 text-[12px] text-[var(--ink-3)]">
                    <strong className="font-medium text-[var(--ink-2)]">回调地址:</strong>{' '}
                    <code className="break-all font-mono text-[11.5px] text-[var(--ink-2)]">
                      {getUrisDisplay(app.redirect_uris)}
                    </code>
                  </div>

                  {app.backchannel_logout_uri && (
                    <div className="mb-1.5 text-[12px] text-[var(--ink-3)]">
                      <strong className="font-medium text-[var(--ink-2)]">单点登出地址:</strong>{' '}
                      <code className="break-all font-mono text-[11.5px] text-[var(--ink-2)]">
                        {app.backchannel_logout_uri}
                      </code>
                    </div>
                  )}

                  {/* Scopes Display */}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-[11.5px] font-medium text-[var(--ink-3)]">权限范围:</span>
                    {getScopesDisplay(app.allowed_scopes).map((scope) => (
                      <span
                        key={scope}
                        className="rounded-[var(--rad-xs)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-2)]"
                      >
                        {scope}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDashboardApp(app);
                    setActiveTab('users');
                  }}
                >
                  详情
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setEditingApp({
                      id: app.id,
                      name: app.name,
                      redirect_uris: getUrisDisplay(app.redirect_uris),
                      allowed_scopes: getScopesDisplay(app.allowed_scopes),
                      backchannel_logout_uri: app.backchannel_logout_uri || '',
                      logo_url: app.logo_url,
                      homepage_url: app.homepage_url || '',
                      force_https: app.force_https,
                      is_lax_redirect: app.is_lax_redirect,
                      app_type: app.app_type || 'universal',
                      allow_auto_register: app.allow_auto_register ?? false,
                      is_confidential: app.is_confidential ?? true,
                      session_mode: (app.session_mode === 'app' || app.session_mode === 'hybrid' ? app.session_mode : 'portal'),
                      max_app_sessions_per_user: typeof app.max_app_sessions_per_user === 'number' ? app.max_app_sessions_per_user : 5,
                      app_session_ttl_hours: typeof app.app_session_ttl_hours === 'number' ? app.app_session_ttl_hours : 0,
                      prefer_custom_username: Boolean(app.prefer_custom_username),
                    })
                  }
                >
                  编辑
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={(e) => handleDeleteApp(e, app)}
                  disabled={deletingApp}
                  className="text-[var(--err)] hover:bg-[var(--err-soft)] hover:text-[var(--err)]"
                >
                  删除
                </Button>
              </div>
            </div>
          </Card>
        ))}

        {filteredApps.length === 0 && (
          <Card padding="lg">
            <EmptyState
              size="lg"
              title={searchQuery.trim() ? '未找到匹配的应用' : '还没有接入应用'}
              description={
                searchQuery.trim()
                  ? '请尝试更换应用名称或 Client ID 关键词后重新筛选。'
                  : '注册 OAuth 2.0 / OIDC 客户端后，您的应用即可接入单点登录、令牌签发与单点登出。'
              }
              action={
                searchQuery.trim() ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setSearchQuery('');
                      setAppsPage(1);
                    }}
                  >
                    清空筛选
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setCreatedResult(null);
                      setShowModal(true);
                    }}
                  >
                    注册第一个应用
                  </Button>
                )
              }
            />
          </Card>
        )}
      </div>

      {/* Main Apps Pagination */}
      {filteredApps.length > 0 && (
        <Pagination
          page={appsPage}
          total={filteredApps.length}
          pageSize={appsPageSize}
          onPageChange={setAppsPage}
          onPageSizeChange={(size) => {
            setAppsPageSize(size);
            setAppsPage(1);
          }}
          showPageNumbers={false}
          unitLabel="个应用"
        />
      )}

      {/* App Details / Dashboard Modal */}
      <Modal
        open={dashboardApp !== null}
        onClose={() => setDashboardApp(null)}
        title="应用详情"
        size="lg"
      >
        {dashboardApp && (
          <div className="flex flex-col gap-4">
            {/* Header / Identity Details */}
            <div className="flex flex-wrap items-center gap-4 border-b border-[var(--border-hairline)] pb-4">
              <AppLogo src={dashboardApp.logo_url} name={dashboardApp.name} size="2xl" />
              <div className="min-w-0 flex-1">
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  <h2 className="text-[18px] font-semibold text-[var(--ink-1)]">{dashboardApp.name}</h2>
                  {renderAppTypeBadge(dashboardApp.app_type)}
                  {renderSessionModeBadge(dashboardApp.session_mode, dashboardApp.max_app_sessions_per_user)}
                  {dashboardApp.force_https && <Badge variant="primary">强制 HTTPS</Badge>}
                  {dashboardApp.is_lax_redirect && <Badge variant="warning">宽松回调</Badge>}
                  {dashboardApp.allow_auto_register && <Badge variant="success">微信无感</Badge>}
                </div>
                <div className="tnum flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-[var(--ink-3)]">
                  <span>
                    Client ID: <code className="font-mono text-[var(--ink-2)]">{dashboardApp.client_id}</code>
                  </span>
                  <span>创建时间: {formatPreciseTime(dashboardApp.created_at)}</span>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  setEditingApp({
                    id: dashboardApp.id,
                    name: dashboardApp.name,
                    redirect_uris: getUrisDisplay(dashboardApp.redirect_uris),
                    allowed_scopes: getScopesDisplay(dashboardApp.allowed_scopes),
                    backchannel_logout_uri: dashboardApp.backchannel_logout_uri || '',
                    logo_url: dashboardApp.logo_url,
                    homepage_url: dashboardApp.homepage_url || '',
                    force_https: dashboardApp.force_https,
                    is_lax_redirect: dashboardApp.is_lax_redirect,
                    app_type: dashboardApp.app_type || 'universal',
                    allow_auto_register: dashboardApp.allow_auto_register ?? false,
                    is_confidential: dashboardApp.is_confidential ?? true,
                    session_mode: (dashboardApp.session_mode === 'app' || dashboardApp.session_mode === 'hybrid' ? dashboardApp.session_mode : 'portal'),
                    max_app_sessions_per_user: typeof dashboardApp.max_app_sessions_per_user === 'number' ? dashboardApp.max_app_sessions_per_user : 5,
                    app_session_ttl_hours: typeof dashboardApp.app_session_ttl_hours === 'number' ? dashboardApp.app_session_ttl_hours : 0,
                    prefer_custom_username: Boolean(dashboardApp.prefer_custom_username),
                  })
                }
              >
                编辑应用信息
              </Button>
            </div>

            {/* Tab selection */}
            <SegmentedControl
              options={[
                { key: 'users' as const, label: '已授权用户' },
                { key: 'logs' as const, label: '审计日志' },
              ]}
              value={activeTab}
              onChange={(v) => setActiveTab(v)}
              size="sm"
            />

            {/* Tab content */}
            {loadingModalData ? (
              <CompactTableSkeleton columns={3} rows={5} />
            ) : activeTab === 'users' ? (
              <div key="users" className="anim-tab-panel flex flex-col gap-3">
                <div className="overflow-x-auto rounded-[var(--rad-sm)] border border-[var(--border-hairline)]">
                  <table className="w-full min-w-[540px] border-collapse text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[12px] font-medium text-[var(--ink-3)]">
                        <th className="px-3.5 py-2.5">用户</th>
                        <th className="px-3.5 py-2.5">授予权限范围</th>
                        <th className="px-3.5 py-2.5">授权时间</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)]">
                      {paginatedUsers.map((user) => (
                        <tr
                          key={user.consent_id}
                          onClick={() => setSelectedUser(user)}
                          className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <td className="px-3.5 py-3">
                            <div className="flex items-center gap-2">
                              <Avatar src={user.avatar_url} name={user.display_name || user.username} size="sm" />
                              <div className="flex min-w-0 flex-col">
                                <span className="truncate font-semibold text-[var(--ink-1)]">
                                  {user.display_name || user.username}
                                </span>
                                <span className="truncate text-[11px] text-[var(--ink-3)]">@{user.username}</span>
                              </div>
                            </div>
                          </td>
                          <td className="px-3.5 py-3">
                            <div className="flex flex-wrap gap-1">
                              {user.granted_scopes.split(' ').map((s) => (
                                <Badge key={s} variant="default">
                                  {s}
                                </Badge>
                              ))}
                            </div>
                          </td>
                          <td className="tnum whitespace-nowrap px-3.5 py-3 font-mono text-[12px] text-[var(--ink-2)]">
                            {formatPreciseTime(user.authorized_at)}
                          </td>
                        </tr>
                      ))}
                      {authorizedUsers.length === 0 && (
                        <tr>
                          <td colSpan={3} className="px-3 py-2 text-center text-[var(--ink-3)]">
                            <EmptyState size="sm" title="没有已授权的用户" />
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {authorizedUsers.length > usersPageSize && (
                  <Pagination
                    page={usersPage}
                    total={authorizedUsers.length}
                    pageSize={usersPageSize}
                    onPageChange={setUsersPage}
                    showPageNumbers={false}
                    unitLabel="人已授权"
                  />
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="overflow-x-auto rounded-[var(--rad-sm)] border border-[var(--border-hairline)]">
                  <table className="w-full min-w-[540px] border-collapse text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[12px] font-medium text-[var(--ink-3)]">
                        <th className="px-3.5 py-2.5">时间</th>
                        <th className="px-3.5 py-2.5">操作用户</th>
                        <th className="px-3.5 py-2.5">操作类型</th>
                        <th className="px-3.5 py-2.5">描述</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)]">
                      {paginatedLogs.map((log) => (
                        <tr
                          key={log.id}
                          onClick={() => setSelectedLog(log)}
                          className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <td className="tnum whitespace-nowrap px-3.5 py-3 font-mono text-[12px] text-[var(--ink-3)]">
                            {formatTime(log.created_at)}
                          </td>
                          <td className="px-3.5 py-3">
                            <div className="flex items-center gap-2">
                              <Avatar
                                src={log.user?.avatar_url}
                                name={log.user?.display_name || log.user?.username || '用户'}
                                size="sm"
                              />
                              <span className="font-medium text-[var(--ink-1)]">
                                {log.user?.display_name || log.user?.username || '未知用户'}
                              </span>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-3.5 py-3">
                            <Badge variant={getAuditActionBadge(log.action)}>
                              {formatAuditActionLabel(log.action, log.metadata)}
                            </Badge>
                          </td>
                          <td className="px-3.5 py-3 text-[var(--ink-2)]">{getActionDescription(log)}</td>
                        </tr>
                      ))}
                      {appLogs.length === 0 && (
                        <tr>
                          <td colSpan={4} className="px-3 py-2 text-center text-[var(--ink-3)]">
                            <EmptyState size="sm" title="暂无审计日志记录" />
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {appLogsTotal > logsPageSize && (
                  <Pagination
                    page={logsPage}
                    total={appLogsTotal}
                    pageSize={logsPageSize}
                    onPageChange={(next) => fetchAppLogs(dashboardApp!.id, next)}
                    showPageNumbers={false}
                    unitLabel="条日志"
                  />
                )}
              </div>
            )}

            <div className="flex justify-end border-t border-[var(--border-hairline)] pt-4">
              <Button type="button" variant="secondary" onClick={() => setDashboardApp(null)}>
                关闭
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* User Authorization Detail Sub-modal */}
      <Modal
        open={selectedUser !== null}
        onClose={() => setSelectedUser(null)}
        title="用户授权详情"
        size="md"
      >
        {selectedUser && (
          <div className="flex flex-col gap-4">
            {/* Profile card */}
            <div className="flex items-center gap-4 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-4">
              <Avatar src={selectedUser.avatar_url} name={selectedUser.display_name || selectedUser.username} size="lg" />
              <div className="min-w-0 flex-1">
                <h3 className="text-[15px] font-semibold text-[var(--ink-1)]">
                  {selectedUser.display_name || selectedUser.username}
                </h3>
                <div className="tnum mt-1 flex flex-col gap-0.5 text-[12px] text-[var(--ink-3)]">
                  <span>用户名: @{selectedUser.username}</span>
                  {selectedUser.email && <span>邮箱: {selectedUser.email}</span>}
                  {selectedUser.phone && <span>手机: {selectedUser.phone}</span>}
                  <span>授权时间: {formatPreciseTime(selectedUser.authorized_at)}</span>
                </div>
              </div>
            </div>

            {/* Scope info */}
            <div>
              <div className="mb-2 text-[12px] font-semibold text-[var(--ink-3)]">已授予该应用的 Scope 权限范围：</div>
              <div className="flex flex-wrap gap-1.5">
                {selectedUser.granted_scopes.split(' ').map((s) => (
                  <Badge key={s} variant="primary">
                    {s}
                  </Badge>
                ))}
              </div>
            </div>

            {/* Cancel user authorization button */}
            {isSuperAdminAccount(selectedUser) && !isSuperAdmin ? (
              <div className="flex items-start gap-2.5 rounded-[var(--rad-sm)] border border-[var(--warn)]/30 bg-[var(--warn-soft)] px-4 py-3 text-[12.5px] leading-relaxed text-[var(--ink-1)]">
                <Icon icon="lucide:shield-alert" width={16} height={16} className="mt-0.5 shrink-0 text-[var(--warn)]" />
                <span>该用户为超级管理员账号，普通管理员仅可只读查看，无权撤销其应用授权。</span>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-4 py-3">
                <div className="flex flex-col">
                  <span className="text-[13px] font-semibold text-[var(--err)]">撤销应用访问授权</span>
                  <span className="text-[11.5px] text-[var(--ink-2)]">
                    撤销后该用户将立即失效对本应用的访问令牌
                  </span>
                </div>
                <Button
                  type="button"
                  variant="danger-outline"
                  size="sm"
                  onClick={() => handleRevokeConsent(selectedUser.consent_id, selectedUser.display_name || selectedUser.username)}
                >
                  取消此用户授权
                </Button>
              </div>
            )}

            {/* Logs Timeline */}
            <div className="flex flex-col gap-2">
              <div className="text-[12px] font-semibold text-[var(--ink-3)]">用户在此应用的审计轨迹：</div>
              <div className="overflow-x-auto rounded-[var(--rad-sm)] border border-[var(--border-hairline)]">
                <table className="w-full min-w-[460px] border-collapse text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[var(--ink-3)]">
                      <th className="px-2.5 py-2 font-medium">时间</th>
                      <th className="px-2.5 py-2 font-medium">操作类型</th>
                      <th className="px-2.5 py-2 font-medium">描述</th>
                      <th className="px-2.5 py-2 font-medium">IP</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {paginatedUserLogs.map((log) => (
                      <tr
                        key={log.id}
                        onClick={() => setSelectedLog(log)}
                        className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <td className="tnum whitespace-nowrap px-2.5 py-2 font-mono text-[var(--ink-3)]">
                          {formatTime(log.created_at)}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2">
                          <Badge variant={getAuditActionBadge(log.action)}>
                            {formatAuditActionLabel(log.action, log.metadata)}
                          </Badge>
                        </td>
                        <td className="px-2.5 py-2 text-[var(--ink-2)]">{getActionDescription(log)}</td>
                        <td className="tnum px-2.5 py-2 font-mono text-[var(--ink-2)]">{log.ip_address || '—'}</td>
                      </tr>
                    ))}
                    {selectedUserLogsLoading && (
                      <tr>
                        <td colSpan={4} className="px-3 py-4 text-center text-[var(--ink-3)]">
                          正在加载审计轨迹…
                        </td>
                      </tr>
                    )}
                    {!selectedUserLogsLoading && userFilteredLogs.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-3 py-2 text-center text-[var(--ink-3)]">
                          <EmptyState size="sm" title="暂无相关日志轨迹" />
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {effectiveSelectedUserLogsTotal > userLogsPageSize && (
                <Pagination
                  page={userLogsPage}
                  total={effectiveSelectedUserLogsTotal}
                  pageSize={userLogsPageSize}
                  onPageChange={setUserLogsPage}
                  showPageNumbers={false}
                />
              )}
            </div>

            <div className="flex justify-end border-t border-[var(--border-hairline)] pt-4">
              <Button type="button" variant="secondary" onClick={() => setSelectedUser(null)}>
                返回应用
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Audit Log Detail Sub-modal（复用统一审计详情弹窗） */}
      <AuditLogDetailModal
        open={selectedLog !== null}
        onClose={() => setSelectedLog(null)}
        log={selectedLog}
        badgeVariant={selectedLog ? getAuditActionBadge(selectedLog.action) : 'default'}
        description={selectedLog ? getActionDescription(selectedLog) : undefined}
      />

      {/* Create App Modal */}
      <Modal
        open={showModal}
        onClose={() => {
          setShowModal(false);
          if (uploadTarget === 'new') setCropImageSrc('');
        }}
        title="注册新应用"
        size="md"
        preventCloseOnOverlayClick={true}
      >
        {!createdResult && uploadTarget === 'new' && cropImageSrc ? (
          <AvatarCropper
            inline
            title="裁剪应用图标"
            imageSrc={cropImageSrc}
            onClose={() => setCropImageSrc('')}
            onCrop={handleCropComplete}
          />
        ) : !createdResult ? (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-4 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/60 p-3.5">
              <AppLogo src={newApp.logo_url} name={newApp.name || '应用'} size="lg" />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-[var(--ink-1)]">应用图标（选填）</div>
                <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">支持 JPG / PNG / WebP / GIF，最大 2MB，自动裁剪为正方形。</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={uploadingLogo && uploadTarget === 'new'}
                    onClick={() => {
                      setUploadTarget('new');
                      fileInputRef.current?.click();
                    }}
                  >
                    上传图标
                  </Button>
                  {newApp.logo_url && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setNewApp((prev) => ({ ...prev, logo_url: '' }))}
                    >
                      移除
                    </Button>
                  )}
                </div>
              </div>
            </div>

            <Input
              label="应用名称"
              placeholder="请输入应用名称"
              value={newApp.name}
              onChange={(e) => setNewApp({ ...newApp, name: e.target.value })}
            />

            <Input
              label="应用主页"
              placeholder="https://your-app.com"
              value={newApp.homepage_url}
              onChange={(e) => setNewApp({ ...newApp, homepage_url: e.target.value })}
              hint="应用的用户主页/官方网站 (选填)"
            />

            {/* Universal Client Banner */}
            <div className="flex items-start gap-3 rounded-[var(--rad-sm)] border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--rad-xs)] bg-[var(--accent)] text-[var(--accent-ink)]">
                <Icon icon="lucide:layers" width={18} height={18} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-[var(--ink-1)]">
                  <span>通用全能应用 (Universal Client)</span>
                  <Badge variant="success">全终端通用</Badge>
                </div>
                <p className="mt-1 mb-2 text-[12px] leading-relaxed text-[var(--ink-2)]">
                  创建后即可单套 Client 凭据直接接入 <strong>Web 服务</strong>、<strong>移动端 App (PKCE)</strong>、
                  <strong>微信小程序</strong> 及 <strong>API 后端</strong>，无需重复创建。
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant="default" dot={false}>
                    <Icon icon="lucide:globe" width={11} height={11} /> Web 授权码
                  </Badge>
                  <Badge variant="default" dot={false}>
                    <Icon icon="lucide:smartphone" width={11} height={11} /> 移动端 PKCE
                  </Badge>
                  <Badge variant="default" dot={false}>
                    <Icon icon="lucide:boxes" width={11} height={11} /> 微信小程序换票
                  </Badge>
                </div>
              </div>
            </div>

            <Input
              label="回调地址"
              placeholder="https://your-app.com/callback, https://*.your-app.com/callback"
              value={newApp.redirect_uris}
              onChange={(e) => setNewApp({ ...newApp, redirect_uris: e.target.value })}
              hint="多个地址用英文逗号分隔；支持 *.your-app.com 子域通配（仅限子域前缀，禁止顶级域通配）"
            />

            <Input
              label="单点登出回调地址"
              placeholder="https://your-app.com/backchannel-logout"
              value={newApp.backchannel_logout_uri}
              onChange={(e) => setNewApp({ ...newApp, backchannel_logout_uri: e.target.value })}
              hint="接收单点登出事件的后端 API (选填)"
            />

            {/* Policy Switches */}
            <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
              <div className="flex items-start justify-between gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[var(--ink-1)]">强制覆盖为 HTTPS 回调</div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-3)]">
                    开启后，若传入的回调地址为 HTTP，将强制重写为 HTTPS。
                    <span className="block text-[var(--warn)]">专用于解决内网穿透或反向代理环境下协议判断错误的问题。</span>
                  </p>
                </div>
                <Switch
                  size="sm"
                  checked={newApp.force_https}
                  onChange={(checked) => setNewApp({ ...newApp, force_https: checked })}
                  ariaLabel="强制覆盖为 HTTPS 回调"
                />
              </div>

              <div className="flex items-start justify-between gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[var(--ink-1)]">机密客户端 (is_confidential)</div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-3)]">
                    开启：换票时必须携带 client_secret（适合持有服务端机密的后台应用）。
                    <span className="block text-[var(--warn)]">
                      小程序 / SPA 等无法保密的客户端必须关闭（公开客户端），否则原生直连登录会报「机密客户端需要 client_secret」。
                    </span>
                  </p>
                </div>
                <Switch
                  size="sm"
                  checked={newApp.is_confidential}
                  onChange={(checked) => setNewApp({ ...newApp, is_confidential: checked })}
                  ariaLabel="机密客户端"
                />
              </div>

              <div className="flex items-start justify-between gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[var(--ink-1)]">重定向校验宽松模式</div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-3)]">
                    开启后，OAuth 授权校验回调地址（Redirect URI）时，仅匹配域名（IP 和端口），不校验具体的路径和协议。
                    <span className="block text-[var(--warn)]">适用于需要根据用户动态重定向至不同路径或子页面的开发场景。</span>
                  </p>
                </div>
                <Switch
                  size="sm"
                  checked={newApp.is_lax_redirect}
                  onChange={(checked) => setNewApp({ ...newApp, is_lax_redirect: checked })}
                  ariaLabel="重定向校验宽松模式"
                />
              </div>

              <div className="flex items-start justify-between gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-[var(--ink-1)]">
                    <span>微信免密无感登录（自动建号）</span>
                    <Badge variant="success" dot={false}>微信生态专属</Badge>
                  </div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-3)]">
                    开启后，未绑定过账号的全新微信号在此应用授权时，系统将直接自动在后台建号并放行，跳过原有账号绑定流程，实现秒级全静默无感进入。
                    <span className="block text-[var(--accent)]">专用于抽奖、答题、裂变营销等免注册一次性业务场景。</span>
                  </p>
                </div>
                <Switch
                  size="sm"
                  checked={newApp.allow_auto_register}
                  onChange={(checked) => setNewApp({ ...newApp, allow_auto_register: checked })}
                  ariaLabel="微信免密无感登录"
                />
              </div>

              <div className="flex items-start justify-between gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[var(--ink-1)]">优先返回可读用户名 (preferred_username)</div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-3)]">
                    开启后，ID Token 与 UserInfo 中的 <code className="font-mono text-[var(--ink-2)]">preferred_username</code> / <code className="font-mono text-[var(--ink-2)]">username</code> / <code className="font-mono text-[var(--ink-2)]">login</code> 将返回可读用户名而非 UUID（<code className="font-mono text-[var(--ink-2)]">sub</code> 仍保持不可变 UUID）。
                    <span className="block text-[var(--accent)]">推荐 Gitea、GitLab、Nextcloud、Immich 等自托管应用开启。</span>
                  </p>
                </div>
                <Switch
                  size="sm"
                  checked={newApp.prefer_custom_username}
                  onChange={(checked) => setNewApp({ ...newApp, prefer_custom_username: checked })}
                  ariaLabel="优先返回可读用户名"
                />
              </div>
            </div>

            {/* 应用级独立会话策略（创建弹窗） */}
            <div className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-3.5">
              <div className="mb-1 flex flex-wrap items-center gap-2 text-[13px] font-medium text-[var(--ink-1)]">
                <span>应用级独立会话策略</span>
                <Badge variant="primary" dot={false}>双轨隔离</Badge>
              </div>
              <p className="mb-3 text-[12px] leading-relaxed text-[var(--ink-3)]">
                控制该应用登录时使用浏览器门户主会话，还是签发互不占额、互不覆写 Cookie 的应用独立会话。
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {[
                  { key: 'portal' as const, label: '共享门户会话', desc: '沿用网页 sso_session（默认）' },
                  { key: 'app' as const, label: '独立应用会话', desc: '全程不占用、不覆写门户 Cookie' },
                  { key: 'hybrid' as const, label: '混合模式', desc: '按授权参数 session_scope=app 决定' },
                ].map((item) => {
                  const active = newApp.session_mode === item.key;
                  return (
                    <button
                      type="button"
                      key={item.key}
                      onClick={() => setNewApp({ ...newApp, session_mode: item.key })}
                      className={`flex cursor-pointer flex-col rounded-[var(--rad-sm)] border px-3 py-2 text-left transition-colors ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className={`text-[12.5px] font-semibold ${active ? 'text-[var(--accent)]' : 'text-[var(--ink-1)]'}`}>
                        {item.label}
                      </span>
                      <span className="mt-0.5 text-[11px] leading-snug text-[var(--ink-3)]">{item.desc}</span>
                    </button>
                  );
                })}
              </div>
              {(newApp.session_mode === 'app' || newApp.session_mode === 'hybrid') && (
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input
                    label="单用户最大独立会话数"
                    type="number"
                    min={0}
                    value={String(newApp.max_app_sessions_per_user)}
                    onChange={(e) =>
                      setNewApp({
                        ...newApp,
                        max_app_sessions_per_user: Math.max(0, parseInt(e.target.value || '0', 10) || 0),
                      })
                    }
                    hint="填 0 表示不限，超限仅淘汰本应用最旧设备"
                  />
                  <Input
                    label="独立会话有效期（小时）"
                    type="number"
                    min={0}
                    value={String(newApp.app_session_ttl_hours)}
                    onChange={(e) =>
                      setNewApp({
                        ...newApp,
                        app_session_ttl_hours: Math.max(0, parseInt(e.target.value || '0', 10) || 0),
                      })
                    }
                    hint="填 0 表示沿用系统默认有效期"
                  />
                </div>
              )}
            </div>

            {/* WeChat MiniApp Credentials */}
            <div className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-3.5">
              <div className="mb-1 flex flex-wrap items-center gap-2 text-[13px] font-medium text-[var(--ink-1)]">
                <span>微信小程序凭据</span>
                <Badge variant="primary" dot={false}>选填 · 小程序 SDK 需要</Badge>
              </div>
              <p className="mb-3 text-[12px] leading-relaxed text-[var(--ink-3)]">
                填写后小程序可直接调用 <code className="font-mono text-[var(--ink-2)]">POST /api/miniapp/login</code> 与{' '}
                <code className="font-mono text-[var(--ink-2)]">POST /api/miniapp/phone-bind</code>，由 SSO 服务端代执行
                jscode2session 与手机号换取，<strong>小程序端无需自建后端、也不会接触 AppSecret</strong>。
                留空则回落到「系统设置 → 微信小程序」的全局凭据。
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input
                  label="小程序 AppID"
                  placeholder="wx1234567890abcdef"
                  value={newApp.wechat_miniapp_app_id}
                  autoComplete="off"
                  onChange={(e) => setNewApp({ ...newApp, wechat_miniapp_app_id: e.target.value })}
                />
                <Input
                  label="小程序 AppSecret"
                  type="password"
                  placeholder="创建后将以 AES-256-GCM 加密存储"
                  value={newApp.wechat_miniapp_app_secret}
                  autoComplete="new-password"
                  onChange={(e) => setNewApp({ ...newApp, wechat_miniapp_app_secret: e.target.value })}
                />
              </div>
            </div>

            {/* Allowed Scopes selection */}
            <div>
              <div className="mb-2 text-[13px] font-medium text-[var(--ink-1)]">允许请求的权限范围 (Allowed Scopes)</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {[
                  { key: 'openid', label: 'openid', desc: '身份标识' },
                  { key: 'profile', label: 'profile', desc: '用户资料' },
                  { key: 'email', label: 'email', desc: '邮箱地址' },
                ].map((sc) => {
                  const active = newApp.allowed_scopes.includes(sc.key);
                  return (
                    <button
                      type="button"
                      key={sc.key}
                      onClick={() => {
                        const current = newApp.allowed_scopes;
                        if (current.includes(sc.key)) {
                          setNewApp((prev) => ({ ...prev, allowed_scopes: current.filter((x) => x !== sc.key) }));
                        } else {
                          setNewApp((prev) => ({ ...prev, allowed_scopes: [...current, sc.key] }));
                        }
                      }}
                      className={`flex cursor-pointer flex-col rounded-[var(--rad-sm)] border px-3 py-2.5 text-left transition-colors ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-sunken)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className={`font-mono text-[12.5px] font-semibold ${active ? 'text-[var(--accent)]' : 'text-[var(--ink-1)]'}`}>
                        {sc.label}
                      </span>
                      <span className="mt-0.5 text-[11px] text-[var(--ink-3)]">{sc.desc}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="sticky bottom-0 z-10 -mx-6 mt-2 flex items-center justify-end gap-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 px-6 pb-1 pt-3.5 backdrop-blur-sm">
              <Button type="button" variant="secondary" onClick={() => setShowModal(false)} disabled={creatingApp}>
                取消
              </Button>
              <Button type="button" variant="primary" onClick={() => void handleCreateApp()} loading={creatingApp} disabled={creatingApp}>
                创建
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="rounded-[var(--rad-sm)] border border-[var(--warn)]/30 bg-[var(--warn-soft)] p-3.5 text-[13px] leading-relaxed text-[var(--warn)]">
              <strong className="font-semibold">请妥善保管您的应用凭据！</strong>
              <br />
              由于安全策略，Client Secret 仅在此处展示一次，关闭后将无法再次查看。
            </div>
            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-[var(--ink-1)]">Client ID</label>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={createdResult.client_id}
                  className="h-10 min-w-0 flex-1 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-3 font-mono text-[12px] text-[var(--ink-1)] outline-none focus-visible:border-[var(--accent)]"
                  onClick={(e) => (e.target as HTMLInputElement).select()}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  shape="rounded"
                  className="h-10 shrink-0"
                  icon={<Icon icon="lucide:copy" width={14} height={14} />}
                  onClick={() => void copyToClipboard(createdResult.client_id, 'Client ID')}
                >
                  复制
                </Button>
              </div>
            </div>
            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-[var(--ink-1)]">Client Secret</label>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={createdResult.client_secret}
                  className="h-10 min-w-0 flex-1 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-3 font-mono text-[12px] text-[var(--ink-1)] outline-none focus-visible:border-[var(--accent)]"
                  onClick={(e) => (e.target as HTMLInputElement).select()}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  shape="rounded"
                  className="h-10 shrink-0"
                  icon={<Icon icon="lucide:copy" width={14} height={14} />}
                  onClick={() => void copyToClipboard(createdResult.client_secret, 'Client Secret')}
                >
                  复制
                </Button>
              </div>
            </div>
            <div className="mt-2 flex justify-end">
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  setShowModal(false);
                  setCreatedResult(null);
                }}
              >
                已复制并关闭
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Edit App Modal */}
      <Modal
        open={editingApp !== null}
        onClose={() => {
          setEditingApp(null);
          if (uploadTarget === 'edit') setCropImageSrc('');
        }}
        title="编辑应用"
        size="md"
        preventCloseOnOverlayClick={true}
      >
        {editingApp && uploadTarget === 'edit' && cropImageSrc ? (
          <AvatarCropper
            inline
            title="裁剪应用图标"
            imageSrc={cropImageSrc}
            onClose={() => setCropImageSrc('')}
            onCrop={handleCropComplete}
          />
        ) : editingApp && (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-4 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/60 p-3.5">
              <AppLogo src={editingApp.logo_url} name={editingApp.name || '应用'} size="lg" />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-[var(--ink-1)]">应用图标（选填）</div>
                <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">上传后点击下方「保存」生效，自动裁剪为正方形。</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={uploadingLogo && uploadTarget === 'edit'}
                    onClick={() => {
                      setUploadTarget('edit');
                      fileInputRef.current?.click();
                    }}
                  >
                    更换图标
                  </Button>
                  {editingApp.logo_url && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setEditingApp((prev) => (prev ? { ...prev, logo_url: '' } : prev))}
                    >
                      移除
                    </Button>
                  )}
                </div>
              </div>
            </div>

            <Input
              label="应用名称"
              placeholder="请输入应用名称"
              value={editingApp.name}
              onChange={(e) => setEditingApp({ ...editingApp, name: e.target.value })}
            />

            <Input
              label="应用主页"
              placeholder="https://your-app.com"
              value={editingApp.homepage_url}
              onChange={(e) => setEditingApp({ ...editingApp, homepage_url: e.target.value })}
              hint="应用的用户主页/官方网站 (选填)"
            />

            {/* Universal Client Banner */}
            <div className="flex items-start gap-3 rounded-[var(--rad-sm)] border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--rad-xs)] bg-[var(--accent)] text-[var(--accent-ink)]">
                <Icon icon="lucide:layers" width={18} height={18} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-[var(--ink-1)]">
                  <span>通用全能应用 (Universal Client)</span>
                  <Badge variant="success">全终端通用</Badge>
                </div>
                <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-2)]">
                  该应用同时支持 Web 授权码、移动端 PKCE 以及微信小程序换票登录，单套凭据全场景通用。
                </p>
              </div>
            </div>

            <Input
              label="回调地址"
              placeholder="https://your-app.com/callback, https://*.your-app.com/callback"
              value={editingApp.redirect_uris}
              onChange={(e) => setEditingApp({ ...editingApp, redirect_uris: e.target.value })}
              hint="多个地址用英文逗号分隔；支持 *.your-app.com 子域通配（仅限子域前缀，禁止顶级域通配）"
            />

            <Input
              label="单点登出回调地址"
              placeholder="https://your-app.com/backchannel-logout"
              value={editingApp.backchannel_logout_uri}
              onChange={(e) => setEditingApp({ ...editingApp, backchannel_logout_uri: e.target.value })}
              hint="接收单点登出事件的后端 API (选填)"
            />

            {/* Policy Switches */}
            <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
              <div className="flex items-start justify-between gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[var(--ink-1)]">强制覆盖为 HTTPS 回调</div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-3)]">
                    开启后，若传入的回调地址为 HTTP，将强制重写为 HTTPS。
                    <span className="block text-[var(--warn)]">专用于解决内网穿透或反向代理环境下协议判断错误的问题。</span>
                  </p>
                </div>
                <Switch
                  size="sm"
                  checked={editingApp.force_https}
                  onChange={(checked) => setEditingApp({ ...editingApp, force_https: checked })}
                  ariaLabel="强制覆盖为 HTTPS 回调"
                />
              </div>

              <div className="flex items-start justify-between gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[var(--ink-1)]">机密客户端 (is_confidential)</div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-3)]">
                    开启：换票时必须携带 client_secret（适合持有服务端机密的后台应用）。
                    <span className="block text-[var(--warn)]">
                      小程序 / SPA 等无法保密的客户端必须关闭（公开客户端），否则原生直连登录会报「机密客户端需要 client_secret」。
                    </span>
                  </p>
                </div>
                <Switch
                  size="sm"
                  checked={editingApp.is_confidential}
                  onChange={(checked) => setEditingApp({ ...editingApp, is_confidential: checked })}
                  ariaLabel="机密客户端"
                />
              </div>

              <div className="flex items-start justify-between gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[var(--ink-1)]">重定向校验宽松模式</div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-3)]">
                    开启后，OAuth 授权校验回调地址（Redirect URI）时，仅匹配域名（IP 和端口），不校验具体的路径和协议。
                    <span className="block text-[var(--warn)]">适用于需要根据用户动态重定向至不同路径或子页面的开发场景。</span>
                  </p>
                </div>
                <Switch
                  size="sm"
                  checked={editingApp.is_lax_redirect}
                  onChange={(checked) => setEditingApp({ ...editingApp, is_lax_redirect: checked })}
                  ariaLabel="重定向校验宽松模式"
                />
              </div>

              <div className="flex items-start justify-between gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-[var(--ink-1)]">
                    <span>微信免密无感登录（自动建号）</span>
                    <Badge variant="success" dot={false}>微信生态专属</Badge>
                  </div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-3)]">
                    开启后，未绑定过账号的全新微信号在此应用授权时，系统将直接自动在后台建号并放行，跳过原有账号绑定流程，实现秒级全静默无感进入。
                    <span className="block text-[var(--accent)]">专用于抽奖、答题、裂变营销等免注册一次性业务场景。</span>
                  </p>
                </div>
                <Switch
                  size="sm"
                  checked={editingApp.allow_auto_register ?? false}
                  onChange={(checked) => setEditingApp({ ...editingApp, allow_auto_register: checked })}
                  ariaLabel="微信免密无感登录"
                />
              </div>

              <div className="flex items-start justify-between gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[var(--ink-1)]">优先返回可读用户名 (preferred_username)</div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-3)]">
                    开启后，ID Token 与 UserInfo 中的 <code className="font-mono text-[var(--ink-2)]">preferred_username</code> / <code className="font-mono text-[var(--ink-2)]">username</code> / <code className="font-mono text-[var(--ink-2)]">login</code> 将返回可读用户名而非 UUID（<code className="font-mono text-[var(--ink-2)]">sub</code> 仍保持不可变 UUID）。
                    <span className="block text-[var(--accent)]">推荐 Gitea、GitLab、Nextcloud、Immich 等自托管应用开启。</span>
                  </p>
                </div>
                <Switch
                  size="sm"
                  checked={editingApp.prefer_custom_username}
                  onChange={(checked) => setEditingApp({ ...editingApp, prefer_custom_username: checked })}
                  ariaLabel="优先返回可读用户名"
                />
              </div>
            </div>

            {/* 应用级独立会话策略（编辑弹窗） */}
            <div className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-3.5">
              <div className="mb-1 flex flex-wrap items-center gap-2 text-[13px] font-medium text-[var(--ink-1)]">
                <span>应用级独立会话策略</span>
                <Badge variant="primary" dot={false}>双轨隔离</Badge>
              </div>
              <p className="mb-3 text-[12px] leading-relaxed text-[var(--ink-3)]">
                控制该应用登录时使用浏览器门户主会话，还是签发互不占额、互不覆写 Cookie 的应用独立会话。
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {[
                  { key: 'portal' as const, label: '共享门户会话', desc: '沿用网页 sso_session（默认）' },
                  { key: 'app' as const, label: '独立应用会话', desc: '全程不占用、不覆写门户 Cookie' },
                  { key: 'hybrid' as const, label: '混合模式', desc: '按授权参数 session_scope=app 决定' },
                ].map((item) => {
                  const active = editingApp.session_mode === item.key;
                  return (
                    <button
                      type="button"
                      key={item.key}
                      onClick={() => setEditingApp({ ...editingApp, session_mode: item.key })}
                      className={`flex cursor-pointer flex-col rounded-[var(--rad-sm)] border px-3 py-2 text-left transition-colors ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className={`text-[12.5px] font-semibold ${active ? 'text-[var(--accent)]' : 'text-[var(--ink-1)]'}`}>
                        {item.label}
                      </span>
                      <span className="mt-0.5 text-[11px] leading-snug text-[var(--ink-3)]">{item.desc}</span>
                    </button>
                  );
                })}
              </div>
              {(editingApp.session_mode === 'app' || editingApp.session_mode === 'hybrid') && (
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input
                    label="单用户最大独立会话数"
                    type="number"
                    min={0}
                    value={String(editingApp.max_app_sessions_per_user)}
                    onChange={(e) =>
                      setEditingApp({
                        ...editingApp,
                        max_app_sessions_per_user: Math.max(0, parseInt(e.target.value || '0', 10) || 0),
                      })
                    }
                    hint="填 0 表示不限，超限仅淘汰本应用最旧设备"
                  />
                  <Input
                    label="独立会话有效期（小时）"
                    type="number"
                    min={0}
                    value={String(editingApp.app_session_ttl_hours)}
                    onChange={(e) =>
                      setEditingApp({
                        ...editingApp,
                        app_session_ttl_hours: Math.max(0, parseInt(e.target.value || '0', 10) || 0),
                      })
                    }
                    hint="填 0 表示沿用系统默认有效期"
                  />
                </div>
              )}
            </div>

            {/* WeChat MiniApp Credentials */}
            <div className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-3.5">
              <div className="mb-1 flex flex-wrap items-center gap-2 text-[13px] font-medium text-[var(--ink-1)]">
                <span>微信小程序凭据</span>
                <Badge variant="primary" dot={false}>小程序 SDK 专属</Badge>
                {miniappItems.length > 0 && (
                  <Badge variant="success">已挂 {miniappItems.length} 个小程序</Badge>
                )}
              </div>
              <p className="mb-3 text-[12px] leading-relaxed text-[var(--ink-3)]">
                一个应用可挂多个小程序。小程序发起请求时，服务端以其 Referer（servicewechat.com/&lt;appid&gt;/…）识别来源并选用对应凭据；无 Referer 时使用列表首条。
                <br />
                配置后小程序可直接调用 <code className="font-mono text-[var(--ink-2)]">POST /api/miniapp/login</code> 与{' '}
                <code className="font-mono text-[var(--ink-2)]">POST /api/miniapp/phone-bind</code>：由 SSO 服务端代为执行
                jscode2session 与手机号换取，<strong>小程序端无需自建后端、也不会接触 AppSecret</strong>。
                <br />
                列表为空时回落到「系统设置」中的全局小程序凭据
                {miniappMeta.globalFallback ? '（当前全局凭据已配置）' : '（当前全局凭据未配置）'}。
              </p>

              {miniappMeta.loading ? (
                <div className="text-[12px] text-[var(--ink-3)]">加载凭据中…</div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {miniappItems.map((it, idx) => (
                    <div
                      key={it.id || `new-${idx}`}
                      className="flex flex-col gap-2.5 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3"
                    >
                      <div className="flex flex-wrap items-end gap-2">
                        <div className="min-w-[140px] flex-1">
                          <Input
                            label="小程序 AppID"
                            placeholder="wx1234567890abcdef"
                            value={it.wxAppId}
                            autoComplete="off"
                            onChange={(e) =>
                              setMiniappItems(miniappItems.map((row, i) => (i === idx ? { ...row, wxAppId: e.target.value } : row)))
                            }
                          />
                        </div>
                        <div className="min-w-[140px] flex-1">
                          <Input
                            label="备注（小程序名称）"
                            placeholder="如：主商城 / 门店版"
                            value={it.remark}
                            autoComplete="off"
                            onChange={(e) =>
                              setMiniappItems(miniappItems.map((row, i) => (i === idx ? { ...row, remark: e.target.value } : row)))
                            }
                          />
                        </div>
                        <Button
                          type="button"
                          variant="danger-outline"
                          size="sm"
                          shape="rounded"
                          title="移除该小程序"
                          className="h-10 shrink-0"
                          onClick={() => setMiniappItems(miniappItems.filter((_, i) => i !== idx))}
                        >
                          移除
                        </Button>
                      </div>
                      <Input
                        label={`小程序 AppSecret${it.masked ? `（当前：${it.masked}）` : ''}`}
                        type="password"
                        placeholder={it.id ? '留空表示不修改' : '请填写小程序 AppSecret'}
                        value={it.appSecret}
                        autoComplete="new-password"
                        onChange={(e) =>
                          setMiniappItems(miniappItems.map((row, i) => (i === idx ? { ...row, appSecret: e.target.value } : row)))
                        }
                      />
                    </div>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        setMiniappItems([...miniappItems, { id: '', wxAppId: '', remark: '', appSecret: '', masked: '' }])
                      }
                    >
                      添加小程序
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={handleSaveMiniappCredentials}
                      loading={miniappMeta.saving}
                      disabled={miniappMeta.saving}
                    >
                      {miniappMeta.saving ? '保存中…' : '保存小程序列表'}
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {/* Allowed Scopes selection */}
            <div>
              <div className="mb-2 text-[13px] font-medium text-[var(--ink-1)]">允许请求的权限范围 (Allowed Scopes)</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {[
                  { key: 'openid', label: 'openid', desc: '身份标识' },
                  { key: 'profile', label: 'profile', desc: '用户资料' },
                  { key: 'email', label: 'email', desc: '邮箱地址' },
                ].map((sc) => {
                  const active = editingApp.allowed_scopes.includes(sc.key);
                  return (
                    <button
                      type="button"
                      key={sc.key}
                      onClick={() => {
                        const current = editingApp.allowed_scopes;
                        if (current.includes(sc.key)) {
                          setEditingApp({ ...editingApp, allowed_scopes: current.filter((x) => x !== sc.key) });
                        } else {
                          setEditingApp({ ...editingApp, allowed_scopes: [...current, sc.key] });
                        }
                      }}
                      className={`flex cursor-pointer flex-col rounded-[var(--rad-sm)] border px-3 py-2.5 text-left transition-colors ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-sunken)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className={`font-mono text-[12.5px] font-semibold ${active ? 'text-[var(--accent)]' : 'text-[var(--ink-1)]'}`}>
                        {sc.label}
                      </span>
                      <span className="mt-0.5 text-[11px] text-[var(--ink-3)]">{sc.desc}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="sticky bottom-0 z-10 -mx-6 mt-2 flex items-center justify-end gap-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 px-6 pb-1 pt-3.5 backdrop-blur-sm">
              <Button type="button" variant="secondary" onClick={() => setEditingApp(null)} disabled={updatingApp}>
                取消
              </Button>
              <Button type="button" variant="primary" onClick={() => void handleUpdateApp()} loading={updatingApp} disabled={updatingApp}>
                保存
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Toast notifications */}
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

      {/* Hidden file input for logo cropper */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileChange}
        accept="image/jpeg,image/png,image/gif,image/webp"
        className="hidden"
      />

      {/* Avatar Cropper component */}
      <AvatarCropper
        open={showCropModal}
        onClose={() => setShowCropModal(false)}
        imageSrc={cropImageSrc}
        onCrop={handleCropComplete}
        title="裁剪应用图标"
      />
    </div>
  );
}
