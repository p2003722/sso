'use client';

import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import Badge from '@/components/ui/Badge';
import Button from '@/components/ui/Button';
import Select from '@/components/ui/Select';
import Toast from '@/components/ui/Toast';
import SecuritySkeleton from '@/components/skeleton/SecuritySkeleton';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import { InfoModule, LinksModule } from '@/components/layout/modules';
import { formatAuditActionLabel } from '@/lib/audit-labels';
import { readPageCache, writePageCache } from '@/lib/page-cache';
import type { Passkey } from '@/types';
import PasswordModal from '../profile/components/PasswordModal';
import TwoFactorSection from '../profile/components/TwoFactorSection';
import PasskeySection from '../profile/components/PasskeySection';
import BindingSection from '../profile/components/BindingSection';
import CancelAccountModal from '../profile/components/CancelAccountModal';

interface SecurityPageCache {
  username: string;
  email: string;
  phone: string;
  hasPassword: boolean;
  emailVerified: boolean;
  phoneVerified: boolean;
  twoFactorEnabled: boolean;
  hasTOTPSecret: boolean;
  twoFactorMode: 'loose' | 'smart' | 'strict';
  is2FAForced: boolean;
  emailBoundAt: string | null;
  phoneBoundAt: string | null;
  createdAt: string | null;
  passkeys: Passkey[];
  sessionCount: number;
  recentLogs: LogRow[];
  totalLogs: number;
}

interface LogRow {
  id: string;
  action: string;
  metadata?: string;
  location?: string;
  created_at: string;
}

/**
 * 安全性与登录页（严格对标 Google 2026 M3 Expressive 图 6）：
 * - 清爽居中单列（不挂载 ModulesPortal）
 * - 顶部安全状态横幅（满分绿盾 / 未满分 44px 圆环 + 完善下一项按钮）
 * - 分组 1「近期安全性活动」：最近 3 条事件 + 带总数徽章的查看全部链接
 * - 分组 2「您的账号登录选项」：2FA / 验证器 App / 通行密钥 / 账号密码 / 活跃设备与会话
 * - 底部沉底独立微卡：申请注销账号
 */
