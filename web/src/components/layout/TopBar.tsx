'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import ThemeToggle from '@/components/ui/ThemeToggle';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/DropdownMenu';

interface TopBarProps {
  onOpenPalette: () => void;
}

/**
 * 全局控制台顶栏：
 * - 固定高度 56px (h-14)，半透明毛玻璃 + 1px 内高光 + 发丝底框
 * - 低存在感主题切换 + 基于 Radix DropdownMenu 的账户菜单
 */
export default function TopBar({ onOpenPalette }: TopBarProps) {
  const { user, isAdmin, logout } = useAuth();
  const router = useRouter();
  const initials = (user?.display_name || user?.username || '用').slice(0, 2).toUpperCase();

  const handleLogout = async () => {
    await logout();
    router.replace('/login');
  };

  return (
    <header className="sticky top-0 z-40 flex h-14 w-full items-center gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/80 px-4 shadow-[inset_0_1px_0_var(--glass-line)] backdrop-blur-md sm:px-6">
      <Link
        href="/"
        className="flex shrink-0 items-center gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-[var(--ink-1)]"
      >
        <img
          src={process.env.NEXT_PUBLIC_LOGO_URL || '/logo.svg'}
          alt="Logo"
          className="h-7 w-7 rounded-[var(--rad-xs)] border border-[var(--border-hairline)] object-cover"
        />
        <span>账号中心</span>
      </Link>

      <button
        type="button"
        onClick={onOpenPalette}
        aria-label="打开命令面板与搜索"
        className="ml-auto flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[var(--rad-sm)] border border-transparent bg-transparent text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)] sm:ml-6 sm:h-9 sm:w-full sm:max-w-[420px] sm:justify-between sm:rounded-[var(--rad-pill)] sm:border-[var(--border-hairline)] sm:bg-[var(--bg-surface)] sm:px-3.5 sm:text-[13px] sm:text-[var(--ink-3)] sm:hover:border-[var(--border-strong)] sm:hover:bg-[var(--bg-surface)]"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Icon icon="lucide:search" width={15} height={15} className="shrink-0" />
          <span className="hidden truncate sm:inline">搜索设置与功能，如：密码、设备、通行密钥…</span>
        </span>
        <kbd className="hidden shrink-0 rounded-[var(--rad-xs)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-3)] sm:inline-block">
          ⌘K
        </kbd>
      </button>

      <div className="flex items-center gap-1.5 sm:ml-auto">
        <ThemeToggle />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="账户菜单"
              title={user?.display_name || user?.username || '账户菜单'}
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-[var(--border-default)] bg-[var(--bg-sunken)] text-[12px] font-semibold text-[var(--ink-1)] transition-[border-color,transform] duration-150 hover:border-[var(--accent)] active:scale-[0.96]"
            >
              {user?.avatar_url ? (
                <img src={user.avatar_url} alt="" className="h-full w-full object-cover" />
              ) : (
                initials
              )}
            </button>
          </DropdownMenuTrigger>

          <DropdownMenuContent align="end" sideOffset={8} className="w-52">
            <DropdownMenuLabel className="flex flex-col gap-0.5 py-2">
              <span className="truncate text-[13px] font-semibold text-[var(--ink-1)]">
                {user?.display_name || user?.username || '当前用户'}
              </span>
              {user?.email && (
                <span className="truncate text-[11px] font-normal text-[var(--ink-3)]">
                  {user.email}
                </span>
              )}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => router.push('/profile')}>
              <Icon icon="lucide:user" width={15} height={15} />
              <span>个人信息</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => router.push('/sessions')}>
              <Icon icon="lucide:monitor" width={15} height={15} />
              <span>会话管理</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => router.push('/logs')}>
              <Icon icon="lucide:file-text" width={15} height={15} />
              <span>安全日志</span>
            </DropdownMenuItem>
            {isAdmin && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => router.push('/admin')}>
                  <Icon icon="lucide:layout-dashboard" width={15} height={15} />
                  <span>平台控制面板</span>
                </DropdownMenuItem>
              </>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem danger onSelect={handleLogout}>
              <Icon icon="lucide:log-out" width={15} height={15} />
              <span>退出登录</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
