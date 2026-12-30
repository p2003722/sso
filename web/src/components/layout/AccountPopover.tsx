'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import type { AccountSlot, User } from '@/types';
import Avatar from '@/components/ui/Avatar';
import Collapsible from '@/components/ui/Collapsible';
import SegmentedControl from '@/components/ui/SegmentedControl';
import Spinner from '@/components/ui/Spinner';
import { useAnimatedOpen } from '@/hooks/useAnimatedOpen';
import {
  applyThemeMode,
  getThemeMode,
  setThemeMode as persistThemeMode,
  type ThemeMode,
} from '@/lib/theme';
import { cn } from '@/lib/utils';

const subscribeTheme = (callback: () => void) => {
  window.addEventListener('storage', callback);
  window.addEventListener('sso:theme-change', callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener('sso:theme-change', callback);
  };
};
const getServerThemeMode = (): ThemeMode => 'system';

interface AccountPopoverProps {
  user: User | null;
  accounts: AccountSlot[];
  maxAccounts: number;
  switchingAccount: boolean;
  isAdmin: boolean;
  onSwitchAccount: (userId: string) => Promise<void>;
  onLogoutOne: (userId?: string) => Promise<void>;
  onLogoutAll: () => Promise<void>;
}

/**
 * 1:1 复刻 Google 账号中心右上角多账号切换浮卡：
 * - 双向进出场缩放淡入/淡出（useAnimatedOpen + data-side="bottom" data-align="end"）
 * - 外层冷浅蓝灰大圆角浮卡 + 右上角关闭按钮
 * - 内嵌纯白圆角卡：52px 彩色光环头像 + 昵称/邮箱/角色微胶囊 + 平滑旋转折叠钮
 * - 展开区：其他已登录账号行（整行切换、右侧低调独立退出）、添加其他账号、退出账号 / 退出所有账号
 */
