'use client';

import { useState, useEffect, useCallback, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import Avatar from '@/components/ui/Avatar';
import { BrandMark } from '@/components/ui/BrandMark';
import { GoogleProgressBar } from '@/components/ui/GoogleProgressBar';
import Spinner from '@/components/ui/Spinner';
import { AuthSplitCardSkeleton } from '@/components/skeleton/AuthSplitCardSkeleton';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { useAuth } from '@/hooks/useAuth';
import { cn, devError, isCustomAppScheme, sanitizeAuthErrorParam } from '@/lib/utils';
import { useBranding } from '@/contexts/BrandingContext';
import type { WeChatMiniProgramWindow } from '@/types';

type ConsentStep = 'select_account' | 'confirm';

interface UserInfo {
  id?: string;
  name?: string;
  preferred_username?: string;
  avatar_url?: string;
  email?: string;
}

interface ConsentData {
  client_id: string;
  app_name: string;
  app_icon_url?: string;
  app_homepage_url?: string;
  app_domain?: string;
  already_consented?: boolean;
  scopes: string[];
  redirect_uri?: string;
  state?: string;
  from?: string;
  user?: UserInfo;
}

const GOOGLE_OUTLINE_PILL_CLASS =
  'inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-5 text-[14px] font-medium text-[var(--accent)] transition-[background-color,border-color,transform] duration-150 hover:bg-[var(--accent-soft)]/45 active:scale-[0.985] disabled:pointer-events-none disabled:opacity-50 dark:bg-transparent dark:hover:bg-[var(--accent-soft)]/30';

const GOOGLE_PRIMARY_PILL_CLASS =
  'inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-transparent bg-[var(--ink-btn)] px-5 text-[14px] font-medium text-[var(--on-ink-btn)] transition-[background-color,transform] duration-150 hover:bg-[var(--accent-hover)] active:scale-[0.985] disabled:pointer-events-none disabled:opacity-50';

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function buildScopeItems(scopes: string[], user: UserInfo | null) {
  const unique = Array.from(new Set(scopes.length > 0 ? scopes : ['openid', 'profile', 'email']));
  const hasDetail = unique.some((s) => s !== 'openid');
  const filtered = hasDetail ? unique.filter((s) => s !== 'openid') : unique;

  return filtered.map((scope) => {
    if (scope === 'profile') {
      return {
        key: scope,
        icon: 'lucide:circle-user-round',
        primary: user?.name || user?.preferred_username || '个人资料',
        secondary: '名称和个人资料照片',
      };
    }
    if (scope === 'email') {
      return {
        key: scope,
        icon: 'lucide:mail',
        primary: user?.email || '已绑定电子邮箱',
        secondary: '邮箱',
      };
    }
    if (scope === 'phone') {
      return {
        key: scope,
        icon: 'lucide:smartphone',
        primary: '手机号码',
        secondary: '用于验证与联系的绑定手机号',
      };
    }
    if (scope === 'offline_access') {
      return {
        key: scope,
        icon: 'lucide:refresh-cw',
        primary: '保持离线访问权限',
        secondary: '在您未直接操作时维持登录授权状态',
      };
    }
    if (scope === 'openid') {
      return {
        key: scope,
        icon: 'lucide:badge-check',
        primary: '基本身份标识',
        secondary: '用于识别您的统一账号主键',
      };
    }
    return {
      key: scope,
      icon: 'lucide:shield-check',
      primary: scope,
      secondary: '应用请求的扩展访问权限',
    };
  });
}

function ConsentContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { copyright_text } = useBranding();
  const { user: authUser, accounts, maxAccounts, switchingAccount, switchAccount } = useAuth();
  const consentToken = searchParams.get('consent_token') || '';
  const fromParam = searchParams.get('from') || '';
  const clientId = searchParams.get('client_id');
  const queryError = sanitizeAuthErrorParam(searchParams.get('error'));
  const stepParam = searchParams.get('step') || '';
  const isFromLogin = searchParams.get('from_login') === '1';
  const promptParam = (searchParams.get('prompt') || '').toLowerCase();
  const hasAuthParams = Boolean(clientId || consentToken);

  const isMiniappHint = fromParam === 'miniapp' || consentToken.length > 0;
  const shouldStartOnPicker =
    !isMiniappHint &&
    !isFromLogin &&
    (stepParam === 'select_account' || promptParam.split(/\s+/).includes('select_account'));

  const [step, setStep] = useState<ConsentStep>(shouldStartOnPicker ? 'select_account' : 'confirm');
  const [direction, setDirection] = useState<'forward' | 'backward'>('forward');
  const [exiting, setExiting] = useState(false);
  const [hasNavigated, setHasNavigated] = useState(false);
  const [stepBusy, setStepBusy] = useState(false);

  const [consent, setConsent] = useState<ConsentData | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchingInfo, setFetchingInfo] = useState(hasAuthParams);
  const [error, setError] = useState<string | null>(
    () => queryError || (!hasAuthParams ? '缺少授权参数 (client_id 或 consent_token)' : null),
  );
  const [success, setSuccess] = useState<string | null>(null);
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);
  const [submittingAction, setSubmittingAction] = useState<'approve' | 'deny' | null>(null);

  const isMiniapp = isMiniappHint || consent?.from === 'miniapp';
  const effectiveStep: ConsentStep = isMiniapp ? 'confirm' : step;
  const isCustomSchemeRedirect = !isMiniapp && isCustomAppScheme(consent?.redirect_uri);
  const useNativeFormRedirect = !isMiniapp && Boolean(consent?.redirect_uri) && !isCustomSchemeRedirect;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isWeChatEnv = isMiniappHint || /MicroMessenger|miniProgram/i.test(window.navigator.userAgent);
    if (!isWeChatEnv) return;
    const script = document.createElement('script');
    script.src = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js';
    script.async = true;
    document.body.appendChild(script);
    return () => {
      if (document.body.contains(script)) {
        document.body.removeChild(script);
      }
    };
  }, [isMiniappHint]);

  const loadConsentInfo = useCallback(async () => {
    if (!hasAuthParams) return;
    try {
      const res = await fetch(`/api/oauth/consent?${searchParams.toString()}`, {
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || '获取授权信息失败');
      }
      if (data.data) {
        setConsent(data.data);
        // 保留 URL 携带的 queryError，避免被 200 响应静默清空
        if (!queryError) {
          setError(null);
        }
      }
    } catch (err: unknown) {
      devError('获取授权信息失败:', err);
      setError(err instanceof Error ? err.message : '获取授权信息失败，请返回重试');
    } finally {
      setFetchingInfo(false);
    }
  }, [hasAuthParams, queryError, searchParams]);

  useEffect(() => {
    if (!hasAuthParams) {
      return;
    }
    const timer = window.setTimeout(() => {
      void loadConsentInfo();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [hasAuthParams, loadConsentInfo]);

  const handleSelectAccount = async (targetUserId: string) => {
    if (stepBusy || loading || switchingAccount) return;
    setError(null);
    setStepBusy(true);
    try {
      const currentActorId = consent?.user?.id || authUser?.id;
      const switchTask =
        targetUserId && targetUserId !== currentActorId
          ? (async () => {
              await switchAccount(targetUserId);
              await loadConsentInfo();
            })()
          : Promise.resolve();
      await Promise.all([switchTask, delayMs(650)]);
      setDirection('forward');
      setHasNavigated(true);
      setExiting(true);
      await delayMs(180);
      setStep('confirm');
      setExiting(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '切换账号失败，请重试');
    } finally {
      setStepBusy(false);
    }
  };

  const handleBackToPicker = async () => {
    if (isMiniapp || stepBusy || loading || switchingAccount) return;
    setError(null);
    setStepBusy(true);
    await delayMs(320);
    setDirection('backward');
    setHasNavigated(true);
    setExiting(true);
    await delayMs(180);
    setStep('select_account');
    setExiting(false);
    setStepBusy(false);
  };

  const handleConsentAddAccount = () => {
    if (stepBusy || loading || switchingAccount) return;
    const cleanParams = new URLSearchParams(searchParams.toString());
    cleanParams.delete('step');
    cleanParams.delete('from_login');
    const authRedirect = `/api/oauth/authorize${cleanParams.toString() ? `?${cleanParams.toString()}` : ''}`;
    router.push(`/login?add_account=1&redirect=${encodeURIComponent(authRedirect)}`);
  };

  const isSafeCallbackTarget = (raw: string): boolean => {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    if (/^https?:\/\//i.test(trimmed)) return true;
    return isCustomAppScheme(trimmed);
  };

  const handleApprove = async () => {
    if (!consent || loading) return;
    setLoading(true);
    setSubmittingAction('approve');
    setError(null);
    let redirecting = false;
    try {
      const res = await fetch('/api/oauth/consent/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          client_id: consent.client_id,
          consent_token: consentToken,
          scopes: consent.scopes,
          state: consent.state,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || '授权失败');
      }

      if (isMiniapp) {
        redirecting = true;
        setSuccess('授权成功，正在返回微信小程序…');
        setTimeout(() => {
          const wx = typeof window !== 'undefined' ? (window as WeChatMiniProgramWindow).wx : undefined;
          if (wx && wx.miniProgram) {
            wx.miniProgram.navigateBack({ delta: 1 });
          }
        }, 500);
      } else {
        const targetUrl = data.data?.redirect_url as string | undefined;
        if (targetUrl && isSafeCallbackTarget(targetUrl)) {
          redirecting = true;
          setSuccess('授权成功，正在返回应用…');
          setHandoffUrl(targetUrl);
          window.location.replace(targetUrl);
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '确认授权失败，请重试');
    } finally {
      if (!redirecting) {
        setSubmittingAction(null);
        setLoading(false);
      }
    }
  };

  const handleDeny = async () => {
    if (!consent || loading) return;
    setLoading(true);
    setSubmittingAction('deny');
    setError(null);
    let redirecting = false;
    try {
      const res = await fetch('/api/oauth/consent/deny', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          client_id: consent.client_id,
          consent_token: consentToken,
          state: consent.state,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || '拒绝授权操作失败');
      }

      if (isMiniapp) {
        redirecting = true;
        setSuccess('已拒绝授权，正在返回微信小程序…');
        setTimeout(() => {
          const wx = typeof window !== 'undefined' ? (window as WeChatMiniProgramWindow).wx : undefined;
          if (wx && wx.miniProgram) {
            wx.miniProgram.navigateBack({ delta: 1 });
          }
        }, 500);
      } else {
        const targetUrl = data.data?.redirect_url as string | undefined;
        if (targetUrl && isSafeCallbackTarget(targetUrl)) {
          redirecting = true;
          setSuccess('已拒绝授权，正在返回应用…');
          setHandoffUrl(targetUrl);
          window.location.replace(targetUrl);
        }
      }
    } catch (err: unknown) {
      devError('拒绝授权失败:', err);
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      if (!redirecting) {
        setSubmittingAction(null);
        setLoading(false);
      }
    }
  };

  const displayUser: UserInfo | null =
    consent?.user ||
    (authUser
      ? {
          id: authUser.id,
          name: authUser.display_name || authUser.username,
          avatar_url: authUser.avatar_url,
          email: authUser.email,
          preferred_username: authUser.username,
        }
      : null);

  const pickerAccounts =
    accounts.length > 0
      ? accounts
      : displayUser
        ? [
            {
              user_id: displayUser.id || '',
              username: displayUser.preferred_username || displayUser.name || '',
              display_name: displayUser.name || displayUser.preferred_username || '已登录账号',
              email: displayUser.email,
              avatar_url: displayUser.avatar_url,
              role: 'user' as const,
              is_active: true,
            },
          ]
        : [];

  const canAddMore = accounts.length < maxAccounts;
  const appName = consent?.app_name || '应用';
  const appDisplayTarget = consent?.app_name || consent?.app_domain || '应用';
  const rawScopes = consent?.scopes || ['openid', 'profile', 'email'];
  const hasExtendedScope = rawScopes.some(
    (s) => !['openid', 'profile', 'email'].includes(s),
  );
  const scopeItems = buildScopeItems(rawScopes, displayUser);
  const isBusy = fetchingInfo || loading || switchingAccount || stepBusy;

  const stepAnimClass = exiting
    ? direction === 'forward'
      ? 'anim-step-exit-forward'
      : 'anim-step-exit-backward'
    : hasNavigated
      ? direction === 'forward'
        ? 'anim-step-forward'
        : 'anim-step-backward'
      : '';

  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-between bg-[var(--bg-surface)] px-0 py-0 sm:justify-center sm:bg-[var(--bg-canvas)] sm:px-6 sm:py-8">
      <main className="anim-page-in relative flex w-full max-w-[1040px] flex-1 flex-col overflow-hidden bg-[var(--bg-surface)] sm:flex-initial sm:rounded-[28px] lg:min-h-[416px] sm:dark:ring-1 sm:dark:ring-white/[0.06]">
        <GoogleProgressBar active={isBusy} label="正在处理授权" />

        {/* Google 顶部固定协议横线栏（两步共用） */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-6 pb-3.5 pt-[calc(14px+env(safe-area-inset-top,0px))] sm:px-9 sm:pt-3.5">
          <BrandMark size={20} />
          <span className="text-[14px] font-normal text-[var(--ink-2)]">使用 SSO 账号登录</span>
        </div>

        <div
          key={effectiveStep}
          aria-busy={loading || stepBusy}
          inert={loading || stepBusy || undefined}
          className={cn(
            'grid flex-1 grid-cols-1 items-stretch gap-8 p-6 transition-opacity duration-150 sm:p-9 lg:grid-cols-2 lg:gap-12',
            stepAnimClass,
            (loading || stepBusy) && 'pointer-events-none select-none opacity-45',
          )}
        >
          {effectiveStep === 'select_account' ? (
            <>
              {/* Step 1 左栏：选择账号 */}
              <div className="min-w-0">
                <h1 className="text-[32px] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)] sm:text-[36px] sm:leading-[1.222] 2xl:text-[44px] 2xl:leading-[1.182]">
                  选择账号
                </h1>
                <p className="mt-4 text-[16px] leading-[1.5] text-[var(--ink-1)]">
                  继续前往{' '}
                  <span className="font-medium text-[var(--accent)]">{appDisplayTarget}</span>
                </p>
              </div>

              {/* Step 1 右栏：纯白细线分割账号清单 */}
              <div className="w-full min-w-0 lg:pt-2">
                {error && (
                  <div
                    role="alert"
                    className="anim-fade-in mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
                  >
                    <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                {fetchingInfo && pickerAccounts.length === 0 ? (
                  <div className="flex min-h-[160px] items-center justify-center py-8">
                    <span className="text-[13.5px] text-[var(--ink-3)]">正在加载账号列表…</span>
                  </div>
                ) : (
                  <div className="border-t border-transparent">
                    {pickerAccounts.map((acc) => {
                      const accName = acc.display_name || acc.username;
                      const accSecondary = acc.email || (acc.username ? `@${acc.username}` : '');
                      return (
                        <button
                          key={acc.user_id || acc.username}
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleSelectAccount(acc.user_id)}
                          className="flex w-full cursor-pointer items-center gap-3.5 border-b border-[var(--border-hairline)] px-2 py-3.5 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75 disabled:pointer-events-none disabled:opacity-60"
                        >
                          <Avatar
                            src={acc.avatar_url}
                            name={accName}
                            size="sm"
                            className="!h-8 !w-8 shrink-0 !text-[12px]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[14.5px] font-medium leading-[1.35] text-[var(--ink-1)]">
                              {accName}
                            </div>
                            {accSecondary && (
                              <div className="mt-0.5 truncate text-[12.5px] leading-[1.35] text-[var(--ink-2)]">
                                {accSecondary}
                              </div>
                            )}
                          </div>
                        </button>
                      );
                    })}

                    <button
                      type="button"
                      disabled={!canAddMore || isBusy}
                      onClick={handleConsentAddAccount}
                      className="flex w-full cursor-pointer items-center gap-3.5 border-b border-[var(--border-hairline)] px-2 py-3.5 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75 disabled:pointer-events-none disabled:opacity-55"
                    >
                      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center text-[var(--ink-2)]">
                        <Icon icon="lucide:circle-user-round" width={20} height={20} />
                      </span>
                      <span className="text-[14.5px] font-medium text-[var(--ink-1)]">
                        {canAddMore ? '使用其他账号' : `已达账号上限（${maxAccounts} 个）`}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              {/* Step 2 左栏：登录应用名 + 可点击退回选号的账号药丸 */}
              <div className="min-w-0">
                <h1 className="text-[32px] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)] sm:text-[36px] sm:leading-[1.222] 2xl:text-[44px] 2xl:leading-[1.182]">
                  {hasExtendedScope
                    ? `“${appName}”想要访问您的 SSO 账号`
                    : `登录${appName}`}
                </h1>

                {displayUser && (
                  <div className="mt-5">
                    {isMiniapp ? (
                      <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 pl-1.5 pr-3 text-[13.5px] font-medium text-[var(--ink-1)]">
                        <Avatar
                          src={displayUser.avatar_url}
                          name={displayUser.name || displayUser.preferred_username || '用户'}
                          size="sm"
                          className="!h-5 !w-5 !text-[10px]"
                        />
                        <span className="max-w-[230px] truncate">
                          {displayUser.email || displayUser.preferred_username || '已登录账号'}
                        </span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleBackToPicker()}
                        aria-label="更换授权账号"
                        title="点击切换其他账号"
                        className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 pl-1.5 pr-3 text-[13.5px] font-medium text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <Avatar
                          src={displayUser.avatar_url}
                          name={displayUser.name || displayUser.preferred_username || '用户'}
                          size="sm"
                          className="!h-5 !w-5 !text-[10px]"
                        />
                        <span className="max-w-[220px] truncate">
                          {displayUser.email || displayUser.preferred_username || '已登录账号'}
                        </span>
                        <Icon
                          icon="lucide:chevron-down"
                          width={14}
                          height={14}
                          className="shrink-0 text-[var(--ink-2)]"
                        />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Step 2 右栏：无分割线权限项、三行清爽说明、双等宽描边胶囊按钮 */}
              <div className="flex w-full min-w-0 flex-col">
                {error && (
                  <div
                    role="alert"
                    className="anim-fade-in mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
                  >
                    <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                {success && (
                  <div className="anim-fade-in mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--ok)]/25 bg-[var(--ok-soft)] px-3.5 py-2.5 text-[13px] text-[var(--ok)]">
                    <Spinner size="sm" />
                    <span>{success}</span>
                  </div>
                )}

                {fetchingInfo ? (
                  <div className="flex min-h-[180px] items-center justify-center py-8">
                    <span className="text-[13.5px] text-[var(--ink-3)]">正在加载授权信息…</span>
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col">
                    <h2 className="text-[18px] font-normal leading-[1.4] text-[var(--ink-1)]">
                      {hasExtendedScope
                        ? `选择“${appName}”可访问的信息`
                        : '您将共享以下与您有关的信息'}
                    </h2>

                    <ul className="mt-5 flex flex-col gap-5">
                      {scopeItems.map((item) => (
                        <li key={item.key} className="flex items-start gap-3.5">
                          <Icon
                            icon={item.icon}
                            width={20}
                            height={20}
                            className="mt-0.5 shrink-0 text-[var(--ink-2)]"
                          />
                          <div className="min-w-0">
                            <div className="truncate text-[14.5px] font-normal leading-[1.4] text-[var(--ink-1)]">
                              {item.primary}
                            </div>
                            <div className="mt-0.5 text-[12.5px] leading-[1.4] text-[var(--ink-2)]">
                              {item.secondary}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>

                    <div className="mt-7 space-y-2.5 text-[13px] leading-[1.6] text-[var(--ink-2)]">
                      <p>授权后，{appName} 将按其隐私政策与服务条款使用上述信息。</p>
                      <p>
                        您可以随时在{' '}
                        <a
                          href="/authorized-apps"
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-[var(--accent)] hover:underline"
                        >
                          SSO 账号
                        </a>{' '}
                        中进行更改。
                      </p>
                      <p>
                        详细了解
                        <a
                          href="/api/docs/ai"
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-[var(--accent)] hover:underline"
                        >
                          “使用 SSO 账号登录”功能
                        </a>
                        。
                      </p>
                    </div>

                    {handoffUrl ? (
                      <div className="mt-8 flex flex-col gap-2.5">
                        <a
                          href={handoffUrl}
                          rel="noopener noreferrer"
                          className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[var(--ink-btn)] px-5 text-[14px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)]"
                        >
                          <Icon icon="lucide:external-link" width={15} height={15} />
                          <span>立即返回 {appName}</span>
                        </a>
                        <p className="text-center text-[12px] text-[var(--ink-3)]">
                          如系统未自动返回应用，请点击上方按钮手动跳转。
                        </p>
                      </div>
                    ) : useNativeFormRedirect ? (
                      <div className="mt-8 grid grid-cols-2 gap-3.5">
                        <form
                          method="POST"
                          action="/api/oauth/consent/deny"
                          onSubmit={() => {
                            setError(null);
                            setSubmittingAction('deny');
                            setLoading(true);
                          }}
                        >
                          <input type="hidden" name="client_id" value={consent?.client_id || ''} />
                          <input type="hidden" name="state" value={consent?.state || ''} />
                          <button
                            type="submit"
                            disabled={loading || !!success || !consent}
                            className={GOOGLE_OUTLINE_PILL_CLASS}
                          >
                            {submittingAction === 'deny' && <Spinner size="sm" />}
                            <span>取消</span>
                          </button>
                        </form>
                        <form
                          method="POST"
                          action="/api/oauth/consent/approve"
                          onSubmit={() => {
                            setError(null);
                            setSubmittingAction('approve');
                            setLoading(true);
                          }}
                        >
                          <input type="hidden" name="client_id" value={consent?.client_id || ''} />
                          <input type="hidden" name="state" value={consent?.state || ''} />
                          {rawScopes.map((scope) => (
                            <input key={scope} type="hidden" name="scopes" value={scope} />
                          ))}
                          <button
                            type="submit"
                            disabled={loading || !!success || !consent}
                            className={GOOGLE_PRIMARY_PILL_CLASS}
                          >
                            {submittingAction === 'approve' && <Spinner size="sm" />}
                            <span>继续</span>
                          </button>
                        </form>
                      </div>
                    ) : (
                      <div className="mt-8 grid grid-cols-2 gap-3.5">
                        <button
                          type="button"
                          onClick={handleDeny}
                          disabled={loading || !!success || !consent}
                          className={GOOGLE_OUTLINE_PILL_CLASS}
                        >
                          {submittingAction === 'deny' && <Spinner size="sm" />}
                          <span>取消</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleApprove}
                          disabled={loading || !!success || !consent}
                          className={GOOGLE_PRIMARY_PILL_CLASS}
                        >
                          {submittingAction === 'approve' && <Spinner size="sm" />}
                          <span>继续</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </main>

      <footer className="flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-3 px-6 pb-5 pt-2 text-[12px] text-[var(--ink-3)] sm:mt-4 sm:px-5 sm:pb-0 sm:pt-0">
        <ThemeToggle showLabel placement="top-start" />

        <div className="flex flex-wrap items-center gap-5">
          <a
            href="/.well-known/openid-configuration"
            target="_blank"
            rel="noreferrer"
            className="transition-colors hover:text-[var(--ink-1)]"
          >
            OIDC 发现
          </a>
          <a
            href="/api/docs/ai"
            target="_blank"
            rel="noreferrer"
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

export default function ConsentPage() {
  return (
    <Suspense fallback={<AuthSplitCardSkeleton withHeaderBar />}>
      <ConsentContent />
    </Suspense>
  );
}
