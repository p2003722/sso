'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api';
import { prefetchConsoleRoute } from '@/lib/prefetch-pool';
import { BrandMark } from '@/components/ui/BrandMark';
import { GoogleProgressBar } from '@/components/ui/GoogleProgressBar';
import Toast from '@/components/ui/Toast';
import AccountPopover from '@/components/layout/AccountPopover';
import { HeadSlot, ModulesSlot } from '@/components/layout/ModulesContext';
import { cn } from '@/lib/utils';

const NAV_DEPTH_KEY = 'sso_nav_depth';

interface NavItem {
  href: string;
  label: string;
  shortLabel?: string;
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
        shortLabel: '资料',
        icon: 'lucide:id-card',
        circleIdle: 'bg-[#c4eed0] text-[#072711] dark:bg-[#0f5223] dark:text-[#c4eed0]',
        circleActive: 'bg-[#146c2e] text-white dark:bg-[#6dd58c] dark:text-[#0a3818]',
      },
      {
        href: '/security',
        label: '安全性与登录',
        shortLabel: '安全',
        icon: 'lucide:shield-check',
        circleIdle: 'bg-[#c2e7ff] text-[#001d35] dark:bg-[#004a77] dark:text-[#c2e7ff]',
        circleActive: 'bg-[#00639b] text-white dark:bg-[#7fcfff] dark:text-[#003355]',
      },
      {
        href: '/sessions',
        label: '设备与会话',
        shortLabel: '设备',
        icon: 'lucide:monitor-smartphone',
        circleIdle: 'bg-[#bcebef] text-[#002022] dark:bg-[#004f58] dark:text-[#bcebef]',
        circleActive: 'bg-[#006874] text-white dark:bg-[#4fd8eb] dark:text-[#00363d]',
        meta: 'sessions',
      },
      {
        href: '/authorized-apps',
        label: '关联的应用',
        shortLabel: '应用',
        icon: 'lucide:blocks',
        circleIdle: 'bg-[#d3e3fd] text-[#041e49] dark:bg-[#0842a0] dark:text-[#d3e3fd]',
        circleActive: 'bg-[#1a73e8] text-white dark:bg-[#a8c7fa] dark:text-[#062e6f]',
      },
      {
        href: '/agent-delegations',
        label: 'Agent 委托授权',
        shortLabel: '委托',
        icon: 'lucide:bot',
        circleIdle: 'bg-[#e9ddff] text-[#21005d] dark:bg-[#4f378b] dark:text-[#e9ddff]',
        circleActive: 'bg-[#6750a4] text-white dark:bg-[#d0bcff] dark:text-[#381e72]',
      },
      {
        href: '/orders',
        label: '付款与订单',
        shortLabel: '订单',
        icon: 'lucide:wallet',
        circleIdle: 'bg-[#e9ddff] text-[#21005d] dark:bg-[#4f378b] dark:text-[#e9ddff]',
        circleActive: 'bg-[#6750a4] text-white dark:bg-[#d0bcff] dark:text-[#381e72]',
      },
      {
        href: '/logs',
        label: '安全日志',
        shortLabel: '日志',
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
        shortLabel: '总览',
        icon: 'lucide:layout-dashboard',
        circleIdle: 'bg-[#d3e3fd] text-[#041e49] dark:bg-[#0842a0] dark:text-[#d3e3fd]',
        circleActive: 'bg-[#0b57d0] text-white dark:bg-[#a8c7fa] dark:text-[#062e6f]',
      },
      {
        href: '/admin/users',
        label: '用户管理',
        shortLabel: '用户',
        icon: 'lucide:users',
        circleIdle: 'bg-[#ffd8e4] text-[#31111d] dark:bg-[#633b48] dark:text-[#ffd8e4]',
        circleActive: 'bg-[#984061] text-white dark:bg-[#ffb1c8] dark:text-[#5e1133]',
        meta: 'users',
      },
      {
        href: '/admin/apps',
        label: '应用管理',
        shortLabel: '应用',
        icon: 'lucide:layout-grid',
        circleIdle: 'bg-[#e9ddff] text-[#21005d] dark:bg-[#4f378b] dark:text-[#e9ddff]',
        circleActive: 'bg-[#6750a4] text-white dark:bg-[#d0bcff] dark:text-[#381e72]',
      },
      {
        href: '/admin/logs',
        label: '审计日志',
        shortLabel: '日志',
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
        shortLabel: '设置',
        icon: 'lucide:settings',
        circleIdle: 'bg-[#bcebef] text-[#002022] dark:bg-[#004f58] dark:text-[#bcebef]',
        circleActive: 'bg-[#006874] text-white dark:bg-[#4fd8eb] dark:text-[#00363d]',
      },
    ],
  },
];

