'use client';

import { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import Spinner from '@/components/ui/Spinner';
import TopBar from '@/components/layout/TopBar';
import Rail, { MobileNavStrip } from '@/components/layout/Rail';
import CommandPalette from '@/components/layout/CommandPalette';
import { ModulesProvider, ModulesSlot, HeadSlot } from '@/components/layout/ModulesContext';

const subscribeRail = (callback: () => void) => {
  window.addEventListener('storage', callback);
  window.addEventListener('sso:rail-change', callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener('sso:rail-change', callback);
  };
};
const getRailSnapshot = () => localStorage.getItem('sso_rail') === '1';
const getServerRailSnapshot = () => false;

/**
 * 控制台三段式壳层：
 * - TopBar (56px sticky 毛玻璃) + 竖屏 (≤760px) 顶栏下方 sticky 横带
 * - Rail 左导航脊（桌面 228px 可折叠 / 中屏 ≤900px 收为 64px 图标脊 / ≤760px 隐藏）
 * - 主工作区收敛 1200px，支持可选右侧 320px 模块轨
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
  const collapsed = useSyncExternalStore(subscribeRail, getRailSnapshot, getServerRailSnapshot);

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
      const next = localStorage.getItem('sso_rail') !== '1';
      localStorage.setItem('sso_rail', next ? '1' : '0');
      window.dispatchEvent(new Event('sso:rail-change'));
    };
    window.addEventListener('sso:rail-toggle', toggle);
    return () => window.removeEventListener('sso:rail-toggle', toggle);
  }, []);

  useEffect(() => {
    if (!loading && !user) {
      const currentPath =
        typeof window !== 'undefined' ? window.location.pathname + window.location.search : '';
      router.replace(`/login?redirect=${encodeURIComponent(currentPath)}`);
    }
  }, [user, loading, router]);

  if (loading || !user) {
    return (
      <div className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--bg-canvas)]">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <ModulesProvider>
      <TopBar onOpenPalette={() => setPaletteOpen(true)} />
      <MobileNavStrip />

      <div className="flex min-h-[calc(100dvh-56px)] w-full bg-[var(--bg-canvas)]">
        <Rail
          collapsed={collapsed}
          onToggleCollapse={() => window.dispatchEvent(new CustomEvent('sso:rail-toggle'))}
        />

        <div className="min-w-0 flex-1">
          <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
            <HeadSlot />
            <div className="grid grid-cols-1 gap-7 xl:has-[.modules-sticky:not(:empty)]:grid-cols-[minmax(0,1fr)_320px]">
              <main className="min-w-0">{children}</main>
              <ModulesSlot />
            </div>
          </div>
        </div>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </ModulesProvider>
  );
}
