'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import WorkspaceShellSkeleton from '@/components/skeleton/WorkspaceShellSkeleton';
import WorkspaceShell from '@/components/layout/WorkspaceShell';
import CommandPalette from '@/components/layout/CommandPalette';
import { ModulesProvider } from '@/components/layout/ModulesContext';

/**
 * 控制台统一壳层布局（AI Studio / Google 账号中心风格）：
 * - 完整保留鉴权跳转、滚动复位与全局命令面板事件
 * - 使用 WorkspaceShell 常驻展开侧栏
 */
export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [paletteOpen, setPaletteOpen] = useState(false);

  const popNav = useRef(false);
  useEffect(() => {
    const markPop = () => {
      popNav.current = true;
    };
    window.addEventListener('popstate', markPop);
    return () => window.removeEventListener('popstate', markPop);
  }, []);

  useEffect(() => {
    if (popNav.current) {
      popNav.current = false;
    } else {
      window.scrollTo(0, 0);
    }
  }, [pathname]);

  useEffect(() => {
    const openPalette = () => setPaletteOpen(true);
    window.addEventListener('sso:open-palette', openPalette);
    return () => {
      window.removeEventListener('sso:open-palette', openPalette);
    };
  }, []);

  useEffect(() => {
    if (!loading && !user) {
      const currentPath =
        typeof window !== 'undefined' ? window.location.pathname + window.location.search : '';
      router.replace(`/login?redirect=${encodeURIComponent(currentPath)}`);
    }
  }, [user, loading, router]);

  // 切换活跃账号后若新账号非管理员且当前停留在 /admin 路由，自动回落至账号首页
  useEffect(() => {
    if (!loading && user && user.role !== 'admin' && pathname.startsWith('/admin')) {
      router.replace('/home');
    }
  }, [user, loading, pathname, router]);

  if (loading || !user) {
    return <WorkspaceShellSkeleton />;
  }

  return (
    <ModulesProvider>
      <WorkspaceShell onOpenPalette={() => setPaletteOpen(true)} contentKey={user.id}>
        {children}
      </WorkspaceShell>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </ModulesProvider>
  );
}
