'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import Spinner from '@/components/ui/Spinner';
import WorkspaceShell from '@/components/layout/WorkspaceShell';
import CommandPalette from '@/components/layout/CommandPalette';
import { ModulesProvider } from '@/components/layout/ModulesContext';

/**
 * 控制台统一壳层布局（AI Studio 工作台风格）：
 * - 完整保留鉴权跳转、滚动复位、sso_rail 与 sso:rail-toggle 折叠事件
 * - 使用 WorkspaceShell 替代旧 TopBar + MobileNavStrip + Rail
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
    const toggle = () => {
      try {
        const next = localStorage.getItem('sso_rail') !== '1';
        localStorage.setItem('sso_rail', next ? '1' : '0');
      } catch {
        // 忽略无痕模式存储异常
      }
      window.dispatchEvent(new Event('sso:rail-change'));
    };
    const openPalette = () => setPaletteOpen(true);
    window.addEventListener('sso:rail-toggle', toggle);
    window.addEventListener('sso:open-palette', openPalette);
    return () => {
      window.removeEventListener('sso:rail-toggle', toggle);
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
    return (
      <div className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--bg-canvas)]">
        <Spinner size="lg" />
      </div>
    );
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
