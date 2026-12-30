'use client';

import { useEffect, useState, useCallback, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { AuthSplitCardSkeleton } from '@/components/skeleton/AuthSplitCardSkeleton';
import Button from '@/components/ui/Button';
import { useAuth } from '@/hooks/useAuth';
import {
  publishSocialAuthCallback,
  resolveSocialCallbackAction,
  stripUIModeFromSearch,
} from '@/lib/social-auth-bridge';
import { navigateAfterAuth, preparePostAuthRedirectUrl } from '@/lib/utils';

function CallbackHandler() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { refreshUser } = useAuth();
  const [popupCloseBlocked, setPopupCloseBlocked] = useState(false);

  const runTopLevelLanding = useCallback(async () => {
    const action = resolveSocialCallbackAction(new URLSearchParams(searchParams.toString()));
    if (action.type === 'login_success') {
      const { hardNavigate } = preparePostAuthRedirectUrl(action.redirect, { fromLogin: true });
      if (!hardNavigate) {
        await refreshUser();
      }
      navigateAfterAuth(router, action.redirect, { fromLogin: true });
      return;
    }
    if (action.type === 'bind_success') {
      router.replace(
        `/profile?bind=success${action.provider ? `&provider=${encodeURIComponent(action.provider)}` : ''}`,
      );
      return;
    }
    if (action.type === 'bind_error') {
      router.replace(`/profile?bind=error&error=${encodeURIComponent(action.error)}`);
      return;
    }
    if (action.type === 'navigate') {
      router.replace(action.href);
      return;
    }
    const redirectQuery = action.redirect ? `&redirect=${encodeURIComponent(action.redirect)}` : '';
    const addAccount = searchParams.get('add_account');
    const addQuery = addAccount === '1' || addAccount === 'true' ? '&add_account=1' : '';
    router.replace(`/login?error=${encodeURIComponent(action.error)}${redirectQuery}${addQuery}`);
  }, [searchParams, router, refreshUser]);

  useEffect(() => {
    let active = true;
    const rawSearch = typeof window !== 'undefined' ? window.location.search : `?${searchParams.toString()}`;
    const uiMode = searchParams.get('ui_mode');
    const isEmbeddedFrame = typeof window !== 'undefined' && window.self !== window.top;
    const isPopupWindow =
      uiMode === 'popup' ||
      (!isEmbeddedFrame &&
        typeof window !== 'undefined' &&
        Boolean(window.opener && window.opener !== window));

    // 分支 1：内嵌子 iframe 回调，优先通过三通道通知同源父卡片接管
    if (isEmbeddedFrame) {
      publishSocialAuthCallback(rawSearch, 'embed');
      const fallbackTimer = window.setTimeout(() => {
        if (!active) return;
        const cleanSearch = stripUIModeFromSearch(rawSearch);
        const topTarget = `${window.location.origin}${window.location.pathname}${cleanSearch}`;
        try {
          window.top?.location.replace(topTarget);
        } catch {
          void runTopLevelLanding();
        }
      }, 1000);
      return () => {
        active = false;
        window.clearTimeout(fallbackTimer);
      };
    }

    // 分支 2：独立弹出小窗回调，投递结果后立即尝试关窗，若浏览器限制则展示极简完成卡
    if (isPopupWindow) {
      publishSocialAuthCallback(rawSearch, 'popup');
      try {
        window.close();
      } catch {
        // 忽略关窗权限限制
      }
      const blockedTimer = window.setTimeout(() => {
        if (active) {
          setPopupCloseBlocked(true);
        }
      }, 400);
      return () => {
        active = false;
        window.clearTimeout(blockedTimer);
      };
    }

    // 分支 3：常规顶层窗口回调（含微信 self_redirect=false 直跳与整页跳转回退）
    void runTopLevelLanding();

    return () => {
      active = false;
    };
  }, [searchParams, runTopLevelLanding]);

  if (popupCloseBlocked) {
    const action = resolveSocialCallbackAction(new URLSearchParams(searchParams.toString()));
    const isError = action.type === 'error' || action.type === 'bind_error';
    return (
      <div className="flex min-h-dvh w-full items-center justify-center bg-[var(--bg-canvas)] p-6">
        <div className="w-full max-w-[400px] rounded-[24px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-7 py-8 text-center shadow-[var(--shadow-card-float)]">
          <div
            className={`mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full ${
              isError ? 'bg-[var(--err-soft)] text-[var(--err)]' : 'bg-[var(--accent-soft)] text-[var(--accent)]'
            }`}
          >
            <Icon
              icon={isError ? 'lucide:alert-circle' : 'lucide:check-circle-2'}
              width={24}
              height={24}
              aria-hidden="true"
            />
          </div>
          <h1 className="text-[19px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
            {isError ? '授权未完成' : '已完成身份授权'}
          </h1>
          <p className="mt-2 text-[13.5px] leading-[1.6] text-[var(--ink-2)]">
            {isError
              ? '结果已同步回原页面，请关闭此窗口后重试。'
              : '授权结果已同步回原页面，请关闭此窗口返回继续操作。'}
          </p>
          <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <Button
              variant="primary"
              size="md"
              onClick={() => {
                try {
                  window.close();
                } catch {
                  // 忽略浏览器关窗限制
                }
              }}
            >
              关闭窗口
            </Button>
            <Button
              variant="secondary"
              size="md"
              onClick={() => {
                setPopupCloseBlocked(false);
                void runTopLevelLanding();
              }}
            >
              在此窗口继续
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return <AuthSplitCardSkeleton />;
}

export default function AuthCallbackPage() {
  return (
    <Suspense fallback={<AuthSplitCardSkeleton />}>
      <CallbackHandler />
    </Suspense>
  );
}
