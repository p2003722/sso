'use client';

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import * as Dialog from '@radix-ui/react-dialog';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api';
import { BrandMark } from '@/components/ui/BrandMark';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { HeadSlot, ModulesSlot } from '@/components/layout/ModulesContext';
import { cn } from '@/lib/utils';

interface NavItem {
  href: string;
  label: string;
  icon: string;
  meta?: 'sessions' | 'users';
}

interface Section {
  title: string;
  adminOnly?: boolean;
  items: NavItem[];
}

const SECTIONS: Section[] = [
  {
    title: '个人控制台',
    items: [
      { href: '/profile', label: '个人信息', icon: 'lucide:user' },
      { href: '/authorized-apps', label: '应用授权', icon: 'lucide:link' },
      { href: '/agent-delegations', label: 'Agent 授权', icon: 'lucide:bot' },
      { href: '/sessions', label: '会话管理', icon: 'lucide:monitor', meta: 'sessions' },
      { href: '/logs', label: '安全日志', icon: 'lucide:file-text' },
    ],
  },
  {
    title: '平台安全管理',
    adminOnly: true,
    items: [
      { href: '/admin', label: '控制面板', icon: 'lucide:layout-dashboard' },
      { href: '/admin/users', label: '用户管理', icon: 'lucide:users', meta: 'users' },
      { href: '/admin/apps', label: '应用管理', icon: 'lucide:layout-grid' },
      { href: '/admin/logs', label: '审计日志', icon: 'lucide:scroll-text' },
      { href: '/admin/ai', label: 'AI 运维', icon: 'lucide:sparkles' },
      { href: '/admin/settings', label: '系统设置', icon: 'lucide:settings' },
    ],
  },
];

const subscribeRail = (callback: () => void) => {
  window.addEventListener('storage', callback);
  window.addEventListener('sso:rail-change', callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener('sso:rail-change', callback);
  };
};
const getRailSnapshot = () => {
  try {
    return window.localStorage.getItem('sso_rail') === '1';
  } catch {
    return false;
  }
};
const getServerRailSnapshot = () => false;

function toggleRailStorage() {
  window.dispatchEvent(new CustomEvent('sso:rail-toggle'));
}

interface WorkspaceShellProps {
  onOpenPalette: () => void;
  children: ReactNode;
}

/**
 * 控制台统一工作台外壳（AI Studio 风格）：
 * - 桌面端左侧 w-64 浅灰侧栏（支持通过 sso_rail 与 sso:rail-toggle 收起/展开）
 * - 保留既有 SECTIONS 分组、活跃会话/用户计数胶囊、CommandPalette 搜索框 + ⌘K、HeadSlot 与 ModulesSlot
 * - 移动端 h-14 粘性顶栏 + 左侧滑出抽屉
 */
