'use client';

import { useState, useEffect } from 'react';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import Badge from '@/components/ui/Badge';
import SessionsSkeleton from '@/components/skeleton/SessionsSkeleton';
import Toast from '@/components/ui/Toast';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Modal from '@/components/ui/Modal';
import Collapsible from '@/components/ui/Collapsible';
import Pagination from '@/components/ui/Pagination';
import EmptyState from '@/components/ui/EmptyState';
import AppLogo from '@/components/ui/AppLogo';
import { peekPrefetched } from '@/lib/prefetch-pool';
import { invalidatePageCache } from '@/lib/page-cache';
import { useAuth } from '@/hooks/useAuth';
import SecurityStepUpForm, { needsSecurityStepUp } from '../profile/components/SecurityStepUpForm';
import {
  parseUA,
  formatUA,
  formatTime,
  devError,
  cn,
} from '@/lib/utils';
import { paginate, pageAfterDelete } from '@/lib/pagination';
import type { Passkey } from '@/types';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { InfoModule, LinksModule, ActivityModule } from '@/components/layout/modules';

interface IPHistory {
  ip_address: string;
  location: string;
  created_at: string;
}

interface Session {
  id: string;
  session_type?: 'portal' | 'app' | string;
  client_id?: string;
  client_name?: string;
  client_logo_url?: string;
  client_platform?: string;
  ip_address: string;
  last_active_ip?: string;
  location?: string;
  last_active_location?: string;
  user_agent: string;
  expires_at?: string;
  last_active_at: string;
  created_at: string;
  is_current: boolean;
  ip_history?: IPHistory[];
}

interface AppSessionGroup {
  client_id: string;
  app_id?: string;
  app_name: string;
  app_logo_url?: string;
  session_mode?: string;
  max_sessions: number;
  active_count: number;
  sessions: Session[];
}

function getDeviceIconName(os: string, platform?: string): string {
  const plat = (platform || '').toLowerCase();
  if (plat === 'android' || plat === 'ios' || plat === 'miniapp' || plat === 'wechat') return 'lucide:smartphone';
  if (plat === 'tv') return 'lucide:tv';
  if (plat === 'macos' || plat === 'mac') return 'lucide:laptop';
  if (plat === 'windows') return 'lucide:monitor';
  if (plat === 'linux') return 'lucide:terminal';
  if (plat === 'web') return 'lucide:globe';
  const osLower = (os || '').toLowerCase();
  if (osLower.includes('mac') || osLower.includes('os x')) return 'lucide:laptop';
  if (osLower.includes('ios') || osLower.includes('iphone')) return 'lucide:smartphone';
  if (osLower.includes('ipad')) return 'lucide:tablet';
  if (osLower.includes('windows')) return 'lucide:monitor';
  if (osLower.includes('android')) return 'lucide:smartphone';
  if (osLower.includes('linux')) return 'lucide:terminal';
  return 'lucide:monitor-smartphone';
}

function formatPlatformLabel(platform?: string): string {
  const p = (platform || '').trim().toLowerCase();
  if (p === 'android') return 'Android';
  if (p === 'ios') return 'iOS';
  if (p === 'windows') return 'Windows';
  if (p === 'macos' || p === 'mac') return 'macOS';
  if (p === 'linux') return 'Linux';
  if (p === 'tv') return 'TV';
  if (p === 'wechat' || p === 'miniapp') return '微信';
  if (p === 'web') return 'Web';
  return platform ? platform.toUpperCase() : '未知端';
}

function formatFullTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatQuotaLabel(active: number, maxLimit: number): string {
  if (maxLimit === 0) return `${active} / 不限`;
  return `${active} / ${maxLimit}`;
}