export default function SecurityPage() {
  const router = useRouter();
  const { user } = useAuth();
  const userId = user?.id;

  const [initialCache] = useState<SecurityPageCache | null>(() => readPageCache<SecurityPageCache>(userId, 'security'));
  const [loading, setLoading] = useState(() => !initialCache);
  const [username, setUsername] = useState(() => initialCache?.username ?? '');
  const [email, setEmail] = useState(() => initialCache?.email ?? '');
  const [phone, setPhone] = useState(() => initialCache?.phone ?? '');
  const [hasPassword, setHasPassword] = useState(() => initialCache?.hasPassword ?? false);
  const [emailVerified, setEmailVerified] = useState(() => initialCache?.emailVerified ?? false);
  const [phoneVerified, setPhoneVerified] = useState(() => initialCache?.phoneVerified ?? false);
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(() => initialCache?.twoFactorEnabled ?? false);
  const [hasTOTPSecret, setHasTOTPSecret] = useState(() => initialCache?.hasTOTPSecret ?? false);
  const [twoFactorMode, setTwoFactorMode] = useState<'loose' | 'smart' | 'strict'>(() => initialCache?.twoFactorMode ?? 'strict');
  const [is2FAForced, setIs2FAForced] = useState(() => initialCache?.is2FAForced ?? false);
  const [emailBoundAt, setEmailBoundAt] = useState<string | null>(() => initialCache?.emailBoundAt ?? null);
  const [phoneBoundAt, setPhoneBoundAt] = useState<string | null>(() => initialCache?.phoneBoundAt ?? null);
  const [createdAt, setCreatedAt] = useState<string | null>(() => initialCache?.createdAt ?? null);
  const [passkeys, setPasskeys] = useState<Passkey[]>(() => initialCache?.passkeys ?? []);
  const [sessionCount, setSessionCount] = useState<number>(() => initialCache?.sessionCount ?? 0);
  const [recentLogs, setRecentLogs] = useState<LogRow[]>(() => initialCache?.recentLogs ?? []);
  const [totalLogs, setTotalLogs] = useState<number>(() => initialCache?.totalLogs ?? 0);

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  // 弹窗控制
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [show2FASetupModal, setShow2FASetupModal] = useState(false);
  const [show2FADisableModal, setShow2FADisableModal] = useState(false);
  const [showPasskeyModal, setShowPasskeyModal] = useState(false);
  const [passkeyInitialRegMethod, setPasskeyInitialRegMethod] = useState('');
  const [showBindModal, setShowBindModal] = useState(false);
  const [bindModalType, setBindModalType] = useState<'email' | 'phone'>('email');
  const [showUnbindModal, setShowUnbindModal] = useState(false);
  const [unbindType, setUnbindType] = useState<'email' | 'phone' | 'totp'>('totp');
  const [unbindAction, setUnbindAction] = useState<'unbind' | 'change'>('unbind');
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelVerifyType, setCancelVerifyType] = useState<'email' | 'sms' | 'totp'>('email');

  const showToast = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
  }, []);

  const fetchData = useCallback(async () => {
    try {
      const profileRes = await fetch('/api/user/profile', { credentials: 'include' });
      if (!profileRes.ok) {
        if (profileRes.status === 401) {
          return;
        }
        const errData = await profileRes.json().catch(() => ({}));
        showToast((errData as { error?: string }).error || '加载安全信息失败，请稍后重试', 'error');
        return;
      }
      const p = await profileRes.json();
      setUsername(p.username || '');
      setEmail(p.email || '');
      setPhone(p.phone || '');
      setHasPassword(Boolean(p.has_password));
      setEmailVerified(Boolean(p.email_verified));
      setPhoneVerified(Boolean(p.phone_verified));
      setTwoFactorEnabled(Boolean(p.two_factor_enabled));
      setHasTOTPSecret(Boolean(p.has_totp_secret));
      setTwoFactorMode(p.two_factor_mode || 'strict');
      setIs2FAForced(Boolean(p.is_2fa_forced));
      setEmailBoundAt(p.email_bound_at || null);
      setPhoneBoundAt(p.phone_bound_at || null);
      setCreatedAt(p.created_at || null);

      const [passkeysRes, sessionsRes, logsRes] = await Promise.all([
        fetch('/api/user/passkeys', { credentials: 'include' }),
        fetch('/api/user/sessions', { credentials: 'include' }),
        fetch('/api/user/logs?page=1&page_size=3', { credentials: 'include' }),
      ]);
      let nextPasskeys: Passkey[] = [];
      let nextSessionCount = 0;
      let nextLogs: LogRow[] = [];
      let nextTotalLogs = 0;
      if (passkeysRes.ok) {
        const d = await passkeysRes.json();
        nextPasskeys = Array.isArray(d) ? d : [];
        setPasskeys(nextPasskeys);
      }
      if (sessionsRes.ok) {
        const d = await sessionsRes.json();
        nextSessionCount = Array.isArray(d.sessions) ? d.sessions.length : 0;
        setSessionCount(nextSessionCount);
      }
      if (logsRes.ok) {
        const d = await logsRes.json();
        nextLogs = Array.isArray(d.logs) ? d.logs : [];
        nextTotalLogs = typeof d.total === 'number' ? d.total : 0;
        setRecentLogs(nextLogs);
        setTotalLogs(nextTotalLogs);
      }
      writePageCache<SecurityPageCache>(userId, 'security', {
        username: p.username || '',
        email: p.email || '',
        phone: p.phone || '',
        hasPassword: Boolean(p.has_password),
        emailVerified: Boolean(p.email_verified),
        phoneVerified: Boolean(p.phone_verified),
        twoFactorEnabled: Boolean(p.two_factor_enabled),
        hasTOTPSecret: Boolean(p.has_totp_secret),
        twoFactorMode: p.two_factor_mode || 'strict',
        is2FAForced: Boolean(p.is_2fa_forced),
        emailBoundAt: p.email_bound_at || null,
        phoneBoundAt: p.phone_bound_at || null,
        createdAt: p.created_at || null,
        passkeys: nextPasskeys,
        sessionCount: nextSessionCount,
        recentLogs: nextLogs,
        totalLogs: nextTotalLogs,
      });
    } catch {
      // 静默忽略网络抖动
    } finally {
      setLoading(false);
    }
  }, [userId, showToast]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchData]);

  useEffect(() => {
    const onPullRefresh = (event: Event) => {
      event.preventDefault();
      const done = (event as CustomEvent<{ done?: () => void }>).detail?.done;
      void fetchData().finally(() => done?.());
    };
    window.addEventListener('sso:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('sso:pull-refresh', onPullRefresh);
  }, [fetchData]);

  const handleUpdateTwoFactorMode = async (mode: 'loose' | 'smart' | 'strict') => {
    try {
      const res = await fetch('/api/user/profile/2fa-mode', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ mode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '更新失败');
      setTwoFactorMode(mode);
      showToast('两步验证策略已更新', 'success');
      void fetchData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新失败，请重试', 'error');
    }
  };

  const handleEnable2FAAndSetMode = async (mode: 'smart' | 'strict') => {
    try {
      const enableRes = await fetch('/api/auth/2fa/enable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });
      const enableData = await enableRes.json();
      if (!enableRes.ok) throw new Error(enableData.error || '开启两步验证失败');

      const modeRes = await fetch('/api/user/profile/2fa-mode', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ mode }),
      });
      const modeData = await modeRes.json();
      if (!modeRes.ok) throw new Error(modeData.error || '设置验证策略失败');

      setTwoFactorMode(mode);
      showToast('两步验证已开启并更新策略', 'success');
      void fetchData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '开启失败，请重试', 'error');
    }
  };

  const openPasskeyManage = () => {
    let firstMethod = '';
    if (hasTOTPSecret) firstMethod = 'totp';
    else if (phoneVerified && phone) firstMethod = 'phone';
    else if (emailVerified && email) firstMethod = 'email';
    setPasskeyInitialRegMethod(firstMethod);
    setShowPasskeyModal(true);
  };

  const isBindingTimeValid = (boundAt: string | null, creationTime: string | null) => {
    const t = boundAt || creationTime;
    if (!t) return false;
    return Date.now() - new Date(t).getTime() >= 3 * 24 * 60 * 60 * 1000;
  };

  const openCancelModal = () => {
    if (hasTOTPSecret) setCancelVerifyType('totp');
    else if (emailVerified && isBindingTimeValid(emailBoundAt, createdAt)) setCancelVerifyType('email');
    else if (phoneVerified && isBindingTimeValid(phoneBoundAt, createdAt)) setCancelVerifyType('sms');
    else setCancelVerifyType('email');
    setShowCancelModal(true);
  };

  const isSuperAdmin =
    username === 'admin' ||
    email === 'admin@sso.local' ||
    Boolean(user?.is_super_admin);

  const completedCount = [
    hasPassword,
    Boolean(email && emailVerified),
    Boolean(phone && phoneVerified),
    twoFactorEnabled,
    passkeys.length > 0,
  ].filter(Boolean).length;
  const securityScore = completedCount * 20;
  const remaining = 5 - completedCount;

  const handleQuickImprove = () => {
    if (!hasPassword) {
      setShowPasswordModal(true);
    } else if (!email || !emailVerified) {
      setBindModalType('email');
      setShowBindModal(true);
    } else if (!phone || !phoneVerified) {
      setBindModalType('phone');
      setShowBindModal(true);
    } else if (!twoFactorEnabled) {
      setShow2FASetupModal(true);
    } else if (passkeys.length === 0) {
      openPasskeyManage();
    }
  };

  const is2FAActive = (twoFactorEnabled && twoFactorMode !== 'loose') || is2FAForced;

  if (loading) {
    return <SecuritySkeleton />;
  }

  const ringOffset = 113.1 * (1 - securityScore / 100);

  return (
    <div className={initialCache ? 'flex w-full flex-col gap-5 pb-8' : 'anim-content-reveal flex w-full flex-col gap-5 pb-8'}>
      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}

      <PageHeadPortal>
        <div className="pb-1">
          <div className="flex items-center gap-2">
            <MobileBackButton />
            <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
              安全性与登录
            </h1>
          </div>
          <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
            管理密码、两步验证、通行密钥与近期安全活动
          </p>
        </div>
      </PageHeadPortal>

      <ModulesPortal>
        <InfoModule
          title="账号安全建议"
          items={[
            {
              icon: 'lucide:shield-check',
              hue: 'accent',
              text: <span>开启<strong>两步验证</strong>可防止密码泄露引发的盗号风险</span>,
            },
            {
              icon: 'lucide:fingerprint',
              hue: 'accent',
              text: <span>绑定<strong>通行密钥</strong>后支持生物识别免密快速登录</span>,
            },
            {
              icon: 'lucide:monitor-smartphone',
              hue: 'warn',
              text: <span>定期检查并下线不认识的登录设备与会话</span>,
            },
          ]}
        />
        <LinksModule
          title="快捷入口"
          links={[
            { href: '/logs', icon: 'lucide:scroll-text', hue: 'accent', label: <span>查看<strong>安全日志</strong></span> },
            { href: '/sessions', icon: 'lucide:monitor-smartphone', hue: 'accent', label: <span>管理<strong>设备与会话</strong></span> },
            { href: '/profile', icon: 'lucide:user-round', hue: 'accent', label: <span>返回<strong>个人信息</strong></span> },
          ]}
        />
      </ModulesPortal>

      {/* 顶部安全状态横幅（满分绿盾 / 未满分 44px 圆环） */}
      <div className="m3-seg-card flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="flex min-w-0 items-center gap-4">
          {securityScore === 100 ? (
            <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--ok-soft)] text-[var(--ok)]">
              <Icon icon="lucide:shield-check" width={22} height={22} />
            </span>
          ) : (
            <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
              <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true" className="-rotate-90">
                <circle
                  cx="22"
                  cy="22"
                  r="18"
                  fill="none"
                  stroke="var(--border-hairline)"
                  strokeWidth="4"
                />
                <circle
                  cx="22"
                  cy="22"
                  r="18"
                  fill="none"
                  stroke={securityScore >= 60 ? 'var(--accent)' : 'var(--warn)'}
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeDasharray="113.1"
                  strokeDashoffset={ringOffset}
                  className="anim-score-ring"
                  style={{ '--score-offset': ringOffset } as CSSProperties}
                />
              </svg>
              <span className="tnum absolute text-[11px] font-semibold text-[var(--ink-1)]">
                {securityScore}
              </span>
            </div>
          )}

          <div className="min-w-0">
            <div className="text-[15px] font-medium text-[var(--ink-1)]">
              {securityScore === 100
                ? '让您的账号安全无虞'
                : `还有 ${remaining} 项安全设置可以完善`}
            </div>
            <div className="mt-0.5 text-[13px] text-[var(--ink-2)]">
              {securityScore === 100
                ? '安全检查已通过全部 5 项核验'
                : '完善密码、邮箱、手机、两步验证与通行密钥以提升防护等级'}
            </div>
          </div>
        </div>

        {securityScore < 100 && (
          <Button variant="primary" size="sm" onClick={handleQuickImprove}>
            完善下一项
          </Button>
        )}
      </div>

      {/* 分组 1：近期安全性活动 */}
      <section className="mt-7">
        <h2 className="mb-3 text-[16px] font-medium text-[var(--ink-1)]">近期安全性活动</h2>
        <div className="m3-seg-list">
          {recentLogs.length === 0 ? (
            <div className="m3-seg-item px-5 py-4 text-[13.5px] text-[var(--ink-3)]">
              暂无近期安全记录
            </div>
          ) : (
            recentLogs.map((log) => (
              <div key={log.id} className="m3-seg-item flex items-center justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium text-[var(--ink-1)]">
                    {formatAuditActionLabel(log.action, log.metadata)}
                  </div>
                  <div className="tnum mt-0.5 text-[12.5px] text-[var(--ink-3)]">
                    {new Date(log.created_at).toLocaleString('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                    {log.location ? ` · ${log.location}` : ''}
                  </div>
                </div>
              </div>
            ))
          )}

          <Link
            href="/logs"
            className="m3-seg-item group flex items-center justify-between gap-3 px-5 py-3.5 text-[14px] font-medium text-[var(--ink-1)] transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
          >
            <span>查看全部安全活动</span>
            <span className="tnum inline-flex h-6 min-w-6 items-center justify-center rounded-[8px] border border-[var(--border-default)] px-2 text-[12px] font-medium text-[var(--ink-2)] transition-transform duration-150 group-hover:translate-x-0.5">
              {totalLogs}
            </span>
          </Link>
        </div>
      </section>

      {/* 分组 2：您的账号登录选项 */}
      <section className="mt-7">
        <h2 className="mb-1 text-[16px] font-medium text-[var(--ink-1)]">您的账号登录选项</h2>
        <p className="mb-3 text-[13px] text-[var(--ink-3)]">
          请务必及时更新这些信息，确保您始终能安全访问自己的账号
        </p>

        <div className="m3-seg-list">
          {/* 两步验证 (2FA) */}
          <div className="m3-seg-item flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <div className="flex min-w-0 flex-1 items-start gap-4">
              <Icon icon="lucide:shield" width={20} height={20} className="mt-0.5 shrink-0 text-[var(--ink-2)]" />
              <div className="min-w-0">
                <div className="text-[14.5px] font-medium text-[var(--ink-1)]">两步验证 (2FA)</div>
                <div className="mt-1.5">
                  <Badge variant={is2FAActive ? 'success' : 'default'}>
                    {is2FAActive
                      ? is2FAForced
                        ? '已启用 · 管理员强制'
                        : twoFactorMode === 'smart'
                          ? '已启用 · 智能模式'
                          : '已启用 · 严格模式'
                      : '已关闭'}
                  </Badge>
                </div>
              </div>
            </div>

            <div className="w-full shrink-0 sm:w-[180px]">
              <Select
                options={[
                  !is2FAForced && { value: 'off', label: '已关闭 (登录免验)' },
                  { value: 'smart', label: '智能模式 (异地验证)' },
                  { value: 'strict', label: '严格模式 (每次验证)' },
                ].filter(Boolean) as { value: string; label: string }[]}
                value={
                  is2FAForced
                    ? !twoFactorEnabled || twoFactorMode === 'loose'
                      ? 'smart'
                      : twoFactorMode
                    : !twoFactorEnabled || twoFactorMode === 'loose'
                      ? 'off'
                      : twoFactorMode
                }
                onChange={(val) => {
                  if (val === 'off') {
                    if (twoFactorEnabled && twoFactorMode !== 'loose') {
                      setShow2FADisableModal(true);
                    }
                  } else if (val === 'smart' || val === 'strict') {
                    if (!twoFactorEnabled || twoFactorMode === 'loose') {
                      if (!hasTOTPSecret && !phoneVerified && !emailVerified) {
                        showToast('请先绑定邮箱、手机或验证器 App 后再启用两步验证', 'error');
                        return;
                      }
                      void handleEnable2FAAndSetMode(val);
                    } else {
                      void handleUpdateTwoFactorMode(val);
                    }
                  }
                }}
                className="!h-9 text-[12.5px]"
              />
            </div>
          </div>

          {/* 验证器 App (TOTP) */}
          <div className="m3-seg-item flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <div className="flex min-w-0 flex-1 items-start gap-4">
              <Icon icon="lucide:key-square" width={20} height={20} className="mt-0.5 shrink-0 text-[var(--ink-2)]" />
              <div className="min-w-0">
                <div className="text-[14.5px] font-medium text-[var(--ink-1)]">验证器 App (TOTP)</div>
                <div className="mt-1.5">
                  <Badge variant={hasTOTPSecret ? 'success' : 'default'}>
                    {hasTOTPSecret ? '已绑定' : '未绑定'}
                  </Badge>
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {hasTOTPSecret ? (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setUnbindType('totp');
                      setUnbindAction('change');
                      setShowUnbindModal(true);
                    }}
                  >
                    更换
                  </Button>
                  <Button
                    variant="danger-outline"
                    size="sm"
                    onClick={() => {
                      setUnbindType('totp');
                      setUnbindAction('unbind');
                      setShowUnbindModal(true);
                    }}
                  >
                    解绑
                  </Button>
                </>
              ) : (
                <Button variant="secondary" size="sm" onClick={() => setShow2FASetupModal(true)}>
                  绑定
                </Button>
              )}
            </div>
          </div>

          {/* 通行密钥和安全密钥 */}
          <button
            type="button"
            onClick={openPasskeyManage}
            className="m3-seg-item group flex w-full cursor-pointer items-center gap-4 px-5 py-4 text-left transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
          >
            <Icon icon="lucide:fingerprint" width={20} height={20} className="shrink-0 text-[var(--ink-2)]" />
            <div className="min-w-0 flex-1">
              <div className="text-[14.5px] font-medium text-[var(--ink-1)]">通行密钥和安全密钥</div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {passkeys.length > 0 ? (
                  <Badge variant="primary">{passkeys.length} 个通行密钥</Badge>
                ) : (
                  <span className="text-[13px] text-[var(--ink-3)]">尚未添加通行密钥</span>
                )}
              </div>
            </div>
            <Icon icon="lucide:chevron-right" width={18} height={18} className="shrink-0 text-[var(--ink-3)] transition-transform duration-150 group-hover:translate-x-0.5" />
          </button>

          {/* 账号密码 */}
          <button
            type="button"
            onClick={() => setShowPasswordModal(true)}
            className="m3-seg-item group flex w-full cursor-pointer items-center gap-4 px-5 py-4 text-left transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
          >
            <Icon icon="lucide:lock-keyhole" width={20} height={20} className="shrink-0 text-[var(--ink-2)]" />
            <div className="min-w-0 flex-1">
              <div className="text-[14.5px] font-medium text-[var(--ink-1)]">账号密码</div>
              <div className="mt-0.5 text-[13px] text-[var(--ink-2)]">
                {hasPassword ? '已设置 · 点击修改登录密码' : '尚未设置 · 点击立即设置'}
              </div>
            </div>
            <Icon icon="lucide:chevron-right" width={18} height={18} className="shrink-0 text-[var(--ink-3)] transition-transform duration-150 group-hover:translate-x-0.5" />
          </button>

          {/* 活跃设备与会话 */}
          <Link
            href="/sessions"
            className="m3-seg-item group flex w-full items-center gap-4 px-5 py-4 transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
          >
            <Icon icon="lucide:monitor-smartphone" width={20} height={20} className="shrink-0 text-[var(--ink-2)]" />
            <div className="min-w-0 flex-1">
              <div className="text-[14.5px] font-medium text-[var(--ink-1)]">活跃设备与会话</div>
              <div className="tnum mt-0.5 text-[13px] text-[var(--ink-2)]">
                当前共 {sessionCount} 个活跃会话，点击查看并随时下线陌生设备
              </div>
            </div>
            <Icon icon="lucide:chevron-right" width={18} height={18} className="shrink-0 text-[var(--ink-3)] transition-transform duration-150 group-hover:translate-x-0.5" />
          </Link>
        </div>
      </section>

      {/* 底部沉底独立微卡：申请注销账号 */}
      <div className="m3-seg-card mt-8 flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="min-w-0 flex-1">
          <div className="text-[14.5px] font-medium text-[var(--err)]">申请注销账号</div>
          <div className="mt-0.5 text-[13px] text-[var(--ink-3)]">
            提交后账号将进入冷静期，可通过登录恢复或到期永久清除
          </div>
        </div>
        <Button
          variant="danger-outline"
          size="sm"
          disabled={isSuperAdmin}
          onClick={openCancelModal}
        >
          申请注销账号
        </Button>
      </div>

      {/* 复用全部既有安全操作弹窗 */}
      <PasswordModal
        isOpen={showPasswordModal}
        onClose={() => setShowPasswordModal(false)}
        hasPassword={hasPassword}
        showToast={showToast}
        onSuccess={() => void fetchData()}
      />

      <TwoFactorSection
        showSetupModal={show2FASetupModal}
        onCloseSetupModal={() => setShow2FASetupModal(false)}
        showDisableModal={show2FADisableModal}
        onCloseDisableModal={() => setShow2FADisableModal(false)}
        hasPassword={hasPassword}
        hasTOTPSecret={hasTOTPSecret}
        emailVerified={emailVerified}
        phoneVerified={phoneVerified}
        email={email}
        phone={phone}
        passkeys={passkeys}
        showToast={showToast}
        onSuccess={() => void fetchData()}
      />

      <PasskeySection
        showManageModal={showPasskeyModal}
        onCloseManageModal={() => setShowPasskeyModal(false)}
        hasPassword={hasPassword}
        hasTOTPSecret={hasTOTPSecret}
        emailVerified={emailVerified}
        phoneVerified={phoneVerified}
        email={email}
        phone={phone}
        passkeys={passkeys}
        showToast={showToast}
        onSuccess={() => void fetchData()}
        initialRegMethod={passkeyInitialRegMethod}
      />

      <BindingSection
        showBindModal={showBindModal}
        onCloseBindModal={() => setShowBindModal(false)}
        bindModalType={bindModalType}
        bindModalAction="bind"
        showUnbindModal={showUnbindModal}
        onCloseUnbindModal={() => setShowUnbindModal(false)}
        unbindType={unbindType}
        unbindAction={unbindAction}
        hasPassword={hasPassword}
        hasTOTPSecret={hasTOTPSecret}
        emailVerified={emailVerified}
        phoneVerified={phoneVerified}
        email={email}
        phone={phone}
        passkeys={passkeys}
        showToast={showToast}
        onSuccess={() => void fetchData()}
        onUnbindChangeComplete={(type) => {
          setShowUnbindModal(false);
          if (type === 'totp') setShow2FASetupModal(true);
        }}
      />

      <CancelAccountModal
        isOpen={showCancelModal}
        onClose={() => setShowCancelModal(false)}
        email={email}
        phone={phone}
        hasPassword={hasPassword}
        emailVerified={emailVerified}
        phoneVerified={phoneVerified}
        hasTOTPSecret={hasTOTPSecret}
        emailBoundAt={emailBoundAt}
        phoneBoundAt={phoneBoundAt}
        createdAt={createdAt}
        passkeys={passkeys}
        initialVerifyType={cancelVerifyType}
        showToast={showToast}
        onSuccess={() => router.replace('/login')}
      />
    </div>
  );
}
