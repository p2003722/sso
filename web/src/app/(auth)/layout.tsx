'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from '@iconify/react';
import { AuthCardProvider, useAuthCard } from '@/contexts/AuthCardContext';
import Avatar from '@/components/ui/Avatar';
import { BrandMark } from '@/components/ui/BrandMark';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { cn } from '@/lib/utils';

const AUTH_COPY: Record<string, { title: string; subtitle?: string }> = {
  '/login': {
    title: '登录',
    subtitle: '使用你的 SSO 账号',
  },
  '/register': {
    title: '创建账号',
    subtitle: '创建你的 SSO 账号，通行全部应用',
  },
  '/forgot-password': {
    title: '找回密码',
    subtitle: '通过已验证的联系方式或管理员重置码恢复访问。',
  },
  '/reset-password': {
    title: '重置密码',
    subtitle: '请为你的账号设置一个新的高强度密码。',
  },
  '/2fa': {
    title: '两步验证',
    subtitle: '请完成额外的安全验证以确认是你本人。',
  },
  '/2fa/setup': {
    title: '配置两步验证',
    subtitle: '当前策略要求绑定验证方式以保障账号安全。',
  },
  '/social-bind': {
    title: '关联账号',
    subtitle: '将第三方身份绑定到已有账号或直接创建新账号。',
  },
  '/recover-account': {
    title: '恢复账号',
    subtitle: '撤销待注销申请并恢复你的统一账号。',
  },
};

const COPYRIGHT_TEXT = process.env.NEXT_PUBLIC_COPYRIGHT || '© 2026 SSO Portal';

function AuthCardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || '/login';
  const { busy, headerOverride } = useAuthCard();
  const defaultCopy =
    Object.entries(AUTH_COPY).find(([prefix]) => pathname.startsWith(prefix))?.[1] ||
    AUTH_COPY['/login'];

  const title = headerOverride?.title ?? defaultCopy.title;
  const subtitle =
    headerOverride && 'subtitle' in headerOverride ? headerOverride.subtitle : defaultCopy.subtitle;
  const accountChip = headerOverride?.accountChip || null;

  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[var(--bg-canvas)] px-4 py-8 sm:px-6">
      <main className="anim-page-in relative w-full max-w-[1040px] overflow-hidden rounded-[28px] bg-[var(--bg-surface)] p-7 sm:p-9 dark:ring-1 dark:ring-white/[0.06]">
        {/* Google 原版顶部 4px 双层不确定蓝进度条 */}
        {busy && (
          <div className="g-progress-track" role="progressbar" aria-label="正在处理">
            <div className="g-progress-bar g-progress-primary">
              <span className="g-progress-inner" />
            </div>
            <div className="g-progress-bar g-progress-secondary">
              <span className="g-progress-inner" />
            </div>
          </div>
        )}

        <div
          className={cn(
            'transition-opacity duration-150',
            busy && 'pointer-events-none select-none opacity-45',
          )}
        >
          {/* Logo 独立独占顶行，确保下方左栏 h1 与右栏输入框顶缘水平齐平 */}
          <div className="mb-6">
            <Link
              href="/"
              aria-label="返回 SSO 账号介绍页"
              className="inline-flex rounded-[12px] transition-opacity hover:opacity-85"
            >
              <BrandMark
                size={44}
                className="rounded-[12px] !bg-[var(--contrast-btn)] !text-[var(--on-contrast-btn)]"
              />
            </Link>
          </div>

          <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-2 lg:gap-12">
            <div className="min-w-0">
              <h1 className="text-[clamp(28px,3.2vw,36px)] font-normal leading-[1.2] tracking-normal text-[var(--ink-1)]">
                {title}
              </h1>
              {subtitle && (
                <p className="mt-4 max-w-[28ch] text-[15px] leading-[1.6] text-[var(--ink-2)]">
                  {subtitle}
                </p>
              )}

              {accountChip && (
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={accountChip.onClick}
                    title="点击切换其他账号"
                    className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 pl-1.5 pr-3 text-[13.5px] font-medium text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <Avatar
                      src={accountChip.avatarUrl}
                      name={accountChip.name || accountChip.label}
                      size="sm"
                      className="!h-5 !w-5 !text-[10px]"
                    />
                    <span className="max-w-[220px] truncate">{accountChip.label}</span>
                    <Icon
                      icon="lucide:chevron-down"
                      width={14}
                      height={14}
                      className="shrink-0 text-[var(--ink-2)]"
                    />
                  </button>
                </div>
              )}
            </div>

            <div className="w-full min-w-0">{children}</div>
          </div>
        </div>
      </main>

      <footer className="mt-4 flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-3 px-1 text-[12px] text-[var(--ink-3)]">
        <ThemeToggle showLabel placement="top-start" className="-ml-2" />

        <div className="flex flex-wrap items-center gap-5">
          <a
            href="/.well-known/openid-configuration"
            target="_blank"
            rel="noreferrer"
            className="transition-colors hover:text-[var(--ink-1)]"
          >
            OIDC 发现
          </a>
          <a
            href="/api/docs/ai"
            target="_blank"
            rel="noreferrer"
            className="transition-colors hover:text-[var(--ink-1)]"
          >
            接入文档
          </a>
          <span className="tnum">{COPYRIGHT_TEXT}</span>
        </div>
      </footer>
    </div>
  );
}

/**
 * 认证页统一外壳（Google 2026 双栏卡片 + 顶部蓝进度条 + 白幕 + 左栏账号切换药丸）。
 */
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <AuthCardProvider>
      <AuthCardShell>{children}</AuthCardShell>
    </AuthCardProvider>
  );
}
