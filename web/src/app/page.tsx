'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import Spinner from '@/components/ui/Spinner';

/**
 * 根路径客户端兜底分流（主跳转已由 src/proxy.ts 服务端完成）：
 * 已登录进入 /home，未登录进入 /login 并透传 redirect 参数。
 */
export default function RootRedirectPage() {
  const router = useRouter();
  const { user, loading } = useAuth();

  useEffect(() => {
    if (loading) return;
    if (user) {
      router.replace('/home');
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const redirectParam = params.get('redirect');
    const target = redirectParam
      ? `/login?redirect=${encodeURIComponent(redirectParam)}`
      : '/login';
    router.replace(target);
  }, [loading, router, user]);

  return (
    <div className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--bg-canvas)]">
      <Spinner size="lg" />
    </div>
  );
}
