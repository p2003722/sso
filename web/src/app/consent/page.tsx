'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Avatar from '@/components/ui/Avatar';
import Card from '@/components/ui/Card';
import Spinner from '@/components/ui/Spinner';
import { useAuth } from '@/hooks/useAuth';
import { devError, isCustomAppScheme } from '@/lib/utils';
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

const scopeLabels: Record<string, string> = {
  openid: '基本身份信息',
  profile: '个人资料（昵称、头像）',
  email: '邮箱地址',
  phone: '手机号码',
  offline_access: '离线访问权限',
};

function ConsentContent() {
  const searchParams = useSearchParams();
  const { user: authUser } = useAuth();
  const [consent, setConsent] = useState<ConsentData | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchingInfo, setFetchingInfo] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);
  const [submittingAction, setSubmittingAction] = useState<'approve' | 'deny' | null>(null);
  const [appIconError, setAppIconError] = useState(false);

  const consentToken = searchParams.get('consent_token') || '';
  const fromParam = searchParams.get('from') || '';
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

  useEffect(() => {
    const clientId = searchParams.get('client_id');
    const queryError = searchParams.get('error');
    if (queryError) {
      setError(queryError);
    }
    if (clientId || consentToken) {
      setFetchingInfo(true);
      fetch(`/api/oauth/consent?${searchParams.toString()}`, {
        credentials: 'include',
      })
        .then(async (res) => {
          const data = await res.json();
          if (!res.ok || data.error) {
            throw new Error(data.error || '获取授权信息失败');
          }
          if (data.data) {
            setConsent(data.data);
          }
        })
        .catch((err: unknown) => {
          devError('获取授权信息失败:', err);
          setError(err instanceof Error ? err.message : '获取授权信息失败，请返回重试');
        })
        .finally(() => {
          setFetchingInfo(false);
        });
    } else {
      setFetchingInfo(false);
      if (!queryError) {
        setError('缺少授权参数 (client_id 或 consent_token)');
      }
    }
  }, [searchParams, consentToken]);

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

  const appName = consent?.app_name || '应用';

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg-canvas)] px-4 py-8">
      <Card variant="elevated" padding="lg" className="anim-page-in w-full max-w-[440px]">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center overflow-hidden rounded-[var(--rad-md)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]">
          {consent?.app_icon_url && !appIconError ? (
            <img
              src={consent.app_icon_url}
              alt={appName}
              className="h-full w-full object-contain"
              onError={() => setAppIconError(true)}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-[var(--accent)] text-[22px] font-semibold text-[var(--accent-ink)]">
              {appName.slice(0, 1).toUpperCase()}
            </div>
          )}
        </div>

        <h1 className="text-center text-[22px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
          应用授权确认
        </h1>
        <p className="mt-1.5 mb-5 text-center text-[13.5px] text-[var(--ink-2)]">
          <strong className="font-semibold text-[var(--ink-1)]">{appName}</strong> 正在请求接入您的单点登录账号
        </p>

        {error && (
          <div
            role="alert"
            className="mb-4 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
          >
            {error}
          </div>
        )}

        {success && (
          <div className="mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--ok)]/25 bg-[var(--ok-soft)] px-3.5 py-2.5 text-[13px] text-[var(--ok)]">
            <Spinner size="sm" />
            <span>{success}</span>
          </div>
        )}

        {fetchingInfo ? (
          <div className="flex items-center justify-center py-10">
            <Spinner size="md" />
          </div>
        ) : (
          <>
            {displayUser && (
              <div className="mb-5 flex items-center gap-3 rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-3.5">
                <Avatar
                  src={displayUser.avatar_url}
                  name={displayUser.name || displayUser.preferred_username || '用户'}
                  size="md"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium text-[var(--ink-1)]">
                    {displayUser.name || displayUser.preferred_username || '用户'}
                  </div>
                  <div className="truncate text-[12.5px] text-[var(--ink-3)]">
                    {displayUser.email || displayUser.preferred_username || '已登录账号'}
                  </div>
                </div>
              </div>
            )}

            <div>
              <div className="mb-2 text-[12.5px] font-semibold text-[var(--ink-1)]">请求的权限</div>
              <div className="divide-y divide-[var(--border-hairline)] rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5">
                {(consent?.scopes || ['openid', 'profile', 'email']).map((scope) => (
                  <div key={scope} className="flex items-center gap-2.5 py-2.5 text-[13.5px] text-[var(--ink-2)]">
                    <Icon icon="lucide:check-circle-2" width={16} height={16} className="shrink-0 text-[var(--ok)]" />
                    <span>{scopeLabels[scope] || scope}</span>
                  </div>
                ))}
              </div>
            </div>

            {handoffUrl ? (
              <div className="mt-6 flex flex-col gap-2.5">
                <a
                  href={handoffUrl}
                  rel="noopener noreferrer"
                  className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-[var(--rad-pill)] border border-transparent bg-[var(--accent)] px-4 text-[14px] font-medium leading-none text-[var(--accent-ink)] shadow-[inset_0_-1px_0_rgba(0,0,0,0.12)] transition-[background-color,transform] duration-150 ease-[var(--ease-out)] hover:bg-[var(--accent-hover)] active:scale-[0.98] active:bg-[var(--accent-active)]"
                >
                  <Icon icon="lucide:external-link" width={15} height={15} />
                  <span>立即返回 {appName}</span>
                </a>
                <p className="text-center text-[12px] leading-relaxed text-[var(--ink-3)]">
                  如果系统未自动弹出确认框或跳转失败，请点击上方按钮手动返回应用。
                </p>
              </div>
            ) : useNativeFormRedirect ? (
              <div className="mt-6 grid grid-cols-2 gap-3">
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
                  >
                    拒绝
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
                  {(consent?.scopes || ['openid', 'profile', 'email']).map((scope) => (
                    <input key={scope} type="hidden" name="scopes" value={scope} />
                  ))}
                  <Button
                    type="submit"
                    variant="primary"
                    shape="pill"
                    fullWidth
                    loading={submittingAction === 'approve'}
                    disabled={loading || !!success || !consent}
                  >
                    允许
                  </Button>
                </form>
              </div>
            ) : (
              <div className="mt-6 grid grid-cols-2 gap-3">
                <Button
                  variant="secondary"
                  shape="pill"
                  fullWidth
                  onClick={handleDeny}
                  loading={submittingAction === 'deny'}
                  disabled={loading || !!success || !consent}
                >
                  拒绝
                </Button>
                <Button
                  variant="primary"
                  shape="pill"
                  fullWidth
                  onClick={handleApprove}
                  loading={submittingAction === 'approve'}
                  disabled={loading || !!success || !consent}
                >
                  允许
                </Button>
              </div>
            )}

            <p className="mt-4 text-center text-[12px] leading-relaxed text-[var(--ink-3)]">
              授权后，{appName} 将能够访问上述权限。
              <br />
              您可以随时在设置中撤销授权。
            </p>
          </>
        )}
      </Card>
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