interface WorkspaceShellProps {
  onOpenPalette: () => void;
  contentKey?: string;
  children: ReactNode;
}

/**
 * 控制台统一外壳：
 * - 即时切页，无阻塞 150ms 延迟顶置进度条 + 悬停非阻塞预热
 * - 单一响应式 AccountPopover 实例（Portal 脱离顶栏堆叠上下文）
 * - 移动端提供顶部横向快捷切页胶囊条（个人/管理分域高亮）与 Safe-Area 适配
 */
export default function WorkspaceShell({ onOpenPalette, contentKey, children }: WorkspaceShellProps) {
  const pathname = usePathname() || '/home';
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
  const [counts, setCounts] = useState<{ ownerId?: string; sessions?: number; users?: number }>({});
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [navPending, setNavPending] = useState(false);
  const [showProgressBar, setShowProgressBar] = useState(false);
  const progressDelayRef = useRef<number | null>(null);
  const prevPathRef = useRef(pathname);
  const navFallbackRef = useRef<number | null>(null);

  const isAccountHome = pathname === '/home';
  const isAdminRoute = pathname === '/admin' || pathname.startsWith('/admin/');
  const currentUserId = user?.id;

  // 记录站内路由深度，供 MobileBackButton 判断是否能安全执行 router.back()
  useEffect(() => {
    try {
      const curr = Number(window.sessionStorage.getItem(NAV_DEPTH_KEY) || '0');
      window.sessionStorage.setItem(NAV_DEPTH_KEY, String(curr + 1));
    } catch {
      // 忽略受限存储
    }
  }, [pathname]);

  // 路由抵达时立即取消延迟进度条
  useEffect(() => {
    if (prevPathRef.current !== pathname) {
      prevPathRef.current = pathname;
      if (progressDelayRef.current !== null) {
        window.clearTimeout(progressDelayRef.current);
        progressDelayRef.current = null;
      }
      if (navFallbackRef.current !== null) {
        window.clearTimeout(navFallbackRef.current);
        navFallbackRef.current = null;
      }
      queueMicrotask(() => {
        setNavPending(false);
        setShowProgressBar(false);
      });
    }
  }, [pathname]);

  const startNavFeedback = useCallback(() => {
    setNavPending(true);
    if (progressDelayRef.current !== null) window.clearTimeout(progressDelayRef.current);
    progressDelayRef.current = window.setTimeout(() => {
      setShowProgressBar(true);
    }, 150);
    if (navFallbackRef.current !== null) window.clearTimeout(navFallbackRef.current);
    navFallbackRef.current = window.setTimeout(() => {
      setNavPending(false);
      setShowProgressBar(false);
    }, 4000);
  }, []);

  const navigateImmediately = useCallback(
    (rawHref: string) => {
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
      if (nextHref === currentHref) return;
      if (targetUrl.pathname !== window.location.pathname) {
        startNavFeedback();
      }
      router.push(nextHref);
    },
    [router, startNavFeedback],
  );

  const handleWarmPrefetch = useCallback(
    (href: string) => {
      try {
        router.prefetch(href);
      } catch {
        // 忽略预取错误
      }
      void prefetchConsoleRoute(href, { userId: currentUserId, isAdmin });
    },
    [currentUserId, isAdmin, router],
  );

  const handleSwitchAccount = useCallback(
    async (targetUserId: string) => {
      startNavFeedback();
      try {
        await switchAccount(targetUserId);
        const nextAcc = accounts.find((acc) => acc.user_id === targetUserId);
        const nextIsAdmin = nextAcc?.role === 'admin';
        const targetPath = pathname.startsWith('/admin') && !nextIsAdmin ? '/home' : pathname;
        if (targetPath !== pathname) {
          router.replace(targetPath);
        }
        void prefetchConsoleRoute(targetPath, { userId: targetUserId, isAdmin: nextIsAdmin });
        setToast({ message: '已切换活跃账号', type: 'success' });
      } catch (err) {
        setToast({
          message: err instanceof Error ? err.message : '切换账号失败，请重试',
          type: 'error',
        });
      } finally {
        if (progressDelayRef.current !== null) {
          window.clearTimeout(progressDelayRef.current);
          progressDelayRef.current = null;
        }
        setNavPending(false);
        setShowProgressBar(false);
      }
    },
    [accounts, pathname, router, startNavFeedback, switchAccount],
  );

  const switchAccountRef = useRef(handleSwitchAccount);
  useEffect(() => {
    switchAccountRef.current = handleSwitchAccount;
  });

  useEffect(() => {
    const onConsoleNav = (e: Event) => {
      const custom = e as CustomEvent<{ href?: string }>;
      if (custom.detail?.href) {
        navigateImmediately(custom.detail.href);
      }
    };
    const onSwitchAccount = (e: Event) => {
      const custom = e as CustomEvent<{ userId?: string }>;
      if (custom.detail?.userId) {
        void switchAccountRef.current(custom.detail.userId);
      }
    };
    const onSessionsChanged = (e: Event) => {
      const custom = e as CustomEvent<{ count?: number }>;
      if (typeof custom.detail?.count === 'number') {
        setCounts((c) => ({ ...c, ownerId: currentUserId, sessions: custom.detail.count }));
      } else if (currentUserId) {
        api
          .get<{ sessions?: unknown[] }>('/user/sessions')
          .then((d) => {
            if (Array.isArray(d.sessions)) {
              setCounts((c) => ({ ...c, ownerId: currentUserId, sessions: d.sessions!.length }));
            }
          })
          .catch(() => {});
      }
    };
    const onForbidden = (e: Event) => {
      const custom = e as CustomEvent<{ message?: string }>;
      setToast({ message: custom.detail?.message || '无权访问管理后台', type: 'error' });
    };
    window.addEventListener('sso:console-navigate', onConsoleNav);
    window.addEventListener('sso:switch-account', onSwitchAccount);
    window.addEventListener('sso:sessions-changed', onSessionsChanged);
    window.addEventListener('sso:toast', onForbidden);
    return () => {
      window.removeEventListener('sso:console-navigate', onConsoleNav);
      window.removeEventListener('sso:switch-account', onSwitchAccount);
      window.removeEventListener('sso:sessions-changed', onSessionsChanged);
      window.removeEventListener('sso:toast', onForbidden);
      if (progressDelayRef.current !== null) window.clearTimeout(progressDelayRef.current);
      if (navFallbackRef.current !== null) window.clearTimeout(navFallbackRef.current);
    };
  }, [currentUserId, navigateImmediately]);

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

  const handleLogoutOne = async (targetUserId?: string) => {
    try {
      const result = await logoutAccount(targetUserId);
      if (result.remainingCount === 0) {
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
    await logoutAllAccounts();
    router.replace('/login');
  };

  const visibleSections = SECTIONS.filter((sec) => !sec.adminOnly || isAdmin);
  const mobileQuickItems = isAdminRoute && isAdmin ? SECTIONS[1].items : SECTIONS[0].items;

  return (
    <div className="flex min-h-[100dvh] w-full flex-col bg-[var(--bg-canvas)] text-[var(--ink-1)] md:flex-row">
      {/* 仅在切换耗时 > 150ms 或切账号期间展示无阻塞顶置进度条 */}
      <GoogleProgressBar active={showProgressBar || (switchingAccount && navPending)} fixed label="正在加载页面" />

      {/* 桌面端常驻无边框侧栏 */}
      <aside
        aria-label="控制台侧边导航"
        className="hidden w-72 shrink-0 md:sticky md:top-0 md:block md:h-[100dvh]"
      >
        <div className="flex h-full w-72 shrink-0 flex-col justify-between bg-[var(--bg-canvas)]">
          <div className="flex h-16 shrink-0 items-center px-[23px]">
            <Link
              href="/home"
              className="flex min-w-0 items-center gap-3.5 text-[var(--ink-1)] transition-opacity hover:opacity-80"
            >
              <BrandMark size={40} />
              <span className="truncate text-[21px] font-normal tracking-[-0.01em]">SSO 账号</span>
            </Link>
          </div>

          <div className="no-scrollbar flex-1 space-y-6 overflow-y-auto px-4 py-2">
            {visibleSections.map((sec, idx) => (
              <div key={sec.title}>
                {idx > 0 && (
                  <div className="mb-2 px-4 text-[12.5px] font-medium tracking-wide text-[var(--ink-3)]">
                    {sec.title}
                  </div>
                )}
                <nav aria-label={`${sec.title}导航`} className="flex flex-col items-start gap-1.5">
                  {sec.items.map((item) => {
                    const isActive = pathname === item.href;
                    const meta = item.meta ? activeCounts[item.meta] : undefined;
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        onMouseEnter={() => handleWarmPrefetch(item.href)}
                        onFocus={() => handleWarmPrefetch(item.href)}
                        onClick={() => {
                          if (item.href !== pathname) startNavFeedback();
                        }}
                        aria-current={isActive ? 'page' : undefined}
                        className={cn(
                          'group inline-flex w-fit max-w-full items-center gap-3.5 whitespace-nowrap rounded-full py-1.5 pl-1.5 pr-6 text-[15px] transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.2,0,0,1)] active:scale-[0.98]',
                          isActive
                            ? 'bg-[var(--bg-active)] font-semibold text-[var(--nav-active-ink)]'
                            : 'font-medium text-[var(--ink-1)] hover:bg-[var(--bg-hover)]',
                        )}
                      >
                        <span
                          className={cn(
                            'inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-200 ease-[cubic-bezier(0.2,0,0,1)] group-hover:scale-105',
                            isActive ? item.circleActive : item.circleIdle,
                          )}
                        >
                          <Icon icon={item.icon} width={20} height={20} />
                        </span>
                        <span className="truncate">{item.label}</span>
                        {typeof meta === 'number' && meta > 0 && (
                          <span
                            className={cn(
                              'tnum ml-0.5 rounded-full px-2 py-0.5 text-[12px] font-medium leading-none',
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

          <div className="px-6 py-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-[var(--ink-3)]">
              <a
                href="/.well-known/openid-configuration"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:text-[var(--ink-1)]"
              >
                OIDC 发现
              </a>
              <span aria-hidden="true">·</span>
              <a
                href="/api/docs/ai"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:text-[var(--ink-1)]"
              >
                接入文档
              </a>
            </div>
          </div>
        </div>
      </aside>

      {/* 右侧无缝主区（全端统一单一响应式顶栏 + 唯一 AccountPopover 实例） */}
      <div className="flex min-h-[100dvh] min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]">
        <header className="sticky top-0 z-40 shrink-0 bg-[var(--bg-canvas)]/95 pt-[env(safe-area-inset-top,0px)] backdrop-blur-md">
          <div className="flex h-14 items-center justify-between gap-3 px-4 md:h-16 md:px-6 lg:px-8">
            <Link
              href="/home"
              className="flex min-w-0 shrink-0 items-center gap-2.5 text-[var(--ink-1)] md:hidden"
            >
              <BrandMark size={32} />
              <span className="truncate text-[19px] font-normal tracking-[-0.01em]">SSO 账号</span>
            </Link>

            <div className="hidden min-w-0 flex-1 items-center gap-3 md:flex">
              {!isAccountHome && (
                <button
                  type="button"
                  onClick={onOpenPalette}
                  aria-label="打开命令面板与搜索"
                  className="flex h-11 w-full max-w-[480px] cursor-pointer items-center justify-between gap-3 rounded-full bg-[var(--bg-sunken)] px-4 text-[14.5px] text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Icon icon="lucide:search" width={18} height={18} className="shrink-0 text-[var(--ink-2)]" />
                    <span className="truncate">
                      {isAdminRoute ? '搜索用户、应用、日志与系统设置…' : '搜索账号设置与订单…'}
                    </span>
                  </span>
                  <kbd className="shrink-0 rounded-[6px] bg-[var(--bg-surface)]/80 px-1.5 py-0.5 font-mono-cn text-[11px] font-medium text-[var(--ink-3)]">
                    ⌘K
                  </kbd>
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={onOpenPalette}
                aria-label="打开命令面板与搜索"
                className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-hover)] md:hidden"
              >
                <Icon icon="lucide:search" width={19} height={19} />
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
            </div>
          </div>

          {/* 移动端紧凑横向快捷切页胶囊条（个人与平台管理分域高亮） */}
          <nav
            aria-label="移动端快捷导航"
            className="no-scrollbar flex items-center gap-1.5 overflow-x-auto border-b border-[var(--border-hairline)]/60 px-4 pb-2.5 pt-0.5 md:hidden"
          >
            {isAdmin && (
              <Link
                href={isAdminRoute ? '/home' : '/admin'}
                className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-[12.5px] font-medium text-[var(--ink-2)]"
              >
                <Icon icon={isAdminRoute ? 'lucide:user' : 'lucide:shield'} width={13} height={13} />
                <span>{isAdminRoute ? '账号' : '管理'}</span>
              </Link>
            )}
            {mobileQuickItems.map((item) => {
              const isActive = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={isActive ? 'page' : undefined}
                  className={cn(
                    'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12.5px] font-medium transition-colors',
                    isActive
                      ? 'bg-[var(--bg-active)] text-[var(--nav-active-ink)]'
                      : 'bg-[var(--bg-sunken)] text-[var(--ink-2)] hover:text-[var(--ink-1)]',
                  )}
                >
                  <Icon icon={item.icon} width={13} height={13} />
                  <span>{item.shortLabel || item.label}</span>
                </Link>
              );
            })}
          </nav>
        </header>

        <main className="mx-auto w-full max-w-[1280px] min-w-0 flex-1 px-4 pb-[calc(40px+env(safe-area-inset-bottom,0px))] pt-2 sm:px-6 lg:px-8">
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