export default function WorkspaceShell({ onOpenPalette, children }: WorkspaceShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, isAdmin, logout } = useAuth();
  const collapsed = useSyncExternalStore(subscribeRail, getRailSnapshot, getServerRailSnapshot);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [counts, setCounts] = useState<{ sessions?: number; users?: number }>({});

  useEffect(() => {
    let active = true;
    api
      .get<{ sessions?: unknown[] }>('/user/sessions')
      .then((d) => {
        if (active && Array.isArray(d.sessions)) {
          setCounts((c) => ({ ...c, sessions: d.sessions!.length }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    api
      .get<{ total?: number }>('/admin/users?page=1&page_size=1')
      .then((d) => {
        if (active && typeof d.total === 'number') {
          setCounts((c) => ({ ...c, users: d.total }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isAdmin]);

  const handleLogout = async () => {
    setMobileOpen(false);
    await logout();
    router.replace('/login');
  };

  const visibleSections = SECTIONS.filter((sec) => !sec.adminOnly || isAdmin);
  const displayName = user?.display_name || user?.username || '当前用户';
  const initials = displayName.slice(0, 1).toUpperCase();

  const renderSidebarBody = (inDrawer: boolean) => (
    <div className="flex h-full w-64 max-w-[84vw] shrink-0 flex-col justify-between border-r border-[var(--border-hairline)] bg-[var(--bg-rail)]">
      {/* 顶部品牌区 */}
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)]/80 px-4">
        <Link
          href="/profile"
          onClick={() => inDrawer && setMobileOpen(false)}
          className="flex min-w-0 items-center gap-2.5 text-[var(--ink-1)] transition-opacity hover:opacity-80"
        >
          <BrandMark size={24} />
          <span className="truncate text-[14px] font-semibold tracking-tight">SSO 账号中心</span>
        </Link>

        {inDrawer ? (
          <Dialog.Close asChild>
            <button
              type="button"
              aria-label="关闭导航菜单"
              className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--ink-1)]"
            >
              <Icon icon="lucide:x" width={16} height={16} />
            </button>
          </Dialog.Close>
        ) : (
          <button
            type="button"
            onClick={toggleRailStorage}
            aria-label="收起侧边栏"
            title="收起侧边栏"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--ink-1)]"
          >
            <Icon icon="lucide:panel-left-close" width={16} height={16} />
          </button>
        )}
      </div>

      {/* 分组导航列表 */}
      <div className="no-scrollbar flex-1 space-y-6 overflow-y-auto px-3 py-4">
        {visibleSections.map((sec) => (
          <div key={sec.title}>
            <div className="mb-1.5 px-3 text-[11px] font-medium uppercase tracking-wider text-[var(--ink-3)]">
              {sec.title}
            </div>
            <nav aria-label={`${sec.title}导航`} className="space-y-0.5">
              {sec.items.map((item) => {
                const isActive = pathname === item.href;
                const meta = item.meta ? counts[item.meta] : undefined;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => inDrawer && setMobileOpen(false)}
                    aria-current={isActive ? 'page' : undefined}
                    className={cn(
                      'flex w-full items-center gap-2.5 whitespace-nowrap rounded-full px-3 py-2 text-[13px] transition-colors',
                      isActive
                        ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-1)]'
                        : 'font-normal text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]',
                    )}
                  >
                    <Icon
                      icon={item.icon}
                      width={17}
                      height={17}
                      className={
                        isActive ? 'shrink-0 text-[var(--ink-1)]' : 'shrink-0 text-[var(--ink-2)]'
                      }
                    />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {typeof meta === 'number' && meta > 0 && (
                      <span
                        className={cn(
                          'tnum ml-auto rounded-[var(--rad-pill)] px-1.5 py-0.5 text-[11px] font-medium leading-none',
                          isActive
                            ? 'bg-[var(--bg-surface)] text-[var(--ink-1)]'
                            : 'bg-[var(--bg-sunken)] text-[var(--ink-3)]',
                        )}
                      >
                        {meta}
                      </span>
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>
        ))}
      </div>

      {/* 底部快捷入口与用户信息卡 */}
      <div className="space-y-2 border-t border-[var(--border-hairline)] px-3 py-3">
        <div className="space-y-0.5">
          <Link
            href="/device"
            onClick={() => inDrawer && setMobileOpen(false)}
            className="flex w-full items-center gap-2.5 rounded-full px-3 py-1.5 text-[12.5px] text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
          >
            <Icon icon="lucide:terminal" width={15} height={15} className="shrink-0" />
            <span>设备码授权</span>
          </Link>
          <Link
            href="/"
            onClick={() => inDrawer && setMobileOpen(false)}
            className="flex w-full items-center gap-2.5 rounded-full px-3 py-1.5 text-[12.5px] text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
          >
            <Icon icon="lucide:arrow-up-right" width={15} height={15} className="shrink-0" />
            <span>返回门户</span>
          </Link>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-[var(--rad-sm)] bg-[var(--bg-sunken)]/70 px-2.5 py-2">
          <Link
            href="/profile"
            onClick={() => inDrawer && setMobileOpen(false)}
            className="flex min-w-0 flex-1 items-center gap-2.5 transition-opacity hover:opacity-85"
          >
            {user?.avatar_url ? (
              <img
                src={user.avatar_url}
                alt=""
                className="h-7 w-7 shrink-0 rounded-full border border-[var(--border-hairline)] object-cover"
              />
            ) : (
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--ink-btn)] text-[11px] font-medium text-[var(--on-ink-btn)]">
                {initials}
              </span>
            )}
            <div className="min-w-0">
              <div className="truncate text-[12px] font-medium text-[var(--ink-1)]">
                {displayName}
              </div>
              <div className="truncate text-[10.5px] text-[var(--ink-3)]">
                {user?.email || (isAdmin ? '平台管理员' : '个人账号')}
              </div>
            </div>
          </Link>

          <div className="flex shrink-0 items-center gap-0.5">
            <ThemeToggle compact placement="top-end" />
            <button
              type="button"
              onClick={() => void handleLogout()}
              title="退出登录"
              aria-label="退出登录"
              className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors hover:bg-[var(--err-soft)] hover:text-[var(--err)]"
            >
              <Icon icon="lucide:log-out" width={14} height={14} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-[100dvh] w-full flex-col bg-[var(--bg-canvas)] text-[var(--ink-1)] md:flex-row">
      {/* 移动端粘性顶栏 */}
      <header className="sticky top-0 z-40 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]/92 px-4 backdrop-blur-md md:hidden">
        <Link href="/profile" className="flex min-w-0 shrink-0 items-center gap-2 text-[var(--ink-1)]">
          <BrandMark size={24} />
          <span className="truncate text-[14px] font-semibold tracking-tight">账号中心</span>
        </Link>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onOpenPalette}
            aria-label="打开命令面板与搜索"
            className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
          >
            <Icon icon="lucide:search" width={17} height={17} />
          </button>
          <ThemeToggle />
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="打开导航菜单"
            className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
          >
            <Icon icon="lucide:menu" width={18} height={18} />
          </button>
        </div>
      </header>

      {/* 移动端左侧滑出抽屉 */}
      <Dialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="anim-overlay fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[2px] md:hidden" />
          <Dialog.Content className="anim-drawer-left fixed inset-y-0 left-0 z-50 flex outline-none md:hidden">
            <Dialog.Title className="sr-only">控制台导航菜单</Dialog.Title>
            <Dialog.Description className="sr-only">选择个人控制台或平台安全管理页面</Dialog.Description>
            {renderSidebarBody(true)}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* 桌面端常驻侧栏（支持折叠） */}
      <aside
        aria-label="控制台侧边导航"
        aria-hidden={collapsed}
        className={cn(
          'hidden shrink-0 transition-[width,opacity] duration-200 ease-[cubic-bezier(0.2,0,0,1)] md:sticky md:top-0 md:block md:h-[100dvh]',
          collapsed ? 'pointer-events-none w-0 overflow-hidden opacity-0' : 'w-64 opacity-100',
        )}
      >
        {renderSidebarBody(false)}
      </aside>

      {/* 右侧粘性标题栏 + 主工作区 */}
      <div className="flex min-h-[calc(100dvh-3.5rem)] min-w-0 flex-1 flex-col bg-[var(--bg-canvas)] md:min-h-[100dvh]">
        <header className="sticky top-0 z-30 hidden h-14 shrink-0 items-center justify-between gap-4 border-b border-[var(--border-hairline)]/80 bg-[var(--bg-surface)]/85 px-6 backdrop-blur-md md:flex lg:px-8">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {collapsed && (
              <button
                type="button"
                onClick={toggleRailStorage}
                aria-label="展开侧边栏"
                title="展开侧边栏"
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
              >
                <Icon icon="lucide:panel-left-open" width={16} height={16} />
              </button>
            )}

            <button
              type="button"
              onClick={onOpenPalette}
              aria-label="打开命令面板与搜索"
              className="flex h-9 w-full max-w-[420px] cursor-pointer items-center justify-between gap-3 rounded-[var(--rad-pill)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/60 px-3.5 text-[13px] text-[var(--ink-3)] transition-colors duration-150 hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-2)]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Icon icon="lucide:search" width={15} height={15} className="shrink-0" />
                <span className="truncate">搜索设置与功能，如：密码、设备、通行密钥…</span>
              </span>
              <kbd className="shrink-0 rounded-[var(--rad-xs)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono-cn text-[11px] font-medium text-[var(--ink-3)]">
                ⌘K
              </kbd>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Link
              href="/"
              className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12.5px] font-medium text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
            >
              <span>返回门户</span>
              <Icon icon="lucide:arrow-up-right" width={13} height={13} />
            </Link>
          </div>
        </header>

        <main className="anim-page-in mx-auto w-full max-w-6xl min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8 xl:has-[.modules-sticky:not(:empty)]:max-w-[1360px]">
          <HeadSlot />
          <div className="grid grid-cols-1 gap-6 xl:has-[.modules-sticky:not(:empty)]:grid-cols-[minmax(0,1fr)_288px]">
            <div className="@container min-w-0">{children}</div>
            <ModulesSlot />
          </div>
        </main>
      </div>
    </div>
  );
}
