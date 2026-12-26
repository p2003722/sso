'use client';

import { useEffect, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Spinner from '@/components/ui/Spinner';
import { useAuth } from '@/hooks/useAuth';
import { validateRedirect, navigateAfterAuth, preparePostAuthRedirectUrl } from '@/lib/utils';

function CallbackHandler() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { refreshUser } = useAuth();

  useEffect(() => {
    let active = true;
    const status = searchParams.get('status');
    const error = searchParams.get('error');
    const tempToken = searchParams.get('temp_token') || '';
    const userId = searchParams.get('user_id') || '';
    const provider = searchParams.get('provider') || '';
    const redirect = validateRedirect(searchParams.get('redirect'));

    const completeLogin = async (target: string) => {
      const { hardNavigate } = preparePostAuthRedirectUrl(target, { fromLogin: true });
      if (!hardNavigate) {
        await refreshUser();
      }
      if (active) {
        navigateAfterAuth(router, target, { fromLogin: true });
      }
    };

    if (status === 'login_success') {
      void completeLogin(redirect || '/home');
    } else if (status === 'bind_success') {
      router.replace(`/profile?bind=success${provider ? `&provider=${encodeURIComponent(provider)}` : ''}`);
    } else if (status === 'bind_error') {
      router.replace(`/profile?bind=error&error=${encodeURIComponent(error || '')}`);
    } else if (status === '2fa') {
      router.replace(
        `/2fa?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}&redirect=${encodeURIComponent(redirect || '/home')}`,
      );
    } else if (status === '2fa_setup') {
      router.replace(
        `/2fa/setup?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}&redirect=${encodeURIComponent(redirect || '/home')}`,
      );
    } else if (status === 'social_bind') {
      const redirectQuery = redirect ? `&redirect=${encodeURIComponent(redirect)}` : '';
      router.replace(
        `/social-bind?temp_token=${encodeURIComponent(tempToken)}&provider=${encodeURIComponent(provider)}${redirectQuery}`,
      );
    } else if (status === 'account_pending_deletion') {
      const username = searchParams.get('username') || '';
      const redirectQuery = redirect ? `&redirect=${encodeURIComponent(redirect)}` : '';
      router.replace(
        `/recover-account?user_id=${encodeURIComponent(userId)}&username=${encodeURIComponent(username)}&temp_token=${encodeURIComponent(tempToken)}${redirectQuery}`,
      );
    } else if (error) {
      const redirectQuery = redirect ? `&redirect=${encodeURIComponent(redirect)}` : '';
      router.replace(`/login?error=${encodeURIComponent(error)}${redirectQuery}`);
    } else {
      void completeLogin(redirect);
    }

    return () => {
      active = false;
    };
  }, [searchParams, router, refreshUser]);

  return (
    <div className="flex flex-col items-center gap-4">
      <Spinner size="lg" />
      <p className="text-[14px] text-[var(--ink-2)]">正在处理登录，请稍候…</p>
    </div>
  );
}

export default function AuthCallbackPage() {
  return (
    <div className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--bg-canvas)] px-4">
      <Suspense fallback={<Spinner size="lg" />}>
        <CallbackHandler />
      </Suspense>
    </div>
  );
}
