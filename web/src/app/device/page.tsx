'use client';

import { useState, useEffect, useCallback, Suspense, type FormEvent } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import Avatar from '@/components/ui/Avatar';
import { BrandMark } from '@/components/ui/BrandMark';
import Button from '@/components/ui/Button';
import { GoogleProgressBar } from '@/components/ui/GoogleProgressBar';
import M3TextField from '@/components/ui/M3TextField';
import { AuthSplitCardSkeleton } from '@/components/skeleton/AuthSplitCardSkeleton';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { useAuth } from '@/hooks/useAuth';
import { cn, devError } from '@/lib/utils';
import { useBranding } from '@/contexts/BrandingContext';

interface DeviceVerifyInfo {
  user_code: string;
  app_name: string;
  scopes: string[];
  status: string;
  expires_at: string;
}

const scopeLabels: Record<string, string> = {
  openid: '基本身份信息',
  profile: '个人资料（昵称、头像）',
  email: '邮箱地址',
  phone: '手机号码',
  offline_access: '离线访问权限',
};

const scopeIcons: Record<string, string> = {
  openid: 'lucide:badge-check',
  profile: 'lucide:circle-user-round',
  email: 'lucide:mail',
  phone: 'lucide:smartphone',
  offline_access: 'lucide:refresh-cw',
};

function DeviceContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { copyright_text } = useBranding();
  const { user, loading: authLoading } = useAuth();

  const [userCode, setUserCode] = useState(searchParams.get('user_code') || '');
  const [info, setInfo] = useState<DeviceVerifyInfo | null>(null);
  const [fetching, setFetching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<'approved' | 'denied' | null>(null);

  const currentPath = '/device' + (userCode ? `?user_code=${encodeURIComponent(userCode)}` : '');

  const lookup = useCallback(async (code: string) => {
    const cleaned = code.trim();
    if (cleaned.replace(/-/g, '').length !== 8) {
      setError('请输入完整的 8 位设备码（格式：XXXX-XXXX）');
      return;
    }
    setError(null);
    setInfo(null);
    setFetching(true);
    try {
      const res = await fetch(`/api/oauth/device/verify?user_code=${encodeURIComponent(cleaned)}`, {
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data.error === '请求不存在或已过期'
            ? '设备码无效或已过期，请在设备上重新发起'
            : data.error || '查询失败',
        );
      }
      if (data.status !== 'pending') {
        throw new Error(data.status === 'approved' ? '该设备码已被授权' : '该设备码已被处理');
      }
      setInfo(data);
    } catch (err: unknown) {
      devError('设备码查询失败:', err);
      setError(err instanceof Error ? err.message : '查询失败');
    } finally {
      setFetching(false);
    }
  }, []);

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace(`/login?redirect=${encodeURIComponent(currentPath)}`);
    }
  }, [authLoading, user, router, currentPath]);

  useEffect(() => {
    const code = searchParams.get('user_code');
    if (code && user) {
      const timer = window.setTimeout(() => {
        void lookup(code);
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [searchParams, user, lookup]);

  const normalize = (raw: string) => {
    const up = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (up.length > 4) return up.slice(0, 4) + '-' + up.slice(4, 8);
    return up;
  };

  const handleLookupSubmit = (e: FormEvent) => {
    e.preventDefault();
    void lookup(userCode);
  };

  const submit = async (action: 'approve' | 'deny') => {
    if (!info) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/oauth/device/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ user_code: info.user_code }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '操作失败');
      setResult(action === 'approve' ? 'approved' : 'denied');
    } catch (err: unknown) {
      devError('设备授权操作失败:', err);
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  if (authLoading || !user) {
    return <AuthSplitCardSkeleton withHeaderBar />;
  }

  const stageKey = result ? `done-${result}` : info ? 'confirm' : 'input';
  const isBusy = fetching || submitting;
  const displayName = user.display_name || user.username;
  const accountLabel = user.email || `@${user.username}`;

  const leftSubtitle = result
    ? result === 'approved'
      ? '授权已完成，您现在可以返回终端或智能设备继续使用'
      : '已拦截并拒绝本次设备授权请求'
    : info
      ? '确认下方应用与设备码无误后授予访问权限'
      : '输入终端、CLI 或智能设备上显示的 8 位设备码';

  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-between bg-[var(--bg-surface)] px-0 py-0 sm:justify-center sm:bg-[var(--bg-canvas)] sm:px-6 sm:py-8">
      <main className="anim-page-in relative flex w-full max-w-[1040px] flex-1 flex-col overflow-hidden bg-[var(--bg-surface)] sm:flex-initial sm:rounded-[28px] lg:min-h-[416px] sm:dark:ring-1 sm:dark:ring-white/[0.06]">
        <GoogleProgressBar active={isBusy} label="正在处理设备授权" />

        {/* Google 顶部固定协议横线栏 */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-6 py-3.5 sm:px-9">
          <BrandMark size={20} />
          <span className="text-[14px] font-normal text-[var(--ink-2)]">使用 SSO 账号登录</span>
        </div>

        <div
          key={stageKey}
          className={cn(
            'anim-step-forward grid flex-1 grid-cols-1 items-stretch gap-8 p-6 transition-opacity duration-150 sm:p-9 lg:grid-cols-2 lg:gap-12',
            isBusy && 'pointer-events-none select-none opacity-45',
          )}
        >
          {/* 左栏：大标题、动态说明与当前账号胶囊 */}
          <div className="min-w-0">
            <h1 className="text-[32px] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)] sm:text-[36px] sm:leading-[1.222] 2xl:text-[44px] 2xl:leading-[1.182]">
              设备登录授权
            </h1>
            <p className="mt-4 max-w-[32ch] text-[16px] leading-[1.5] text-[var(--ink-1)]">
              {leftSubtitle}
            </p>

            <div className="mt-5">
              <button
                type="button"
                onClick={() => {
                  router.push(`/login?add_account=1&redirect=${encodeURIComponent(currentPath)}`);
                }}
                title="点击添加或切换其他账号"
                className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 pl-1.5 pr-3 text-[13.5px] font-medium text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Avatar
                  src={user.avatar_url}
                  name={displayName}
                  size="sm"
                  className="!h-5 !w-5 !text-[10px]"
                />
                <span className="max-w-[220px] truncate">{accountLabel}</span>
                <Icon
                  icon="lucide:chevron-down"
                  width={14}
                  height={14}
                  className="shrink-0 text-[var(--ink-2)]"
                />
              </button>
            </div>
          </div>

          {/* 右栏：输入设备码 / 核对授权 / 完成态 */}
          <div className="flex w-full min-w-0 flex-col lg:pt-2">
            {result ? (
              <div className="flex flex-1 flex-col justify-between">
                <div
                  className={cn(
                    'flex items-start gap-3.5 rounded-[20px] p-5',
                    result === 'approved'
                      ? 'bg-[var(--ok-soft)]/75 text-[var(--ok)]'
                      : 'bg-[var(--err-soft)]/75 text-[var(--err)]',
                  )}
                >
                  <Icon
                    icon={result === 'approved' ? 'lucide:check-circle-2' : 'lucide:ban'}
                    width={24}
                    height={24}
                    className="mt-0.5 shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-[15.5px] font-medium text-[var(--ink-1)]">
                      {result === 'approved'
                        ? '已授权，请回到您的设备继续'
                        : '已拒绝该设备的登录请求'}
                    </div>
                    <p className="mt-1 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                      {result === 'approved'
                        ? '目标设备将在数秒内自动获取登录凭证，您可以安全关闭此页面。'
                        : '本次授权请求已作废。如非本人发起，建议及时前往安全性与登录检查账号状态。'}
                    </p>
                  </div>
                </div>

                <div className="mt-auto flex justify-end pt-8">
                  <Link
                    href="/home"
                    className="inline-flex h-10 min-w-[112px] items-center justify-center rounded-[var(--rad-pill)] bg-[var(--ink-btn)] px-6 text-[14px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)]"
                  >
                    返回账号中心
                  </Link>
                </div>
              </div>
            ) : info ? (
              <div className="flex flex-1 flex-col justify-between">
                <div className="flex flex-col gap-5">
                  <div className="rounded-[20px] bg-[var(--bg-sunken)]/70 px-5 py-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[12px] text-[var(--ink-3)]">申请接入的应用</div>
                        <div className="mt-0.5 text-[16px] font-medium text-[var(--ink-1)]">
                          {info.app_name}
                        </div>
                      </div>
                      <span className="tnum rounded-[10px] bg-[var(--bg-surface)] px-3.5 py-1.5 font-mono text-[20px] font-bold tracking-[0.14em] text-[var(--accent)] shadow-[var(--shadow-ambient)]">
                        {info.user_code}
                      </span>
                    </div>
                  </div>

                  <div>
                    <h2 className="text-[16px] font-normal text-[var(--ink-1)]">
                      该设备将获得以下权限
                    </h2>
                    <ul className="mt-4 flex flex-col gap-3.5">
                      {info.scopes.map((s) => (
                        <li key={s} className="flex items-center gap-3.5 text-[14px] text-[var(--ink-1)]">
                          <Icon
                            icon={scopeIcons[s] || 'lucide:shield-check'}
                            width={19}
                            height={19}
                            className="shrink-0 text-[var(--ink-2)]"
                          />
                          <span>{scopeLabels[s] || s}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
                    >
                      <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" />
                      <span>{error}</span>
                    </div>
                  )}
                </div>

                <div className="mt-auto grid grid-cols-2 gap-3.5 pt-8">
                  <Button
                    variant="secondary"
                    shape="pill"
                    fullWidth
                    onClick={() => void submit('deny')}
                    disabled={submitting}
                    className="h-11"
                  >
                    拒绝
                  </Button>
                  <Button
                    variant="primary"
                    shape="pill"
                    fullWidth
                    onClick={() => void submit('approve')}
                    loading={submitting}
                    disabled={submitting}
                    className="h-11"
                  >
                    确认授权
                  </Button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleLookupSubmit} noValidate className="flex flex-1 flex-col justify-between">
                <div>
                  <M3TextField
                    label="8 位设备码 (XXXX-XXXX)"
                    name="user_code"
                    autoComplete="off"
                    spellCheck={false}
                    autoCapitalize="characters"
                    enterKeyHint="go"
                    value={userCode}
                    error={error || undefined}
                    onChange={(e) => {
                      setUserCode(normalize(e.target.value));
                      if (error) setError(null);
                    }}
                    maxLength={9}
                    className="tnum font-mono text-[18px] tracking-[0.14em]"
                    autoFocus
                  />
                  <p className="mt-5 text-[13.5px] leading-[1.6] text-[var(--ink-2)]">
                    请确认设备码仅来自您本人正在操作的命令行工具、桌面端或智能终端，切勿输入陌生人发送的代码。
                  </p>
                </div>

                <div className="mt-auto flex flex-wrap items-center justify-end gap-5 pt-8">
                  <Link
                    href="/home"
                    className="rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
                  >
                    取消
                  </Link>
                  <Button
                    type="submit"
                    variant="primary"
                    size="md"
                    disabled={fetching || userCode.replace(/-/g, '').length !== 8}
                    className="h-10 min-w-[88px] px-6"
                  >
                    下一步
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      </main>

      <footer className="flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-3 px-6 pb-[calc(20px+env(safe-area-inset-bottom,0px))] pt-2 text-[12px] text-[var(--ink-3)] sm:mt-4 sm:px-5 sm:pb-0 sm:pt-0">
        <ThemeToggle showLabel placement="top-start" />

        <div className="flex flex-wrap items-center gap-5">
          <a
            href="/.well-known/openid-configuration"
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-[var(--ink-1)]"
          >
            OIDC 发现
          </a>
          <a
            href="/api/docs/ai"
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-[var(--ink-1)]"
          >
            接入文档
          </a>
          <span className="tnum">{copyright_text}</span>
        </div>
      </footer>
    </div>
  );
}

export default function DevicePage() {
  return (
    <Suspense fallback={<AuthSplitCardSkeleton withHeaderBar />}>
      <DeviceContent />
    </Suspense>
  );
}