export default function AccountPopover({
  user,
  accounts,
  maxAccounts,
  switchingAccount,
  isAdmin,
  onSwitchAccount,
  onLogoutOne,
  onLogoutAll,
}: AccountPopoverProps) {
  const router = useRouter();
  const pathname = usePathname() || '/home';
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const { rendered, state } = useAnimatedOpen(open, 150);
  const themeMode = useSyncExternalStore(subscribeTheme, getThemeMode, getServerThemeMode);

  // 常驻初始化外观主题与跟随系统深浅色变化（不盲写 localStorage 覆盖其他标签页）
  useEffect(() => {
    applyThemeMode(getThemeMode());
  }, []);

  useEffect(() => {
    if (themeMode !== 'system') return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyThemeMode('system');
    mediaQuery.addEventListener('change', onChange);
    return () => mediaQuery.removeEventListener('change', onChange);
  }, [themeMode]);

  const displayName = user?.display_name || user?.username || '当前用户';
  const secondaryLine = user?.email || (user?.username ? `@${user.username}` : '');

  const otherAccounts = accounts.filter((acc) => acc.user_id !== user?.id && !acc.is_active);
  const hasMultipleAccounts = accounts.length >= 2;
  const reachedLimit = accounts.length >= maxAccounts;
  const isBusy = switchingAccount || busyAction !== null;

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  const handleAddAccount = () => {
    if (reachedLimit || isBusy) return;
    setOpen(false);
    router.push(`/login?add_account=1&redirect=${encodeURIComponent(pathname)}`);
  };

  const handleSwitch = async (userId: string) => {
    if (isBusy) return;
    setBusyAction(`switch:${userId}`);
    try {
      await onSwitchAccount(userId);
      setOpen(false);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveOther = async (userId: string) => {
    if (isBusy) return;
    setBusyAction(`remove:${userId}`);
    try {
      await onLogoutOne(userId);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrimaryLogout = async () => {
    if (isBusy) return;
    setBusyAction('logout-primary');
    try {
      if (hasMultipleAccounts) {
        await onLogoutAll();
      } else {
        await onLogoutOne();
      }
      setOpen(false);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => {
          setOpen((prev) => {
            const next = !prev;
            if (next) setExpanded(true);
            return next;
          });
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${displayName} 的账号菜单`}
        title={displayName}
        className={cn(
          'inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full transition-[background-color,box-shadow,transform] duration-150 hover:bg-[var(--bg-hover)] active:scale-[0.96]',
          open && 'bg-[var(--bg-hover)] ring-2 ring-[var(--accent)]/30',
        )}
      >
        <span className="inline-flex h-9 w-9 overflow-hidden rounded-full">
          <Avatar src={user?.avatar_url} name={displayName} size="sm" className="!h-9 !w-9 border-0" />
        </span>
      </button>

      {rendered && (
        <div
          role="dialog"
          aria-label="账号信息与切换菜单"
          data-state={state}
          data-side="bottom"
          data-align="end"
          className={cn(
            'anim-popover absolute right-0 top-[calc(100%+10px)] z-50 w-[356px] max-w-[calc(100vw-24px)] rounded-[28px] bg-[#e9eef6] p-3.5 shadow-[var(--shadow-overlay)] ring-1 ring-black/[0.06] dark:bg-[#282a2c] dark:ring-white/[0.08]',
            state === 'closed' && 'pointer-events-none',
          )}
        >
          {/* 顶部右侧关闭按钮 */}
          <div className="mb-2 flex items-center justify-end pr-0.5">
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="关闭账号菜单"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors hover:bg-black/[0.06] hover:text-[var(--ink-1)] dark:hover:bg-white/[0.08]"
            >
              <Icon icon="lucide:x" width={18} height={18} />
            </button>
          </div>

          {/* 内嵌纯白大圆角卡片 */}
          <div className="overflow-hidden rounded-[24px] bg-[var(--bg-surface)]">
            {/* 当前活跃账号主体行 */}
            <div className="flex items-center gap-3.5 p-4">
              <div className="relative shrink-0">
                <div
                  className="rounded-full p-[2px]"
                  style={{
                    background:
                      'conic-gradient(from 210deg, #48f08b, #5e9bff, #0b57d0, #ffbdf9, #fcc934, #48f08b)',
                  }}
                >
                  <div className="rounded-full bg-[var(--bg-surface)] p-[2px]">
                    <div className="h-[52px] w-[52px] overflow-hidden rounded-full bg-[var(--bg-sunken)]">
                      <Avatar src={user?.avatar_url} name={displayName} size="md" className="!h-[52px] !w-[52px] border-0 !text-[20px]" />
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => go('/profile')}
                  aria-label="编辑头像与个人资料"
                  title="编辑头像与个人资料"
                  className="absolute -bottom-0.5 -right-0.5 inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--ink-1)] shadow-[0_1px_4px_rgb(0_0_0/0.2)] ring-1 ring-black/[0.06] transition hover:bg-[var(--bg-hover)] dark:ring-white/[0.12]"
                >
                  <Icon icon="lucide:pencil" width={11} height={11} />
                </button>
              </div>

              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-semibold leading-[1.35] text-[var(--ink-1)]">
                  {displayName}
                </div>
                {secondaryLine && (
                  <div className="mt-0.5 truncate text-[12.5px] leading-[1.35] text-[var(--ink-2)]">
                    {secondaryLine}
                  </div>
                )}
                <div className="mt-1.5">
                  {isAdmin ? (
                    <span className="inline-flex items-center rounded-full bg-gradient-to-r from-[#d3e3fd] via-[#e9ddff] to-[#d3e3fd] px-2.5 py-0.5 text-[11px] font-semibold text-[#041e49] ring-1 ring-[#0b57d0]/20 dark:from-[#0842a0]/70 dark:via-[#4f378b]/70 dark:to-[#0842a0]/70 dark:text-[#e8f0fe] dark:ring-[#a8c7fa]/35">
                      管理员
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                      SSO 账号
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                aria-expanded={expanded}
                aria-label={expanded ? '收起账号列表' : '展开账号列表'}
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-sunken)] text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Icon
                  icon="lucide:chevron-down"
                  width={16}
                  height={16}
                  className={cn(
                    'transition-transform duration-200 ease-[cubic-bezier(0.2,0,0,1)]',
                    expanded && 'rotate-180',
                  )}
                />
              </button>
            </div>

            {/* 可双向平滑折叠的账号与操作列表 */}
            <Collapsible open={expanded}>
              <div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
                {otherAccounts.map((acc) => {
                  const accName = acc.display_name || acc.username;
                  const accSecondary = acc.email || `@${acc.username}`;
                  const isSwitchingThis = busyAction === `switch:${acc.user_id}`;
                  const isRemovingThis = busyAction === `remove:${acc.user_id}`;
                  return (
                    <div
                      key={acc.user_id}
                      className="group flex w-full items-center gap-2 pr-3 transition-colors hover:bg-[var(--bg-canvas)]/75"
                    >
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSwitch(acc.user_id)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 py-3 pl-5 pr-2 text-left disabled:pointer-events-none disabled:opacity-60"
                      >
                        <Avatar
                          src={acc.avatar_url}
                          name={accName}
                          size="sm"
                          className="!h-9 !w-9 shrink-0 !text-[13px]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[14px] font-medium leading-[1.35] text-[var(--ink-1)]">
                            {accName}
                          </div>
                          <div className="truncate text-[12px] leading-[1.35] text-[var(--ink-2)]">
                            {accSecondary}
                          </div>
                        </div>
                        {isSwitchingThis && <Spinner size="sm" className="shrink-0" />}
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label={`退出账号 ${accName}`}
                        title="仅退出此账号"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleRemoveOther(acc.user_id);
                        }}
                        className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-3)] opacity-100 transition-[opacity,background-color,color] duration-150 hover:bg-[var(--err-soft)]/70 hover:text-[var(--err)] focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 disabled:pointer-events-none disabled:opacity-40"
                      >
                        {isRemovingThis ? (
                          <Spinner size="sm" className="!h-3.5 !w-3.5" />
                        ) : (
                          <Icon icon="lucide:log-out" width={14} height={14} />
                        )}
                      </button>
                    </div>
                  );
                })}

                <button
                  type="button"
                  disabled={reachedLimit || isBusy}
                  onClick={handleAddAccount}
                  className="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3.5 text-left text-[14px] font-medium text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-canvas)]/75 disabled:pointer-events-none disabled:opacity-50"
                >
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-sunken)] text-[var(--accent)]">
                    <Icon icon="lucide:plus" width={17} height={17} />
                  </span>
                  <span className="truncate">
                    {reachedLimit ? `已达账号上限（${maxAccounts} 个）` : '添加其他账号'}
                  </span>
                </button>

                {hasMultipleAccounts && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={async () => {
                      if (isBusy) return;
                      setBusyAction('logout-current');
                      try {
                        await onLogoutOne(user?.id);
                        setOpen(false);
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                    className="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left text-[14px] font-medium text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-canvas)]/75 disabled:pointer-events-none disabled:opacity-50"
                  >
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center text-[var(--ink-2)]">
                      <Icon icon="lucide:user-minus" width={17} height={17} />
                    </span>
                    <span>
                      {busyAction === 'logout-current' ? '正在退出…' : '退出当前账号'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handlePrimaryLogout()}
                  className="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3.5 text-left text-[14px] font-medium text-[var(--ink-1)] transition-colors hover:bg-[var(--err-soft)]/65 hover:text-[var(--err)] disabled:pointer-events-none disabled:opacity-50"
                >
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center">
                    <Icon icon="lucide:log-out" width={18} height={18} />
                  </span>
                  <span>
                    {busyAction === 'logout-primary'
                      ? '正在退出…'
                      : hasMultipleAccounts
                        ? '退出所有账号'
                        : '退出账号'}
                  </span>
                </button>
              </div>
            </Collapsible>
          </div>

          {/* 独立外观颜色选择微卡（共享 GPU 滑动三段胶囊，点击不关闭弹窗） */}
          <div className="mt-2 flex items-center justify-between gap-3 rounded-[20px] bg-[var(--bg-surface)] px-4 py-2.5">
            <span className="inline-flex shrink-0 items-center gap-2 text-[13px] font-medium text-[var(--ink-2)]">
              <Icon icon="lucide:sun-moon" width={16} height={16} className="text-[var(--ink-3)]" />
              <span>外观</span>
            </span>
            <div className="w-[196px] shrink-0">
              <SegmentedControl<ThemeMode>
                size="sm"
                value={themeMode}
                onChange={(next) => {
                  persistThemeMode(next);
                }}
                options={[
                  { key: 'light', label: '浅色', icon: <Icon icon="lucide:sun" width={12} height={12} /> },
                  { key: 'dark', label: '深色', icon: <Icon icon="lucide:moon" width={12} height={12} /> },
                  { key: 'system', label: '系统', icon: <Icon icon="lucide:laptop" width={12} height={12} /> },
                ]}
              />
            </div>
          </div>

          {/* 底部极简页脚 */}
          <div className="mt-3 flex items-center justify-center gap-2 text-[12px] text-[var(--ink-2)]">
            <a
              href="/.well-known/openid-configuration"
              target="_blank"
              rel="noreferrer"
              className="rounded-md px-1.5 py-0.5 transition-colors hover:bg-black/[0.05] hover:text-[var(--ink-1)] dark:hover:bg-white/[0.08]"
            >
              OIDC 发现
            </a>
            <span aria-hidden="true">·</span>
            <a
              href="/api/docs/ai"
              target="_blank"
              rel="noreferrer"
              className="rounded-md px-1.5 py-0.5 transition-colors hover:bg-black/[0.05] hover:text-[var(--ink-1)] dark:hover:bg-white/[0.08]"
            >
              接入文档
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
