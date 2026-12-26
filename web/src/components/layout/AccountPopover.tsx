'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import type { User } from '@/types';
import { cn } from '@/lib/utils';

interface AccountPopoverProps {
  user: User | null;
  isAdmin: boolean;
  onLogout: () => Promise<void>;
  onNavigate?: (href: string) => void;
}

/**
 * 1:1 复刻 Google 账号中心右上角头像弹窗：
 * - 外层冷浅蓝灰大圆角浮卡 + 右上角关闭钮
 * - 内嵌纯白圆角卡片：56px 渐变光环头像（带铅笔编辑徽章）、昵称、账号标识、角色微胶囊、右侧折叠钮
 * - 展开区包含安全性与通行密钥、管理个人资料、退出账号（带加载防抖）
 * - 底部极简页脚：OIDC 发现 · 接入文档
 */
export default function AccountPopover({
  user,
  isAdmin,
  onLogout,
  onNavigate,
}: AccountPopoverProps) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);

  const displayName = user?.display_name || user?.username || '当前用户';
  const secondaryLine = user?.email || (user?.username ? `@${user.username}` : '');
  const initials = displayName.slice(0, 1).toUpperCase();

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
    onNavigate?.(href);
    router.push(href);
  };

  const handleLogoutClick = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await onLogout();
      setOpen(false);
    } finally {
      setLoggingOut(false);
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
          'inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)]',
          open && 'bg-[var(--bg-hover)] ring-2 ring-[var(--accent)]/30',
        )}
      >
        <span className="inline-flex h-8 w-8 overflow-hidden rounded-full">
          {user?.avatar_url ? (
            <img src={user.avatar_url} alt={displayName} className="h-full w-full object-cover" />
          ) : (
            <span className="inline-flex h-full w-full items-center justify-center bg-[var(--ink-btn)] text-[12px] font-medium text-[var(--on-ink-btn)]">
              {initials}
            </span>
          )}
        </span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="账号信息与操作菜单"
          className="anim-popover absolute right-0 top-[calc(100%+10px)] z-50 w-[356px] max-w-[calc(100vw-24px)] origin-top-right rounded-[28px] bg-[#e9eef6] p-3.5 shadow-[var(--shadow-overlay)] ring-1 ring-black/[0.06] dark:bg-[#282a2c] dark:ring-white/[0.08]"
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
          <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-[24px] bg-[var(--bg-surface)]">
            {/* 当前账号主体区 */}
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
                      {user?.avatar_url ? (
                        <img
                          src={user.avatar_url}
                          alt={displayName}
                          className="block h-full w-full object-cover"
                        />
                      ) : (
                        <span className="inline-flex h-full w-full items-center justify-center bg-[var(--ink-btn)] text-[20px] font-medium text-[var(--on-ink-btn)]">
                          {initials}
                        </span>
                      )}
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
                aria-label={expanded ? '收起账号操作' : '展开账号操作'}
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-sunken)] text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Icon
                  icon={expanded ? 'lucide:chevron-up' : 'lucide:chevron-down'}
                  width={16}
                  height={16}
                />
              </button>
            </div>

            {/* 可收起操作行 */}
            {expanded && (
              <div className="divide-y divide-[var(--border-hairline)]">
                <button
                  type="button"
                  onClick={() => go('/security')}
                  className="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3.5 text-left text-[14px] font-medium text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-canvas)]/70"
                >
                  <Icon
                    icon="lucide:shield-check"
                    width={18}
                    height={18}
                    className="shrink-0 text-[var(--accent)]"
                  />
                  <span>安全性与通行密钥</span>
                </button>

                <button
                  type="button"
                  onClick={() => go('/profile')}
                  className="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3.5 text-left text-[14px] font-medium text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-canvas)]/70"
                >
                  <Icon
                    icon="lucide:id-card"
                    width={18}
                    height={18}
                    className="shrink-0 text-[var(--accent)]"
                  />
                  <span>管理个人资料</span>
                </button>

                <button
                  type="button"
                  disabled={loggingOut}
                  onClick={() => void handleLogoutClick()}
                  className="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3.5 text-left text-[14px] font-medium text-[var(--ink-1)] transition-colors hover:bg-[var(--err-soft)]/65 hover:text-[var(--err)] disabled:pointer-events-none disabled:opacity-50"
                >
                  <Icon icon="lucide:log-out" width={18} height={18} className="shrink-0" />
                  <span>{loggingOut ? '正在退出…' : '退出账号'}</span>
                </button>
              </div>
            )}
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
