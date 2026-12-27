'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import SocialAuthFlowPanel from '@/components/auth/SocialAuthFlowPanel';
import SocialLoginButtons from '@/components/auth/SocialLoginButtons';
import Skeleton from '@/components/ui/Skeleton';
import { AuthTransitionLink, useAuthCard } from '@/contexts/AuthCardContext';
import { useAuth } from '@/hooks/useAuth';
import {
  canEmbedSocialProvider,
  openCenteredSocialPopup,
  resolveSocialCallbackAction,
  resolveTargetSocialProvider,
  shouldForceFullPageSocialRedirect,
  subscribeSocialAuthCallback,
} from '@/lib/social-auth-bridge';
import { filterActiveSocialProviders, getSocialProviderDisplay } from '@/lib/social-providers';
import { buildAuthQuerySuffix, navigateAfterAuth, preparePostAuthRedirectUrl } from '@/lib/utils';

interface ActiveSocialFlow {
  providerKey: string;
  targetProvider: string;
  mode: 'embed' | 'popup';
  popupWindow: Window | null;
  retryToken: number;
}

function SocialLoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { refreshUser } = useAuth();
  const { setBusy, setHeaderOverride, navigateWithTransition } = useAuthCard();

  const rawRedirectParam = searchParams.get('redirect') || searchParams.get('return_to') || '';
  const isAddAccount =
    searchParams.get('add_account') === '1' || searchParams.get('add_account') === 'true';

  const [providers, setProviders] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [authError, setAuthError] = useState('');
  const [activeFlow, setActiveFlow] = useState<ActiveSocialFlow | null>(null);

  const callbackReceivedRef = useRef(false);

  const extraQuery = useMemo(() => {
    const query: Record<string, string> = {};
    if (rawRedirectParam) query.redirect = rawRedirectParam;
    if (isAddAccount) query.add_account = '1';
    return query;
  }, [rawRedirectParam, isAddAccount]);

  const buildAuthorizeUrl = useCallback(
    (targetProvider: string, uiMode?: 'popup' | 'embed') => {
      const qs = new URLSearchParams();
      if (rawRedirectParam) qs.set('redirect', rawRedirectParam);
      if (isAddAccount) qs.set('add_account', '1');
      if (uiMode) qs.set('ui_mode', uiMode);
      const suffix = qs.toString();
      return `/api/social/${targetProvider}/authorize${suffix ? `?${suffix}` : ''}`;
    },
    [rawRedirectParam, isAddAccount],
  );

  // 动态同步左侧大标题与副标题
  useEffect(() => {
    if (activeFlow) {
      const meta = getSocialProviderDisplay(activeFlow.providerKey);
      const name = activeFlow.providerKey === 'twitter' ? 'X' : meta.name;
      setHeaderOverride({
        title: `使用${name}登录`,
        subtitle:
          activeFlow.mode === 'embed'
            ? `请使用手机${name}扫描右侧二维码完成安全认证`
            : `请在弹出的独立窗口中完成${name}账号授权`,
      });
    } else if (isAddAccount) {
      setHeaderOverride({
        title: '使用第三方账号',
        subtitle: '选择其他平台账号登录并添加至当前设备',
      });
    } else {
      setHeaderOverride(null);
    }
    return () => {
      setHeaderOverride(null);
    };
  }, [activeFlow, isAddAccount, setHeaderOverride]);

  useEffect(() => {
    let active = true;
    fetch('/api/social/providers', { credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error('加载第三方登录渠道失败');
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        setProviders(Array.isArray(data?.providers) ? data.providers : []);
      })
      .catch(() => {
        if (!active) return;
        setLoadError('无法获取第三方登录渠道，请稍后重试');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // 订阅同源独立小窗或内嵌 iframe 回传的授权结果，实现主卡片无缝接管
  useEffect(() => {
    return subscribeSocialAuthCallback((params) => {
      callbackReceivedRef.current = true;
      const action = resolveSocialCallbackAction(params);

      if (action.type === 'login_success') {
        setBusy(true);
        const { hardNavigate } = preparePostAuthRedirectUrl(action.redirect, { fromLogin: true });
        const finish = async () => {
          if (!hardNavigate) {
            await refreshUser();
          }
          navigateAfterAuth(router, action.redirect, { fromLogin: true });
        };
        void finish();
        return;
      }

      if (action.type === 'navigate') {
        setActiveFlow(null);
        void navigateWithTransition(action.href, 'forward', 900);
        return;
      }

      if (action.type === 'error') {
        setBusy(false);
        setActiveFlow(null);
        setAuthError(action.error || '第三方登录失败，请重试');
        return;
      }

      setBusy(false);
      setActiveFlow(null);
    });
  }, [refreshUser, router, setBusy, navigateWithTransition]);

  /**
   * 三级自适应入口（必须在用户点击事件的同步调用栈内决策，确保 window.open 不被浏览器拦截）：
   * 1. 移动端 / 窄屏 / App 内置 WebView → 第三级：当前页整页跳转；
   * 2. 桌面端支持内嵌的渠道（开放平台微信、飞书）→ 第一级：卡片内原生扫码；
   * 3. 其余渠道 → 第二级：居中独立弹出小窗；若浏览器拦截弹窗则立即自动回退整页跳转。
   */
  const handleSelectProvider = useCallback(
    (providerKey: string) => {
      setAuthError('');
      callbackReceivedRef.current = false;
      const targetProvider = resolveTargetSocialProvider(providerKey, providers);

      if (shouldForceFullPageSocialRedirect()) {
        setBusy(true);
        window.location.assign(buildAuthorizeUrl(targetProvider));
        return;
      }

      if (canEmbedSocialProvider(providerKey, providers)) {
        setActiveFlow({
          providerKey,
          targetProvider,
          mode: 'embed',
          popupWindow: null,
          retryToken: Date.now(),
        });
        return;
      }

      const popup = openCenteredSocialPopup(buildAuthorizeUrl(targetProvider, 'popup'));
      if (!popup) {
        setBusy(true);
        window.location.assign(buildAuthorizeUrl(targetProvider));
        return;
      }

      setActiveFlow({
        providerKey,
        targetProvider,
        mode: 'popup',
        popupWindow: popup,
        retryToken: Date.now(),
      });
    },
    [providers, buildAuthorizeUrl, setBusy],
  );

  const handleFallbackRedirect = useCallback(
    (targetProvider: string) => {
      setBusy(true);
      window.location.assign(buildAuthorizeUrl(targetProvider));
    },
    [buildAuthorizeUrl, setBusy],
  );

  const handlePopupClosedByUser = useCallback(() => {
    setActiveFlow((prev) => {
      if (!prev) return null;
      const meta = getSocialProviderDisplay(prev.providerKey);
      const name = prev.providerKey === 'twitter' ? 'X' : meta.name;
      setAuthError(`已取消 ${name} 授权窗口，您可以重新选择登录方式。`);
      return null;
    });
  }, []);

  const hasReceivedCallback = useCallback(() => callbackReceivedRef.current, []);

  const backQuery = buildAuthQuerySuffix({
    redirect: rawRedirectParam,
    addAccount: isAddAccount,
  });
  const backToLoginHref = backQuery ? `/login?${backQuery}` : '/login';
  const activeList = filterActiveSocialProviders(providers);

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col justify-between">
      {activeFlow ? (
        <SocialAuthFlowPanel
          key={`${activeFlow.targetProvider}-${activeFlow.mode}-${activeFlow.retryToken}`}
          scene="login"
          providerKey={activeFlow.providerKey}
          targetProvider={activeFlow.targetProvider}
          mode={activeFlow.mode}
          authorizeBasePath={`/api/social/${activeFlow.targetProvider}/authorize`}
          extraQuery={extraQuery}
          popupWindow={activeFlow.popupWindow}
          hasReceivedCallback={hasReceivedCallback}
          onCancel={() => setActiveFlow(null)}
          onFallbackRedirect={() => handleFallbackRedirect(activeFlow.targetProvider)}
          onOpenPopup={(nextPopup) => {
            callbackReceivedRef.current = false;
            setActiveFlow((prev) =>
              prev
                ? {
                    ...prev,
                    mode: 'popup',
                    popupWindow: nextPopup,
                    retryToken: Date.now(),
                  }
                : null,
            );
          }}
          onPopupClosedByUser={handlePopupClosedByUser}
          onProgressStart={() => setBusy(true)}
        />
      ) : (
        <>
          <div className="flex flex-col gap-3.5">
            {authError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] leading-[1.5] text-[var(--err)]"
              >
                <Icon
                  icon="lucide:alert-circle"
                  width={15}
                  height={15}
                  className="shrink-0"
                  aria-hidden="true"
                />
                <span>{authError}</span>
              </div>
            )}

            {loading ? (
              <div className="flex flex-col gap-3">
                <Skeleton className="h-4 w-48 rounded-[6px]" />
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {Array.from({ length: 8 }).map((_, idx) => (
                    <Skeleton key={idx} className="h-11 w-full rounded-[12px]" />
                  ))}
                </div>
              </div>
            ) : loadError ? (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-4 py-3 text-[13.5px] text-[var(--err)]"
              >
                <Icon
                  icon="lucide:alert-circle"
                  width={16}
                  height={16}
                  className="shrink-0"
                  aria-hidden="true"
                />
                <span>{loadError}</span>
              </div>
            ) : activeList.length === 0 ? (
              <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-canvas)]/60 px-5 py-6 text-center">
                <Icon
                  icon="lucide:shield-alert"
                  width={22}
                  height={22}
                  className="mx-auto mb-2.5 text-[var(--ink-3)]"
                  aria-hidden="true"
                />
                <p className="text-[14px] leading-[1.6] text-[var(--ink-2)]">
                  当前暂未开启第三方登录渠道，请返回使用账号密码或通行密钥登录。
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-3.5">
                <p className="text-[14px] leading-[1.5] text-[var(--ink-2)]">
                  请选择您要用于登录的第三方平台账号：
                </p>
                <SocialLoginButtons
                  activeProviders={providers}
                  onSelectProvider={handleSelectProvider}
                  onTriggerStart={() => setBusy(true)}
                />
              </div>
            )}
          </div>

          <div className="mt-auto flex items-center justify-end pt-8">
            <AuthTransitionLink
              href={backToLoginHref}
              direction="backward"
              className="inline-flex h-10 items-center rounded-full px-4 text-[14px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
            >
              返回账号登录
            </AuthTransitionLink>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * 独立第三方登录页（共享 Google M3 1040px 双栏认证白卡与顶部流光过渡动画）。
 * 支持三级自适应授权：内嵌扫码（微信/飞书）→ 居中独立小窗 → 不兼容自动回退整页跳转。
 */
export default function SocialLoginPage() {
  return (
    <Suspense
      fallback={
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {Array.from({ length: 6 }).map((_, idx) => (
            <Skeleton key={idx} className="h-11 w-full rounded-[12px]" />
          ))}
        </div>
      }
    >
      <SocialLoginContent />
    </Suspense>
  );
}
