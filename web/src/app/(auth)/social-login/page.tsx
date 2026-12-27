'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import SocialAuthFlowPanel, {
  fetchSocialEmbedInit,
  type SocialEmbedInitResponse,
} from '@/components/auth/SocialAuthFlowPanel';
import SocialLoginButtons from '@/components/auth/SocialLoginButtons';
import Skeleton from '@/components/ui/Skeleton';
import {
  AuthTransitionLink,
  delayMs,
  useAuthCard,
  waitMinTransition,
  type AuthTransitionDirection,
} from '@/contexts/AuthCardContext';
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
import {
  buildAuthQuerySuffix,
  cn,
  navigateAfterAuth,
  preparePostAuthRedirectUrl,
} from '@/lib/utils';

interface ActiveSocialFlow {
  providerKey: string;
  targetProvider: string;
  mode: 'embed' | 'popup';
  popupWindow: Window | null;
  initialEmbedData: SocialEmbedInitResponse | null;
  retryToken: number;
}

function formatProviderTitle(name: string): string {
  return /^[A-Za-z0-9]/.test(name) ? `使用 ${name} 登录` : `使用${name}登录`;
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

  const [stepDir, setStepDir] = useState<AuthTransitionDirection>('forward');
  const [stepExiting, setStepExiting] = useState(false);
  const [hasStepTransitioned, setHasStepTransitioned] = useState(false);

  const callbackReceivedRef = useRef(false);
  const transitioningRef = useRef(false);
  const flowSeqRef = useRef(0);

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

  // 动态同步左侧大标题与副标题（消除单栏下“右侧”方位词错位与重复复读）
  useEffect(() => {
    if (activeFlow) {
      const meta = getSocialProviderDisplay(activeFlow.providerKey);
      const name = activeFlow.providerKey === 'twitter' ? 'X' : meta.name;
      setHeaderOverride({
        title: formatProviderTitle(name),
        subtitle: '验证通过后将自动登录你的 SSO 账号',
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

  const handleBackToProviders = useCallback(async () => {
    if (transitioningRef.current) return;
    transitioningRef.current = true;
    setStepDir('backward');
    setHasStepTransitioned(true);
    setStepExiting(true);
    await delayMs(180);
    setActiveFlow(null);
    setStepExiting(false);
    transitioningRef.current = false;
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
   * 三级自适应入口（弹窗通道必须在点击事件的同步调用栈内触发 window.open）：
   * 1. 移动端 / 窄屏 / App 内置 WebView → 当前页整页跳转；
   * 2. 桌面端支持内嵌的渠道（开放平台微信、飞书）→ 流光预取 + 横向滑屏切入沉降舞台卡扫码；
   * 3. 其余渠道 → 同步打开居中独立小窗，拦截时零报错自动回退整页跳转。
   */
  const handleSelectProvider = useCallback(
    (providerKey: string) => {
      if (transitioningRef.current) return;
      setAuthError('');
      callbackReceivedRef.current = false;
      const targetProvider = resolveTargetSocialProvider(providerKey, providers);

      if (shouldForceFullPageSocialRedirect()) {
        setBusy(true);
        window.location.assign(buildAuthorizeUrl(targetProvider));
        return;
      }

      if (canEmbedSocialProvider(providerKey, providers)) {
        transitioningRef.current = true;
        setBusy(true);
        const nextToken = ++flowSeqRef.current;

        void (async () => {
          try {
            const initData = await waitMinTransition(
              fetchSocialEmbedInit(`/api/social/${targetProvider}/authorize`, extraQuery),
              650,
            );
            setStepDir('forward');
            setHasStepTransitioned(true);
            setStepExiting(true);
            await delayMs(180);
            setActiveFlow({
              providerKey,
              targetProvider,
              mode: 'embed',
              popupWindow: null,
              initialEmbedData: initData,
              retryToken: nextToken,
            });
            setStepExiting(false);
            setBusy(false);
          } catch {
            // 预取失败时无缝降级为当前页整页跳转
            window.location.assign(buildAuthorizeUrl(targetProvider));
          } finally {
            transitioningRef.current = false;
          }
        })();
        return;
      }

      const popup = openCenteredSocialPopup(buildAuthorizeUrl(targetProvider, 'popup'));
      if (!popup) {
        setBusy(true);
        window.location.assign(buildAuthorizeUrl(targetProvider));
        return;
      }

      const nextToken = ++flowSeqRef.current;
      setStepDir('forward');
      setHasStepTransitioned(true);
      setStepExiting(false);
      setActiveFlow({
        providerKey,
        targetProvider,
        mode: 'popup',
        popupWindow: popup,
        initialEmbedData: null,
        retryToken: nextToken,
      });
    },
    [providers, buildAuthorizeUrl, extraQuery, setBusy],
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
      setStepDir('backward');
      setHasStepTransitioned(true);
      setStepExiting(false);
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

  const stepAnimClass = stepExiting
    ? stepDir === 'forward'
      ? 'anim-step-exit-forward'
      : 'anim-step-exit-backward'
    : hasStepTransitioned
      ? stepDir === 'forward'
        ? 'anim-step-forward'
        : 'anim-step-backward'
      : '';

  return (
    <div
      key={activeFlow ? `${activeFlow.targetProvider}-${activeFlow.mode}-${activeFlow.retryToken}` : 'providers-grid'}
      className={cn('flex w-full min-w-0 flex-1 flex-col justify-between', stepAnimClass)}
    >
      {activeFlow ? (
        <SocialAuthFlowPanel
          scene="login"
          providerKey={activeFlow.providerKey}
          targetProvider={activeFlow.targetProvider}
          mode={activeFlow.mode}
          authorizeBasePath={`/api/social/${activeFlow.targetProvider}/authorize`}
          extraQuery={extraQuery}
          initialEmbedData={activeFlow.initialEmbedData}
          popupWindow={activeFlow.popupWindow}
          hasReceivedCallback={hasReceivedCallback}
          onCancel={() => void handleBackToProviders()}
          onFallbackRedirect={() => handleFallbackRedirect(activeFlow.targetProvider)}
          onOpenPopup={(nextPopup) => {
            callbackReceivedRef.current = false;
            const nextToken = ++flowSeqRef.current;
            setStepDir('forward');
            setHasStepTransitioned(true);
            setActiveFlow((prev) =>
              prev
                ? {
                    ...prev,
                    mode: 'popup',
                    popupWindow: nextPopup,
                    initialEmbedData: null,
                    retryToken: nextToken,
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
