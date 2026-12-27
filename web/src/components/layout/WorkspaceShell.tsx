'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import * as Dialog from '@radix-ui/react-dialog';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api';
import { prefetchConsoleRoute } from '@/lib/prefetch-pool';
import { clearPageCache } from '@/lib/page-cache';
import { BrandMark } from '@/components/ui/BrandMark';
import { GoogleProgressBar } from '@/components/ui/GoogleProgressBar';
import Toast from '@/components/ui/Toast';
import AccountPopover from '@/components/layout/AccountPopover';
import { HeadSlot, ModulesSlot } from '@/components/layout/ModulesContext';
import { useAnimatedOpen } from '@/hooks/useAnimatedOpen';
import { cn } from '@/lib/utils';

const CONSOLE_ROUTE_PREFIXES = [
  '/home',
  '/profile',
  '/security',
  '/orders',
  '/authorized-apps',
  '/sessions',
  '/logs',
  '/agent-delegations',
  '/admin',
];

function isConsoleHref(pathname: string): boolean {
  return CONSOLE_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

interface NavItem {
  href: string;
  label: string;
  icon: string;
  circleIdle: string;
  circleActive: string;
  meta?: 'sessions' | 'users';
}

interface Section {
  title: string;
  adminOnly?: boolean;
  items: NavItem[];
}

const SECTIONS: Section[] = [
  {
    title: '账号',
    items: [
      {
        href: '/home',
        label: '首页',
        icon: 'lucide:house',
        circleIdle: 'bg-[#c2e7ff] text-[#001d35] dark:bg-[#004a77] dark:text-[#c2e7ff]',
        circleActive: 'bg-[#0b57d0] text-white dark:bg-[#a8c7fa] dark:text-[#062e6f]',
      },
      {
        href: '/profile',
        label: '个人信息',
        icon: 'lucide:id-card',
        circleIdle: 'bg-[#c4eed0] text-[#072711] dark:bg-[#0f5223] dark:text-[#c4eed0]',
        circleActive: 'bg-[#146c2e] text-white dark:bg-[#6dd58c] dark:text-[#0a3818]',
      },
      {
        href: '/security',
        label: '安全性与登录',
        icon: 'lucide:shield-check',
        circleIdle: 'bg-[#c2e7ff] text-[#001d35] dark:bg-[#004a77] dark:text-[#c2e7ff]',
        circleActive: 'bg-[#00639b] text-white dark:bg-[#7fcfff] dark:text-[#003355]',
      },
      {
        href: '/orders',
        label: '付款与订单',
        icon: 'lucide:wallet',
        circleIdle: 'bg-[#e9ddff] text-[#21005d] dark:bg-[#4f378b] dark:text-[#e9ddff]',
        circleActive: 'bg-[#6750a4] text-white dark:bg-[#d0bcff] dark:text-[#381e72]',
      },
      {
        href: '/authorized-apps',
        label: '关联的应用',
        icon: 'lucide:blocks',
        circleIdle: 'bg-[#d3e3fd] text-[#041e49] dark:bg-[#0842a0] dark:text-[#d3e3fd]',
        circleActive: 'bg-[#1a73e8] text-white dark:bg-[#a8c7fa] dark:text-[#062e6f]',
      },
      {
        href: '/sessions',
        label: '设备与会话',
        icon: 'lucide:monitor-smartphone',
        circleIdle: 'bg-[#bcebef] text-[#002022] dark:bg-[#004f58] dark:text-[#bcebef]',
        circleActive: 'bg-[#006874] text-white dark:bg-[#4fd8eb] dark:text-[#00363d]',
        meta: 'sessions',
      },
      {
        href: '/logs',
        label: '安全日志',
        icon: 'lucide:scroll-text',
        circleIdle: 'bg-[#ffddb3] text-[#291800] dark:bg-[#693c00] dark:text-[#ffddb3]',
        circleActive: 'bg-[#8b5000] text-white dark:bg-[#ffb951] dark:text-[#452b00]',
      },
    ],
  },
  {
    title: '平台管理',
    adminOnly: true,
    items: [
      {
        href: '/admin',
        label: '控制面板',
        icon: 'lucide:layout-dashboard',
        circleIdle: 'bg-[#d3e3fd] text-[#041e49] dark:bg-[#0842a0] dark:text-[#d3e3fd]',
        circleActive: 'bg-[#0b57d0] text-white dark:bg-[#a8c7fa] dark:text-[#062e6f]',
      },
      {
        href: '/admin/users',
        label: '用户管理',
        icon: 'lucide:users',
        circleIdle: 'bg-[#ffd8e4] text-[#31111d] dark:bg-[#633b48] dark:text-[#ffd8e4]',
        circleActive: 'bg-[#984061] text-white dark:bg-[#ffb1c8] dark:text-[#5e1133]',
        meta: 'users',
      },
      {
        href: '/admin/apps',
        label: '应用管理',
        icon: 'lucide:layout-grid',
        circleIdle: 'bg-[#e9ddff] text-[#21005d] dark:bg-[#4f378b] dark:text-[#e9ddff]',
        circleActive: 'bg-[#6750a4] text-white dark:bg-[#d0bcff] dark:text-[#381e72]',
      },
      {
        href: '/admin/logs',
        label: '审计日志',
        icon: 'lucide:file-text',
        circleIdle: 'bg-[#ffddb3] text-[#291800] dark:bg-[#693c00] dark:text-[#ffddb3]',
        circleActive: 'bg-[#8b5000] text-white dark:bg-[#ffb951] dark:text-[#452b00]',
      },
      {
        href: '/admin/ai',
        label: 'AI 运维',
        icon: 'lucide:sparkles',
        circleIdle: 'bg-[#c4eed0] text-[#072711] dark:bg-[#0f5223] dark:text-[#c4eed0]',
        circleActive: 'bg-[#146c2e] text-white dark:bg-[#6dd58c] dark:text-[#0a3818]',
      },
      {
        href: '/admin/settings',
        label: '系统设置',
        icon: 'lucide:settings',
        circleIdle: 'bg-[#bcebef] text-[#002022] dark:bg-[#004f58] dark:text-[#bcebef]',
        circleActive: 'bg-[#006874] text-white dark:bg-[#4fd8eb] dark:text-[#00363d]',
      },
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
  contentKey?: string;
  children: ReactNode;
}

/**
 * 控制台统一外壳（Google 2026 M3 Expressive 无缝画布 + 智能三栏）：
 * - 切页签直切无整页入场动画、无顶部切页进度条，保持高频操作干脆利落
 * - 右上角集成多账号切换头像弹窗，支持添加/切换/单退/全退账号
 */
export default function WorkspaceShell({ onOpenPalette, contentKey, children }: WorkspaceShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    user,
    accounts,
    maxAccounts,
    switchingAccount,
    isAdmin,
    switchAccount,
    logoutAccount,
    logoutAllAccounts,
  } = useAuth();
  const collapsed = useSyncExternalStore(subscribeRail, getRailSnapshot, getServerRailSnapshot);
  const expandBtn = useAnimatedOpen(collapsed, 150);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [counts, setCounts] = useState<{ ownerId?: string; sessions?: number; users?: number }>({});
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [navBusy, setNavBusy] = useState(false);
  const [prevPathname, setPrevPathname] = useState(pathname);
  const navSeqRef = useRef(0);
  const navFallbackTimerRef = useRef<number | null>(null);

  // 目标路由抵达的同一帧立即撤除遮罩（零帧延迟且符合 React 19 ESLint）
  if (pathname !== prevPathname) {
    setPrevPathname(pathname);
    if (navBusy) {
      setNavBusy(false);
    }
  }

  const isOverlayActive = navBusy || switchingAccount;
  const veil = useAnimatedOpen(isOverlayActive, 160);

  const isAccountHome = pathname === '/home';
  const currentUserId = user?.id;

  const navigateWithMask = useCallback(
    async (rawHref: string) => {
      if (typeof window === 'undefined') return;
      let targetUrl: URL;
      try {
        targetUrl = new URL(rawHref, window.location.origin);
      } catch {
        router.push(rawHref);
        return;
      }
      if (targetUrl.origin !== window.location.origin) {
        window.location.href = targetUrl.href;
        return;
      }
      const nextHref = `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`;
      const currentHref = `${window.location.pathname}${window.location.search}`;
      if (nextHref === currentHref || targetUrl.pathname === pathname) {
        return;
      }

      const seq = ++navSeqRef.current;
      if (navFallbackTimerRef.current !== null) {
        window.clearTimeout(navFallbackTimerRef.current);
        navFallbackTimerRef.current = null;
      }
      setMobileOpen(false);
      setNavBusy(true);
      try {
        router.prefetch(nextHref);
      } catch {
        // 忽略预取异常
      }

      await Promise.race([
        Promise.all([
          prefetchConsoleRoute(nextHref, { userId: currentUserId, isAdmin }),
          waitMs(420),
        ]),
        waitMs(6000),
      ]);

      if (seq !== navSeqRef.current) return;
      router.push(nextHref);
      navFallbackTimerRef.current = window.setTimeout(() => {
        if (seq === navSeqRef.current) {
          setNavBusy(false);
        }
      }, 2500);
    },
    [currentUserId, isAdmin, pathname, router],
  );

  // 供命令面板 ⌘K 等非链接入口统一触发整页遮罩 + 预加载切页
  useEffect(() => {
    const onConsoleNav = (e: Event) => {
      const custom = e as CustomEvent<{ href?: string }>;
      if (custom.detail?.href) {
        void navigateWithMask(custom.detail.href);
      }
    };
    window.addEventListener('sso:console-navigate', onConsoleNav);
    return () => {
      window.removeEventListener('sso:console-navigate', onConsoleNav);
      if (navFallbackTimerRef.current !== null) {
        window.clearTimeout(navFallbackTimerRef.current);
      }
    };
  }, [navigateWithMask]);

  const handleContainerClickCapture = (e: MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    const target = e.target as HTMLElement | null;
    const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
    if (!anchor) return;
    if (anchor.target && anchor.target !== '_self') return;
    if (anchor.hasAttribute('download')) return;

    const rawHref = anchor.getAttribute('href') || '';
    if (
      !rawHref ||
      rawHref.startsWith('#') ||
      rawHref.startsWith('mailto:') ||
      rawHref.startsWith('tel:') ||
      rawHref.startsWith('javascript:')
    ) {
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(anchor.href, window.location.origin);
    } catch {
      return;
    }
    if (parsed.origin !== window.location.origin) return;
    if (!isConsoleHref(parsed.pathname)) return;
    if (parsed.pathname === pathname && !parsed.search && parsed.hash) return;
    if (parsed.pathname === pathname && parsed.search === window.location.search) return;

    e.preventDefault();
    e.stopPropagation();
    void navigateWithMask(`${parsed.pathname}${parsed.search}${parsed.hash}`);
  };

  useEffect(() => {
    if (!currentUserId) return;
    let active = true;
    api
      .get<{ sessions?: unknown[] }>('/user/sessions')
      .then((d) => {
        if (active && Array.isArray(d.sessions)) {
          setCounts((c) => ({
            ownerId: currentUserId,
            sessions: d.sessions!.length,
            users: c.ownerId === currentUserId ? c.users : undefined,
          }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [currentUserId]);

  useEffect(() => {
    if (!currentUserId || !isAdmin) return;
    let active = true;
    api
      .get<{ total?: number }>('/admin/users?page=1&page_size=1')
      .then((d) => {
        if (active && typeof d.total === 'number') {
          setCounts((c) => ({
            ownerId: currentUserId,
            sessions: c.ownerId === currentUserId ? c.sessions : undefined,
            users: d.total,
          }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [currentUserId, isAdmin]);

  const activeCounts = counts.ownerId === currentUserId ? counts : {};

  const handleSwitchAccount = async (targetUserId: string) => {
    const seq = ++navSeqRef.current;
    setNavBusy(true);
    try {
      clearPageCache();
      await Promise.all([switchAccount(targetUserId), waitMs(420)]);
      const nextAcc = accounts.find((acc) => acc.user_id === targetUserId);
      const nextIsAdmin = nextAcc?.role === 'admin';
      const targetPath = pathname.startsWith('/admin') && !nextIsAdmin ? '/home' : pathname;
      await prefetchConsoleRoute(targetPath, { userId: targetUserId, isAdmin: nextIsAdmin });
      setMobileOpen(false);
      setToast({ message: '已切换活跃账号', type: 'success' });
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : '切换账号失败，请重试',
        type: 'error',
      });
    } finally {
      if (seq === navSeqRef.current) {
        setNavBusy(false);
      }
    }
  };

  const handleLogoutOne = async (targetUserId?: string) => {
    try {
      const result = await logoutAccount(targetUserId);
      if (result.remainingCount === 0) {
        setMobileOpen(false);
        router.replace('/login');
        return;
      }
      if (result.switchedToUserId) {
        setToast({ message: '已退出当前账号并切换至其他已登录账号', type: 'info' });
      } else {
        setToast({ message: '已退出该账号', type: 'success' });
      }
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : '退出账号失败，请重试',
        type: 'error',
      });
    }
  };

  const handleLogoutAll = async () => {
    setMobileOpen(false);
    await logoutAllAccounts();
    router.replace('/login');
  };

  const visibleSections = SECTIONS.filter((sec) => !sec.adminOnly || isAdmin);

  const renderSidebarBody = (inDrawer: boolean) => (
    <div className="flex h-full w-64 max-w-[84vw] shrink-0 flex-col justify-between bg-[var(--bg-canvas)]">
      <div className="flex h-16 shrink-0 items-center justify-between gap-2 px-5">
        <Link
          href="/home"
          onClick={() => {
            if (inDrawer) setMobileOpen(false);
          }}
          className="flex min-w-0 items-center gap-2.5 text-[var(--ink-1)] transition-opacity hover:opacity-80"
        >
          <BrandMark size={26} />
          <span className="truncate text-[17px] font-medium tracking-[-0.01em]">SSO 账号</span>
        </Link>

        {inDrawer ? (
          <Dialog.Close asChild>
            <button
              type="button"
              aria-label="关闭导航菜单"
              className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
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
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
          >
            <Icon icon="lucide:panel-left-close" width={16} height={16} />
          </button>
        )}
      </div>

      <div className="no-scrollbar flex-1 space-y-5 overflow-y-auto px-3 py-2">
        {visibleSections.map((sec, idx) => (
          <div key={sec.title}>
            {idx > 0 && (
              <div className="mb-2 px-3.5 text-[11px] font-medium tracking-wide text-[var(--ink-3)]">
                {sec.title}
              </div>
            )}
            <nav aria-label={`${sec.title}导航`} className="flex flex-col items-start gap-1">
              {sec.items.map((item) => {
                const isActive = pathname === item.href;
                const meta = item.meta ? activeCounts[item.meta] : undefined;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => {
                      if (inDrawer) setMobileOpen(false);
                    }}
                    aria-current={isActive ? 'page' : undefined}
                    className={cn(
                      'group inline-flex w-fit max-w-full items-center gap-3 whitespace-nowrap rounded-full py-1 pl-1 pr-4 text-[13.5px] transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.2,0,0,1)] active:scale-[0.98]',
                      isActive
                        ? 'bg-[var(--bg-active)] font-medium text-[var(--nav-active-ink)]'
                        : 'font-normal text-[var(--ink-1)] hover:bg-[var(--bg-hover)]',
                    )}
                  >
                    <span
                      className={cn(
                        'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-200 ease-[cubic-bezier(0.2,0,0,1)] group-hover:scale-105',
                        isActive ? item.circleActive : item.circleIdle,
                      )}
                    >
                      <Icon icon={item.icon} width={16} height={16} />
                    </span>
                    <span className="truncate">{item.label}</span>
                    {typeof meta === 'number' && meta > 0 && (
                      <span
                        className={cn(
                          'tnum ml-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none',
                          isActive
                            ? 'bg-[var(--bg-surface)]/85 text-[var(--nav-active-ink)]'
                            : 'bg-[var(--bg-sunken)] text-[var(--ink-2)]',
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

      <div className="px-5 py-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--ink-3)]">
          <a
            href="/.well-known/openid-configuration"
            target="_blank"
            rel="noreferrer"
            onClick={() => inDrawer && setMobileOpen(false)}
            className="transition-colors hover:text-[var(--ink-1)]"
          >
            OIDC 发现
          </a>
          <span aria-hidden="true">·</span>
          <a
            href="/api/docs/ai"
            target="_blank"
            rel="noreferrer"
            onClick={() => inDrawer && setMobileOpen(false)}
            className="transition-colors hover:text-[var(--ink-1)]"
          >
            接入文档
          </a>
        </div>
      </div>
    </div>
  );

  return (
    <div
      onClickCapture={handleContainerClickCapture}
      className="flex min-h-[100dvh] w-full flex-col bg-[var(--bg-canvas)] text-[var(--ink-1)] md:flex-row"
    >
      {/* 视口顶置 Google 4px 流光进度条与柔和半透明遮罩（数据与路由全就绪后撤除） */}
      <GoogleProgressBar active={isOverlayActive} fixed label="正在加载页面" />
      {veil.rendered && (
        <div
          aria-hidden="true"
          data-state={veil.state}
          className={cn(
            'fixed inset-0 z-[110] cursor-progress bg-[var(--bg-canvas)]/58 transition-opacity duration-150 dark:bg-[var(--bg-canvas)]/62',
            veil.state === 'open' ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
        />
      )}

      {/* 移动端粘性顶栏 */}
      <header className="sticky top-0 z-40 flex h-14 shrink-0 items-center justify-between gap-2 bg-[var(--bg-canvas)]/92 px-4 backdrop-blur-md md:hidden">
        <Link
          href="/home"
          className="flex min-w-0 shrink-0 items-center gap-2 text-[var(--ink-1)]"
        >
          <BrandMark size={24} />
          <span className="truncate text-[15px] font-medium tracking-[-0.01em]">SSO 账号</span>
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
          <AccountPopover
            user={user}
            accounts={accounts}
            maxAccounts={maxAccounts}
            switchingAccount={switchingAccount}
            isAdmin={isAdmin}
            onSwitchAccount={handleSwitchAccount}
            onLogoutOne={handleLogoutOne}
            onLogoutAll={handleLogoutAll}
          />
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
            <Dialog.Description className="sr-only">选择个人账号或平台安全管理页面</Dialog.Description>
            {renderSidebarBody(true)}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* 桌面端常驻无边框侧栏（支持折叠） */}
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

      {/* 右侧无缝主区 */}
      <div className="flex min-h-[calc(100dvh-3.5rem)] min-w-0 flex-1 flex-col bg-[var(--bg-canvas)] md:min-h-[100dvh]">
        <header className="sticky top-0 z-30 hidden h-16 shrink-0 items-center justify-between gap-4 bg-[var(--bg-canvas)]/92 px-6 backdrop-blur-md md:flex lg:px-8">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {expandBtn.rendered && (
              <button
                type="button"
                onClick={toggleRailStorage}
                aria-label="展开侧边栏"
                title="展开侧边栏"
                data-state={expandBtn.state}
                className={cn(
                  'inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-[opacity,transform,background-color,color] duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]',
                  expandBtn.state === 'open'
                    ? 'scale-100 opacity-100'
                    : 'pointer-events-none scale-90 opacity-0',
                )}
              >
                <Icon icon="lucide:panel-left-open" width={17} height={17} />
              </button>
            )}

            {!isAccountHome && (
              <button
                type="button"
                onClick={onOpenPalette}
                aria-label="打开命令面板与搜索"
                className="flex h-10 w-full max-w-[440px] cursor-pointer items-center justify-between gap-3 rounded-full bg-[var(--bg-sunken)] px-4 text-[13.5px] text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--bg-hover)]"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon icon="lucide:search" width={16} height={16} className="shrink-0 text-[var(--ink-2)]" />
                  <span className="truncate">搜索账号设置与订单…</span>
                </span>
                <kbd className="shrink-0 rounded-[6px] bg-[var(--bg-surface)]/80 px-1.5 py-0.5 font-mono-cn text-[11px] font-medium text-[var(--ink-3)]">
                  ⌘K
                </kbd>
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <AccountPopover
              user={user}
              accounts={accounts}
              maxAccounts={maxAccounts}
              switchingAccount={switchingAccount}
              isAdmin={isAdmin}
              onSwitchAccount={handleSwitchAccount}
              onLogoutOne={handleLogoutOne}
              onLogoutAll={handleLogoutAll}
            />
          </div>
        </header>

        <main className="mx-auto w-full max-w-[780px] min-w-0 flex-1 px-4 pb-10 pt-2 sm:px-6 lg:px-8 has-[.modules-sticky:not(:empty)]:max-w-[1280px]">
          <HeadSlot />
          <div className="grid grid-cols-1 gap-6 xl:has-[.modules-sticky:not(:empty)]:grid-cols-[minmax(0,1fr)_288px]">
            <div key={contentKey} className="@container min-w-0">{children}</div>
            <ModulesSlot />
          </div>
        </main>
      </div>

      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
    </div>
  );
}