export default function SessionsPage() {
  const { user } = useAuth();
  const [initialSessionsResp] = useState<{
    sessions?: Session[];
    portal_limit?: number;
    portal_sessions?: Session[];
    app_groups?: AppSessionGroup[];
  } | null>(() => peekPrefetched('/api/user/sessions'));
  const [initialPasskeysResp] = useState<Passkey[] | null>(() =>
    peekPrefetched<Passkey[]>('/api/user/passkeys'),
  );
  const [portalSessions, setPortalSessions] = useState<Session[]>(() => {
    if (!initialSessionsResp) return [];
    if (Array.isArray(initialSessionsResp.portal_sessions)) {
      return initialSessionsResp.portal_sessions;
    }
    const all = Array.isArray(initialSessionsResp.sessions) ? initialSessionsResp.sessions : [];
    return all.filter((s) => s.session_type !== 'app');
  });
  const [portalLimit, setPortalLimit] = useState<number>(() =>
    initialSessionsResp && typeof initialSessionsResp.portal_limit === 'number' && initialSessionsResp.portal_limit > 0
      ? initialSessionsResp.portal_limit
      : 10,
  );
  const [appGroups, setAppGroups] = useState<AppSessionGroup[]>(() =>
    initialSessionsResp && Array.isArray(initialSessionsResp.app_groups)
      ? initialSessionsResp.app_groups
      : [],
  );
  const [loading, setLoading] = useState(() => !initialSessionsResp);
  const [loadError, setLoadError] = useState('');
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });
  const [revoking, setRevoking] = useState(false);
  const [revokingAppId, setRevokingAppId] = useState<string | null>(null);
  const [expandedSessions, setExpandedSessions] = useState<Record<string, boolean>>({});
  const [page, setPage] = useState(1);
  const pageSize = 5;

  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [passwordSubmitting, setPasswordSubmitting] = useState(false);
  const [securityProfile, setSecurityProfile] = useState<{
    hasPassword: boolean;
    hasTOTPSecret: boolean;
    emailVerified: boolean;
    phoneVerified: boolean;
    email: string;
    phone: string;
  }>({
    hasPassword: true,
    hasTOTPSecret: false,
    emailVerified: false,
    phoneVerified: false,
    email: '',
    phone: '',
  });
  const [passkeys, setPasskeys] = useState<Passkey[]>(() =>
    Array.isArray(initialPasskeysResp) ? initialPasskeysResp : [],
  );
  const [sudoAction, setSudoAction] = useState<{
    type: 'single' | 'all' | 'app';
    sessionId?: string;
    clientId?: string;
    appName?: string;
  } | null>(null);

  const toggleExpand = (id: string) => {
    setExpandedSessions((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const applySessionsPayload = (data: {
    sessions?: Session[];
    portal_limit?: number;
    portal_sessions?: Session[];
    app_groups?: AppSessionGroup[];
  }) => {
    if (typeof data.portal_limit === 'number' && data.portal_limit > 0) {
      setPortalLimit(data.portal_limit);
    }
    if (Array.isArray(data.portal_sessions)) {
      setPortalSessions(data.portal_sessions);
    } else {
      const all = Array.isArray(data.sessions) ? data.sessions : [];
      setPortalSessions(all.filter((s) => s.session_type !== 'app'));
    }
    if (Array.isArray(data.app_groups)) {
      setAppGroups(data.app_groups);
    } else {
      setAppGroups([]);
    }
  };

  const fetchSessions = async () => {
    setLoadError('');
    try {
      const res = await fetch('/api/user/sessions', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        applySessionsPayload(data);
        const pCount = Array.isArray(data.portal_sessions)
          ? data.portal_sessions.length
          : Array.isArray(data.sessions)
            ? data.sessions.filter((s: Session) => s.session_type !== 'app').length
            : 0;
        const aCount = Array.isArray(data.app_groups)
          ? data.app_groups.reduce((acc: number, g: AppSessionGroup) => acc + g.active_count, 0)
          : 0;
        window.dispatchEvent(new CustomEvent('sso:sessions-changed', { detail: { count: pCount + aCount } }));
      } else if (res.status === 401) {
        return;
      } else {
        setLoadError('加载活跃会话失败，请稍后重试');
      }
    } catch (err) {
      devError('获取会话列表失败:', err);
      setLoadError('网络异常，无法加载活跃会话');
    } finally {
      setLoading(false);
    }
  };

  const fetchSecurityProfile = async () => {
    try {
      const res = await fetch('/api/user/profile', { credentials: 'include' });
      if (!res.ok) return;
      const p = await res.json();
      setSecurityProfile({
        hasPassword: Boolean(p.has_password),
        hasTOTPSecret: Boolean(p.has_totp_secret),
        emailVerified: Boolean(p.email_verified),
        phoneVerified: Boolean(p.phone_verified),
        email: String(p.email || ''),
        phone: String(p.phone || ''),
      });
    } catch {
      // ignore
    }
  };

  const fetchPasskeys = async () => {
    try {
      const res = await fetch('/api/user/passkeys', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) setPasskeys(data);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchSessions();
      void fetchPasskeys();
      void fetchSecurityProfile();
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onPullRefresh = (event: Event) => {
      event.preventDefault();
      const done = (event as CustomEvent<{ done?: () => void }>).detail?.done;
      void Promise.all([fetchSessions(), fetchPasskeys(), fetchSecurityProfile()]).finally(() => done?.());
    };
    window.addEventListener('sso:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('sso:pull-refresh', onPullRefresh);
  });

  const notifySessionsMutated = (nextTotal?: number) => {
    invalidatePageCache(user?.id, 'security');
    window.dispatchEvent(
      new CustomEvent('sso:sessions-changed', {
        detail: typeof nextTotal === 'number' ? { count: nextTotal } : undefined,
      }),
    );
  };

  const removeSessionLocally = (sessionId: string) => {
    const nextPortal = portalSessions.filter((s) => s.id !== sessionId);
    setPortalSessions(nextPortal);
    setPage((prev) => pageAfterDelete(nextPortal.length, prev, pageSize));
    setAppGroups((prev) =>
      prev
        .map((grp) => {
          const next = grp.sessions.filter((s) => s.id !== sessionId);
          return { ...grp, sessions: next, active_count: next.length };
        })
        .filter((grp) => grp.sessions.length > 0),
    );
  };

  const performRevoke = async (sessionId: string, verifyTokenVal?: string) => {
    if (verifyTokenVal) setPasswordSubmitting(true);
    setPasswordError('');
    try {
      const res = await fetch(`/api/user/sessions/${sessionId}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          verify_token: verifyTokenVal || '',
        }),
      });
      const data = await res.json();
      if (res.ok) {
        removeSessionLocally(sessionId);
        notifySessionsMutated();
        setToast({ message: '会话已注销', type: 'success' });
        setShowPasswordModal(false);
        setSudoAction(null);
      } else if (res.status === 403 && data.error === 'password_required') {
        setSudoAction({ type: 'single', sessionId });
        setShowPasswordModal(true);
      } else if (res.status === 401) {
        return;
      } else {
        if (verifyTokenVal) {
          setPasswordError(data.error || '安全验证失败，请重试');
        } else {
          setToast({ message: data.error || '操作失败', type: 'error' });
        }
      }
    } catch {
      if (verifyTokenVal) {
        setPasswordError('操作失败，请重试');
      } else {
        setToast({ message: '操作失败', type: 'error' });
      }
    } finally {
      setPasswordSubmitting(false);
    }
  };

  const handleRevoke = (sessionId: string, isAppSession = false) => {
    setConfirmModal({
      open: true,
      title: isAppSession ? '下线应用设备' : '注销门户会话',
      message: isAppSession
        ? '确定要下线该应用的这台设备吗？仅会影响该应用登录态，不会影响网页门户或其他应用。'
        : '确定要注销此门户会话吗？该设备将需要重新登录。',
      onConfirm: () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));
        void performRevoke(sessionId);
      },
    });
  };

  const performRevokeAppSessions = async (
    clientId: string,
    appName: string,
    verifyTokenVal?: string,
  ) => {
    if (verifyTokenVal) setPasswordSubmitting(true);
    else setRevokingAppId(clientId);
    setPasswordError('');
    try {
      const res = await fetch(`/api/user/sessions/apps/${encodeURIComponent(clientId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          verify_token: verifyTokenVal || '',
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setAppGroups((prev) => prev.filter((grp) => grp.client_id !== clientId));
        notifySessionsMutated();
        setToast({ message: `已下线「${appName}」的全部独立设备`, type: 'success' });
        setShowPasswordModal(false);
        setSudoAction(null);
      } else if (res.status === 403 && data.error === 'password_required') {
        setSudoAction({ type: 'app', clientId, appName });
        setShowPasswordModal(true);
      } else if (res.status === 401) {
        return;
      } else {
        if (verifyTokenVal) {
          setPasswordError(data.error || '安全验证失败，请重试');
        } else {
          setToast({ message: data.error || '操作失败', type: 'error' });
        }
      }
    } catch {
      if (verifyTokenVal) {
        setPasswordError('操作失败，请重试');
      } else {
        setToast({ message: '操作失败', type: 'error' });
      }
    } finally {
      setRevokingAppId(null);
      setPasswordSubmitting(false);
    }
  };

  const handleRevokeAppSessions = (group: AppSessionGroup) => {
    setConfirmModal({
      open: true,
      title: `下线「${group.app_name}」全部设备`,
      message: `确定要下线「${group.app_name}」当前的 ${group.active_count} 个独立设备会话吗？网页门户及其他应用会话不受影响。`,
      onConfirm: () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));
        void performRevokeAppSessions(group.client_id, group.app_name);
      },
    });
  };

  const handleStepUpVerified = (verifyToken: string) => {
    if (sudoAction?.type === 'single' && sudoAction.sessionId) {
      void performRevoke(sudoAction.sessionId, verifyToken);
    } else if (sudoAction?.type === 'app' && sudoAction.clientId) {
      void performRevokeAppSessions(sudoAction.clientId, sudoAction.appName || sudoAction.clientId, verifyToken);
    } else {
      void performRevokeAll(verifyToken);
    }
  };

  const performRevokeAll = async (verifyTokenVal?: string) => {
    if (verifyTokenVal) setPasswordSubmitting(true);
    else setRevoking(true);
    setPasswordError('');
    try {
      const res = await fetch('/api/user/sessions/revoke-others', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          verify_token: verifyTokenVal || '',
          scope: 'portal',
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setPortalSessions((prev) => prev.filter((s) => s.is_current));
        notifySessionsMutated();
        setToast({ message: '已下线其他网页门户会话', type: 'success' });
        setShowPasswordModal(false);
        setSudoAction(null);
        setPage(1);
      } else if (res.status === 403 && data.error === 'password_required') {
        setSudoAction({ type: 'all' });
        setShowPasswordModal(true);
      } else if (res.status === 401) {
        return;
      } else {
        if (verifyTokenVal) {
          setPasswordError(data.error || '安全验证失败，请重试');
        } else {
          setToast({ message: data.error || '操作失败', type: 'error' });
        }
      }
    } catch {
      if (verifyTokenVal) {
        setPasswordError('操作失败，请重试');
      } else {
        setToast({ message: '操作失败', type: 'error' });
      }
    } finally {
      setRevoking(false);
      setPasswordSubmitting(false);
    }
  };

  const handleRevokeAll = () => {
    const otherPortalCount = portalSessions.filter((s) => !s.is_current).length;
    if (otherPortalCount === 0) {
      setToast({ message: '没有其他网页门户会话', type: 'error' });
      return;
    }

    setConfirmModal({
      open: true,
      title: '下线其他网页门户会话',
      message: `确定要下线除当前浏览器外的 ${otherPortalCount} 个网页门户会话吗？各应用的独立设备会话不受影响。`,
      onConfirm: () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));
        void performRevokeAll();
      },
    });
  };

  if (loading) {
    return <SessionsSkeleton />;
  }

  const otherPortalCount = portalSessions.filter((s) => !s.is_current).length;
  const totalAppSessions = appGroups.reduce((acc, g) => acc + g.active_count, 0);
  const totalActive = portalSessions.length + totalAppSessions;
  const paginatedPortalSessions = paginate(portalSessions, page, pageSize);

  const renderSessionCard = (session: Session, isAppSession: boolean) => {
    const { os } = parseUA(session.user_agent);
    const deviceLabel = formatUA(session.user_agent);
    const isExpanded = Boolean(expandedSessions[session.id]);
    const isExpired = session.expires_at ? new Date(session.expires_at) < new Date() : false;

    return (
      <Card
        key={session.id}
        padding="md"
        className={cn(
          session.is_current && 'ring-1 ring-[var(--accent-border)] bg-[var(--bg-surface)]',
        )}
      >
        <div className="flex flex-wrap items-center gap-4">
          <div
            className={cn(
              'flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--rad-lg-inner)] border',
              session.is_current
                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[var(--ink-3)]',
            )}
          >
            <Icon icon={getDeviceIconName(os, session.client_platform)} width={22} height={22} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15px] font-semibold text-[var(--ink-1)]">
                {deviceLabel}
              </span>
              {isAppSession && (
                <Badge variant="primary" dot={false}>
                  {formatPlatformLabel(session.client_platform)}
                </Badge>
              )}
              {session.is_current ? (
                <Badge variant="success">当前设备</Badge>
              ) : (
                <Badge variant="default">{isAppSession ? '独立应用会话' : '门户会话'}</Badge>
              )}
            </div>

            <div className="tnum mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-[var(--ink-3)]">
              <span className="inline-flex items-center gap-1.5">
                <Icon icon="lucide:globe" width={13} height={13} />
                <span>
                  活跃 IP：
                  <strong className="font-mono font-medium text-[var(--ink-1)]">
                    {session.last_active_ip || session.ip_address}
                  </strong>
                  {session.last_active_location ? ` (${session.last_active_location})` : ''}
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Icon icon="lucide:log-in" width={13} height={13} />
                <span>登录时间：{formatFullTime(session.created_at)}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Icon icon="lucide:clock" width={13} height={13} />
                <span>最后活跃：{formatTime(session.last_active_at)}</span>
              </span>
              {session.expires_at && (
                <span className={cn('inline-flex items-center gap-1.5', isExpired && 'text-[var(--err)]')}>
                  <Icon icon="lucide:calendar-clock" width={13} height={13} />
                  <span>到期：{formatFullTime(session.expires_at)}</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {session.ip_history && session.ip_history.length > 1 && (
              <Button variant="secondary" size="sm" onClick={() => toggleExpand(session.id)}>
                <Icon icon={isExpanded ? 'lucide:chevron-up' : 'lucide:chevron-down'} width={14} height={14} />
                <span>{isExpanded ? '收起轨迹' : 'IP 轨迹'}</span>
              </Button>
            )}
            {!session.is_current && (
              <Button variant="danger-outline" size="sm" onClick={() => handleRevoke(session.id, isAppSession)}>
                下线设备
              </Button>
            )}
          </div>
        </div>

        {session.ip_history && session.ip_history.length > 1 && (
          <Collapsible open={isExpanded}>
            <div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
              <div className="mb-3 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-2)]">
                <Icon icon="lucide:route" width={14} height={14} className="text-[var(--accent)]" />
                <span>会话网络漂移记录</span>
              </div>
              <div className="flex flex-col">
                {session.ip_history.map((hist, index) => (
                  <div key={index} className="flex min-h-[36px] gap-3">
                    <div className="flex w-4 shrink-0 flex-col items-center">
                      <div
                        className={cn(
                          'h-1.5 w-0.5',
                          index === 0 ? 'bg-transparent' : 'bg-[var(--border-hairline)]',
                        )}
                      />
                      <div
                        className={cn(
                          'h-2 w-2 shrink-0 rounded-full',
                          index === 0 ? 'bg-[var(--accent)]' : 'bg-[var(--ink-3)]',
                        )}
                      />
                      <div
                        className={cn(
                          'w-0.5 flex-1',
                          index === session.ip_history!.length - 1
                            ? 'bg-transparent'
                            : 'bg-[var(--border-hairline)]',
                        )}
                      />
                    </div>
                    <div className="tnum flex flex-1 flex-wrap items-center gap-2 pb-2 text-[12px]">
                      <span className="font-mono font-semibold text-[var(--ink-1)]">
                        {hist.ip_address}
                      </span>
                      <span className="text-[var(--ink-2)]">{hist.location || '未知归属地'}</span>
                      <span className="ml-auto font-mono text-[11px] text-[var(--ink-3)]">
                        {formatTime(hist.created_at)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </Collapsible>
        )}
      </Card>
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <ModulesPortal>
        <InfoModule
          title="会话安全"
          items={[
            { icon: 'lucide:layers', hue: 'accent', text: <span>门户会话与<strong>应用独立会话</strong>互不占额</span> },
            { icon: 'lucide:monitor-smartphone', hue: 'accent', text: <span>公共设备登录后<strong>务必登出</strong></span> },
            { icon: 'lucide:map-pin', hue: 'warn', text: <span>不认识的设备或归属地立即下线</span> },
          ]}
        />
        <LinksModule
          title="相关操作"
          links={[
            { href: '/security', icon: 'lucide:key-round', hue: 'accent', label: <span>管理<strong>通行密钥</strong>与 2FA</span> },
            { href: '/authorized-apps', icon: 'lucide:link', hue: 'accent', label: <span>管理<strong>应用授权</strong></span> },
            { href: '/logs', icon: 'lucide:scroll-text', hue: 'accent', label: <span>查看<strong>安全日志</strong></span> },
          ]}
        />
        <ActivityModule />
      </ModulesPortal>

      <PageHeadPortal>
        <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <MobileBackButton />
              <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
                活动会话与设备
              </h1>
              <Badge variant="success">{totalActive} 个活跃会话</Badge>
            </div>
            <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
              网页门户会话与各应用独立设备会话已分区管理，独立下线互不影响
            </p>
          </div>
          {otherPortalCount > 0 && (
            <Button variant="danger-outline" size="sm" onClick={handleRevokeAll} loading={revoking}>
              下线其他门户会话 ({otherPortalCount})
            </Button>
          )}
        </div>
      </PageHeadPortal>

      {loadError && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-3 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-4 py-3 text-[13px] text-[var(--err)]"
        >
          <span>{loadError}</span>
          <Button variant="secondary" size="sm" onClick={() => void fetchSessions()}>
            重试
          </Button>
        </div>
      )}

      {/* 分区一：网页门户会话 */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Icon icon="lucide:globe" width={16} height={16} className="text-[var(--accent)]" />
            <h2 className="text-[15px] font-semibold text-[var(--ink-1)]">网页门户会话</h2>
            <Badge variant="default" dot={false} className="tnum">
              {formatQuotaLabel(portalSessions.length, portalLimit)}
            </Badge>
          </div>
          <span className="text-[12px] text-[var(--ink-3)]">
            仅统计浏览器 SSO 门户主登录态，不占用应用独立额度
          </span>
        </div>

        {portalSessions.length === 0 ? (
          <Card padding="md">
            <EmptyState size="md" title="当前没有活跃的网页门户会话" />
          </Card>
        ) : (
          <div className="flex flex-col gap-3">
            {paginatedPortalSessions.map((session) => renderSessionCard(session, false))}
          </div>
        )}

        {portalSessions.length > pageSize && (
          <Pagination
            page={page}
            total={portalSessions.length}
            pageSize={pageSize}
            onPageChange={setPage}
            unitLabel="个门户会话"
            showPageNumbers={false}
          />
        )}
      </section>

      {/* 分区二：各应用独立会话 */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Icon icon="lucide:smartphone" width={16} height={16} className="text-[var(--accent)]" />
            <h2 className="text-[15px] font-semibold text-[var(--ink-1)]">各应用独立会话</h2>
            <Badge variant="primary" dot={false} className="tnum">
              {appGroups.length} 个应用 · {totalAppSessions} 台设备
            </Badge>
          </div>
          <span className="text-[12px] text-[var(--ink-3)]">
            每个应用单独计数与续签，退出应用不会使浏览器门户掉线
          </span>
        </div>

        {appGroups.length === 0 ? (
          <Card padding="md">
            <EmptyState size="md" title="暂无活跃的应用独立设备会话" />
          </Card>
        ) : (
          <div className="flex flex-col gap-4">
            {appGroups.map((group) => (
              <div
                key={group.client_id}
                className="flex flex-col gap-2.5 rounded-[var(--rad-lg)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/55 p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <AppLogo src={group.app_logo_url} name={group.app_name} size="sm" />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-[14px] font-semibold text-[var(--ink-1)]">
                          {group.app_name}
                        </span>
                        <Badge variant="primary" dot={false} className="tnum">
                          {formatQuotaLabel(group.active_count, group.max_sessions)}
                        </Badge>
                      </div>
                      <div className="truncate font-mono text-[11px] text-[var(--ink-3)]">
                        {group.client_id}
                      </div>
                    </div>
                  </div>

                  <Button
                    variant="danger-outline"
                    size="sm"
                    loading={revokingAppId === group.client_id}
                    onClick={() => handleRevokeAppSessions(group)}
                  >
                    下线该应用全部设备
                  </Button>
                </div>

                <div className="flex flex-col gap-2.5">
                  {group.sessions.map((session) => renderSessionCard(session, true))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}

      <ConfirmDialog
        open={confirmModal.open}
        onClose={() => setConfirmModal((prev) => ({ ...prev, open: false }))}
        title={confirmModal.title}
        message={confirmModal.message}
        onConfirm={confirmModal.onConfirm}
      />

      <Modal
        open={showPasswordModal}
        onClose={() => {
          if (!passwordSubmitting) {
            setShowPasswordModal(false);
            setPasswordError('');
            setSudoAction(null);
          }
        }}
        title="验证您的身份"
        preventCloseOnOverlayClick
      >
        {needsSecurityStepUp({
          ...securityProfile,
          passkeysCount: passkeys.length,
        }) ? (
          <SecurityStepUpForm
            description={
              sudoAction?.type === 'single'
                ? '为保障账号安全，注销该设备会话前需要验证身份。'
                : sudoAction?.type === 'app'
                  ? `为保障账号安全，下线「${sudoAction.appName || sudoAction.clientId}」全部独立设备前需要验证身份。`
                  : '为保障账号安全，下线其他网页门户会话前需要验证身份。'
            }
            hasPassword={securityProfile.hasPassword}
            hasTOTPSecret={securityProfile.hasTOTPSecret}
            emailVerified={securityProfile.emailVerified}
            phoneVerified={securityProfile.phoneVerified}
            email={securityProfile.email}
            phone={securityProfile.phone}
            passkeysCount={passkeys.length}
            initialError={passwordError}
            confirmLabel={passwordSubmitting ? '处理中…' : '验证并注销'}
            onVerified={handleStepUpVerified}
            onCancel={() => {
              if (!passwordSubmitting) {
                setShowPasswordModal(false);
                setPasswordError('');
                setSudoAction(null);
              }
            }}
            showToast={(msg, type) => setToast({ message: msg, type })}
          />
        ) : (
          <div className="flex flex-col gap-4">
            <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">
              当前账号尚未绑定密码、两步验证或通行密钥，可直接继续注销会话。
            </p>
            {passwordError && (
              <div className="rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2 text-[13px] text-[var(--err)]">
                {passwordError}
              </div>
            )}
            <div className="mt-2 flex justify-end gap-2.5">
              <Button
                variant="secondary"
                onClick={() => {
                  setShowPasswordModal(false);
                  setPasswordError('');
                  setSudoAction(null);
                }}
                disabled={passwordSubmitting}
              >
                取消
              </Button>
              <Button
                variant="danger"
                loading={passwordSubmitting}
                onClick={() => handleStepUpVerified('')}
              >
                确认注销
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
