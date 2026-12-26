'use client';

import { useState, useEffect, useCallback, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Avatar from '@/components/ui/Avatar';
import AppLogo from '@/components/ui/AppLogo';
import { BrandMark } from '@/components/ui/BrandMark';
import { GoogleProgressBar } from '@/components/ui/GoogleProgressBar';
import Spinner from '@/components/ui/Spinner';
import ThemeToggle from '@/components/ui/ThemeToggle';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/DropdownMenu';
import { useAuth } from '@/hooks/useAuth';
import { cn, devError, isCustomAppScheme } from '@/lib/utils';
import type { WeChatMiniProgramWindow } from '@/types';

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
  scopes: string[];
  redirect_uri?: string;
  state?: string;
  from?: string;
  user?: UserInfo;
}

const COPYRIGHT_TEXT = process.env.NEXT_PUBLIC_COPYRIGHT || '© 2026 SSO Portal';

function buildScopeItems(scopes: string[], user: UserInfo | null) {
  const unique = Array.from(new Set(scopes.length > 0 ? scopes : ['openid', 'profile', 'email']));
  const hasDetail = unique.some((s) => s !== 'openid');
  const filtered = hasDetail ? unique.filter((s) => s !== 'openid') : unique;

  return filtered.map((scope) => {
    if (scope === 'profile') {
      return {
        key: scope,
        icon: 'lucide:user-circle-2',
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
  const searchParams = useSearchParams();
  const { user: authUser, accounts, maxAccounts, switchingAccount, switchAccount } = useAuth();
  const consentToken = searchParams.get('consent_token') || '';
  const fromParam = searchParams.get('from') || '';
  const clientId = searchParams.get('client_id');
  const queryError = searchParams.get('error');
  const hasAuthParams = Boolean(clientId || consentToken);

  const [consent, setConsent] = useState<ConsentData | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchingInfo, setFetchingInfo] = useState(hasAuthParams);
  const [error, setError] = useState<string | null>(
    () => queryError || (!hasAuthParams ? '缺少授权参数 (client_id 或 consent_token)' : null),
  );
  const [success, setSuccess] = useState<string | null>(null);
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);
  const [submittingAction, setSubmittingAction] = useState<'approve' | 'deny' | null>(null);

  const isMiniapp = fromParam === 'miniapp' || consent?.from === 'miniapp' || consentToken.length > 0;
  const isCustomSchemeRedirect = !isMiniapp && isCustomAppScheme(consent?.redirect_uri);
  const useNativeFormRedirect = !isMiniapp && Boolean(consent?.redirect_uri) && !isCustomSchemeRedirect;

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const script = document.createElement('script');
      script.src = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js';
      script.async = true;
      document.body.appendChild(script);
      return () => {
        if (document.body.contains(script)) {
          document.body.removeChild(script);
        }
      };
    }
  }, []);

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
        setError(null);
      }
    } catch (err: unknown) {
      devError('获取授权信息失败:', err);
      setError(err instanceof Error ? err.message : '获取授权信息失败，请返回重试');
    } finally {
      setFetchingInfo(false);
    }
  }, [hasAuthParams, searchParams]);

  useEffect(() => {
    if (!hasAuthParams) {
      return;
    }
    const timer = window.setTimeout(() => {
      void loadConsentInfo();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [hasAuthParams, loadConsentInfo]);

  const handleConsentSwitchAccount = async (targetUserId: string) => {
    if (switchingAccount) return;
    setFetchingInfo(true);
    try {
      await switchAccount(targetUserId);
      await loadConsentInfo();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '切换账号失败，请重试');
      setFetchingInfo(false);
    }
  };

  const handleConsentAddAccount = () => {
    const authRedirect = `/api/oauth/authorize?${searchParams.toString()}`;
    window.location.href = `/login?add_account=1&redirect=${encodeURIComponent(authRedirect)}`;
  };

  const handleApprove = async () => {
    if (!consent) return;
    setLoading(true);
    setSubmittingAction('approve');
    setError(null);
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
        setSuccess('授权成功，正在返回微信小程序…');
        setTimeout(() => {
          const wx = typeof window !== 'undefined' ? (window as WeChatMiniProgramWindow).wx : undefined;
          if (wx && wx.miniProgram) {
            wx.miniProgram.navigateBack({ delta: 1 });
          }
        }, 500);
      } else {
        const targetUrl = data.data?.redirect_url as string | undefined;
        if (targetUrl) {
          setSuccess('授权成功，正在返回应用…');
          setHandoffUrl(targetUrl);
          window.location.href = targetUrl;
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '确认授权失败，请重试');
    } finally {
      setSubmittingAction(null);
      setLoading(false);
    }
  };

  const handleDeny = async () => {
    if (!consent) return;
    setLoading(true);
    setSubmittingAction('deny');
    setError(null);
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
        setSuccess('已拒绝授权，正在返回微信小程序…');
        setTimeout(() => {
          const wx = typeof window !== 'undefined' ? (window as WeChatMiniProgramWindow).wx : undefined;
          if (wx && wx.miniProgram) {
            wx.miniProgram.navigateBack({ delta: 1 });
          }
        }, 500);
      } else {
        const targetUrl = data.data?.redirect_url as string | undefined;
        if (targetUrl) {
          setSuccess('已拒绝授权，正在返回应用…');
          setHandoffUrl(targetUrl);
          window.location.href = targetUrl;
        }
      }
    } catch (err: unknown) {
      devError('拒绝授权失败:', err);
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSubmittingAction(null);
      setLoading(false);
    }
  };

  const displayUser =
    consent?.user ||
    (authUser
      ? {
          name: authUser.display_name || authUser.username,
          avatar_url: authUser.avatar_url,
          email: authUser.email,
          preferred_username: authUser.username,
        }
      : null);

  const otherAccounts = accounts.filter(
    (acc) => acc.user_id !== (displayUser?.id || authUser?.id) && !acc.is_active,
  );
  const canAddMore = accounts.length < maxAccounts;
  const appName = consent?.app_name || '应用';
  const rawScopes = consent?.scopes || ['openid', 'profile', 'email'];
  const hasExtendedScope = rawScopes.some(
    (s) => !['openid', 'profile', 'email'].includes(s),
  );
  const scopeItems = buildScopeItems(rawScopes, displayUser);
  const isBusy = fetchingInfo || loading || switchingAccount;

  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[var(--bg-canvas)] px-4 py-8 sm:px-6">
      <main className="anim-page-in relative flex w-full max-w-[1040px] flex-col overflow-hidden rounded-[28px] bg-[var(--bg-surface)] lg:min-h-[416px] dark:ring-1 dark:ring-white/[0.06]">
        <GoogleProgressBar active={isBusy} label="正在处理授权" />

        {/* Google 顶部协议横线栏 */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-7 py-3.5 sm:px-9">
          <BrandMark size={20} />
          <span className="text-[13.5px] font-medium text-[var(--ink-2)]">使用 SSO 账号登录</span>
        </div>

        <div
          className={cn(
            'grid flex-1 grid-cols-1 items-stretch gap-8 p-7 transition-opacity duration-150 sm:p-9 lg:grid-cols-2 lg:gap-12',
            loading && 'pointer-events-none select-none opacity-45',
          )}
        >
          {/* 左栏：应用标识、授权标题与账号药丸 */}
          <div className="min-w-0">
            {consent?.app_icon_url && (
              <div className="mb-4">
                <AppLogo src={consent.app_icon_url} name={appName} size="md" />
              </div>
            )}

            <h1 className="text-[32px] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)] sm:text-[36px] sm:leading-[1.222] 2xl:text-[44px] 2xl:leading-[1.182]">
              {hasExtendedScope
                ? `“${appName}”想要访问您的 SSO 账号`
                : `登录 ${appName}`}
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
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label="切换授权账号"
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
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" sideOffset={8} className="w-[280px]">
                      {otherAccounts.length > 0 && (
                        <>
                          <DropdownMenuLabel>切换到其他已登录账号</DropdownMenuLabel>
                          {otherAccounts.map((acc) => {
                            const accName = acc.display_name || acc.username;
                            return (
                              <DropdownMenuItem
                                key={acc.user_id}
                                onSelect={() => void handleConsentSwitchAccount(acc.user_id)}
                                className="py-2"
                              >
                                <Avatar
                                  src={acc.avatar_url}
                                  name={accName}
                                  size="sm"
                                  className="!h-7 !w-7 shrink-0 !text-[11px]"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="truncate text-[13px] font-medium text-[var(--ink-1)]">
                                    {accName}
                                  </div>
                                  <div className="truncate text-[11.5px] text-[var(--ink-3)]">
                                    {acc.email || `@${acc.username}`}
                                  </div>
                                </div>
                              </DropdownMenuItem>
                            );
                          })}
                          <DropdownMenuSeparator />
                        </>
                      )}
                      <DropdownMenuItem
                        disabled={!canAddMore}
                        onSelect={handleConsentAddAccount}
                        className="py-2"
                      >
                        <Icon icon="lucide:plus" width={15} height={15} className="text-[var(--accent)]" />
                        <span>{canAddMore ? '使用其他账号登录' : `已达账号上限（${maxAccounts} 个）`}</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            )}
          </div>

          {/* 右栏：图标化权限清单与双等宽胶囊按钮 */}
          <div className="w-full min-w-0">
            {error && (
              <div
                role="alert"
                className="mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
              >
                <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {success && (
              <div className="mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--ok)]/25 bg-[var(--ok-soft)] px-3.5 py-2.5 text-[13px] text-[var(--ok)]">
                <Spinner size="sm" />
                <span>{success}</span>
              </div>
            )}

            {fetchingInfo ? (
              <div className="flex min-h-[180px] items-center justify-center py-8">
                <span className="text-[13.5px] text-[var(--ink-3)]">正在加载授权信息…</span>
              </div>
            ) : (
              <div>
                <h2 className="text-[15.5px] font-medium text-[var(--ink-1)]">
                  {hasExtendedScope
                    ? `选择“${appName}”可访问的信息`
                    : '您将共享以下与您有关的信息'}
                </h2>

                <ul className="mt-4 divide-y divide-[var(--border-hairline)]">
                  {scopeItems.map((item) => (
                    <li key={item.key} className="flex items-start gap-3.5 py-3">
                      <Icon
                        icon={item.icon}
                        width={20}
                        height={20}
                        className="mt-0.5 shrink-0 text-[var(--ink-2)]"
                      />
                      <div className="min-w-0">
                        <div className="truncate text-[14px] font-medium text-[var(--ink-1)]">
                          {item.primary}
                        </div>
                        <div className="mt-0.5 text-[12.5px] text-[var(--ink-3)]">
                          {item.secondary}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>

                <p className="mt-5 text-[12.5px] leading-[1.65] text-[var(--ink-2)]">
                  授权后，{appName} 将能够获取以上信息。您可以随时在 SSO 账号中心的「关联的应用」页面撤销授权。
                </p>

                {handoffUrl ? (
                  <div className="mt-6 flex flex-col gap-2.5">
                    <a
                      href={handoffUrl}
                      rel="noopener noreferrer"
                      className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full bg-[var(--ink-btn)] px-5 text-[14px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)]"
                    >
                      <Icon icon="lucide:external-link" width={15} height={15} />
                      <span>立即返回 {appName}</span>
                    </a>
                    <p className="text-center text-[12px] text-[var(--ink-3)]">
                      如系统未自动返回应用，请点击上方按钮手动跳转。
                    </p>
                  </div>
                ) : useNativeFormRedirect ? (
                  <div className="mt-7 grid grid-cols-2 gap-3">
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
                      <Button
                        type="submit"
                        variant="secondary"
                        shape="pill"
                        fullWidth
                        loading={submittingAction === 'deny'}
                        disabled={loading || !!success || !consent}
                        className="h-10"
                      >
                        取消
                      </Button>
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
                      <Button
                        type="submit"
                        variant="primary"
                        shape="pill"
                        fullWidth
                        loading={submittingAction === 'approve'}
                        disabled={loading || !!success || !consent}
                        className="h-10"
                      >
                        继续
                      </Button>
                    </form>
                  </div>
                ) : (
                  <div className="mt-7 grid grid-cols-2 gap-3">
                    <Button
                      variant="secondary"
                      shape="pill"
                      fullWidth
                      onClick={handleDeny}
                      loading={submittingAction === 'deny'}
                      disabled={loading || !!success || !consent}
                      className="h-10"
                    >
                      取消
                    </Button>
                    <Button
                      variant="primary"
                      shape="pill"
                      fullWidth
                      onClick={handleApprove}
                      loading={submittingAction === 'approve'}
                      disabled={loading || !!success || !consent}
                      className="h-10"
                    >
                      继续
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </main>

      <footer className="mt-4 flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-3 px-4 text-[12px] text-[var(--ink-3)] sm:px-5">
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
          <span className="tnum">{COPYRIGHT_TEXT}</span>
        </div>
      </footer>
    </div>
  );
}

export default function ConsentPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg-canvas)] px-4">
          <Spinner size="lg" />
        </div>
      }
    >
      <ConsentContent />
    </Suspense>
  );
}
