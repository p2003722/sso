'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api';
import Tooltip from '@/components/ui/Tooltip';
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

interface RailProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
}

/**
 * 控制台左导航脊（Rail）：
 * - 桌面 (>900px)：228px 宽（可手动折叠至 64px 图标脊）
 * - 中屏 (761px–900px)：自动收成 64px 图标脊（仅隐藏 .rail .rail-label）
 * - 竖屏 (≤760px)：彻底隐藏左轨，由 MobileNavStrip 在顶栏下方接管为 sticky 横向页眉带
 */
export function Rail({ collapsed, onToggleCollapse }: RailProps) {
  const pathname = usePathname();
  const { isAdmin } = useAuth();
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

  const visibleSections = SECTIONS.filter((sec) => !sec.adminOnly || isAdmin);

  return (
    <aside
      aria-label="主导航"
      data-collapsed={collapsed ? 'true' : 'false'}
      className={cn(
        'rail sticky top-14 hidden h-[calc(100dvh-56px)] shrink-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-rail)] transition-[width] duration-200 ease-[var(--ease-out)] min-[761px]:flex',
        collapsed ? 'w-16 px-2 py-4' : 'w-[228px] px-3 py-4 max-[900px]:w-16 max-[900px]:px-2',
      )}
    >
      <div className="no-scrollbar flex flex-1 flex-col gap-5 overflow-y-auto">
        {visibleSections.map((sec) => (
          <div key={sec.title} className="flex flex-col gap-0.5">
            <div
              className={cn(
                'rail-label px-2.5 pb-1.5 text-[11px] font-medium tracking-[0.02em] text-[var(--ink-3)] max-[900px]:hidden',
                collapsed && 'hidden',
              )}
            >
              {sec.title}
            </div>
            {sec.items.map((item) => {
              const isActive = pathname === item.href;
              const meta = item.meta ? counts[item.meta] : undefined;

              return (
                <Tooltip key={item.href} content={item.label} side="right" disabled={!collapsed}>
                  <Link
                    href={item.href}
                    title={item.label}
                    className={cn(
                      'group flex h-9 items-center gap-2.5 rounded-[var(--rad-sm)] px-2.5 text-[13.5px] font-medium transition-[background-color,color] duration-150',
                      collapsed && 'justify-center px-0',
                      'max-[900px]:justify-center max-[900px]:px-0',
                      isActive
                        ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                        : 'text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]',
                    )}
                  >
                    <Icon icon={item.icon} width={17} height={17} className="shrink-0" />
                    <span
                      className={cn(
                        'rail-label min-w-0 flex-1 truncate max-[900px]:hidden',
                        collapsed && 'hidden',
                      )}
                    >
                      {item.label}
                    </span>
                    {typeof meta === 'number' && meta > 0 && (
                      <span
                        className={cn(
                          'rail-label tnum ml-auto rounded-[var(--rad-pill)] px-1.5 py-0.5 text-[11px] font-semibold leading-none max-[900px]:hidden',
                          collapsed && 'hidden',
                          isActive
                            ? 'bg-[var(--accent)]/15 text-[var(--accent)]'
                            : 'bg-[var(--bg-surface)] text-[var(--ink-3)]',
                        )}
                      >
                        {meta}
                      </span>
                    )}
                  </Link>
                </Tooltip>
              );
            })}
          </div>
        ))}
      </div>

      <div className="mt-auto border-t border-[var(--border-hairline)] pt-3 max-[900px]:hidden">
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? '展开导航栏' : '折叠导航栏'}
          className={cn(
            'flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[var(--rad-sm)] px-2.5 text-[13px] font-medium text-[var(--ink-3)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]',
            collapsed && 'justify-center px-0',
          )}
        >
          <Icon
            icon="lucide:chevrons-left"
            width={16}
            height={16}
            className={cn('shrink-0 transition-transform duration-200', collapsed && 'rotate-180')}
          />
          <span className={cn('rail-label truncate', collapsed && 'hidden')}>折叠导航</span>
        </button>
      </div>
    </aside>
  );
}

/**
 * 竖屏 (≤760px) 顶栏下方 sticky 页眉导航横带（严禁底部 tabbar）。
 */
export function MobileNavStrip() {
  const pathname = usePathname();
  const { isAdmin } = useAuth();
  const allItems = SECTIONS.filter((s) => !s.adminOnly || isAdmin).flatMap((s) => s.items);

  return (
    <nav
      aria-label="移动端快捷导航"
      className="no-scrollbar sticky top-14 z-30 flex w-full items-center gap-1.5 overflow-x-auto border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/90 px-4 py-2 backdrop-blur-md min-[761px]:hidden"
    >
      {allItems.map((item) => {
        const isActive = pathname === item.href;
        return (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--rad-pill)] px-3 py-1.5 text-[12.5px] font-medium transition-colors duration-150',
              isActive
                ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                : 'text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]',
            )}
          >
            <Icon icon={item.icon} width={14} height={14} className="shrink-0" />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

export default Rail;
