'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from '@iconify/react';
import { AuthCardProvider, useAuthCard } from '@/contexts/AuthCardContext';
import Avatar from '@/components/ui/Avatar';
import { BrandMark } from '@/components/ui/BrandMark';
import { GoogleProgressBar } from '@/components/ui/GoogleProgressBar';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { cn } from '@/lib/utils';
import { useBranding } from '@/contexts/BrandingContext';

const AUTH_COPY: Record<string, { title: string; subtitle?: string }> = {
  '/setup': {
    title: '系统初始化',
    subtitle: '创建内置超级管理员账号（admin）并配置站点基础信息',
  },
  '/login': {
    title: '登录',
  },
  '/register': {
    title: '创建账号',
  },
  '/forgot-password': {
    title: '找回密码',
    subtitle: '请输入您的用户名、邮箱或手机号',
  },
  '/reset-password': {
    title: '重置密码',
    subtitle: '请为您的账号设置新的高强度密码',
  },
  '/2fa/setup': {
    title: '配置两步验证',
    subtitle: '当前策略要求绑定验证方式以保障账号安全',
  },
  '/2fa': {
    title: '两步验证',
    subtitle: '请完成额外的安全验证以确认是您本人',
  },
  '/social-bind': {
    title: '关联账号',
    subtitle: '将第三方身份绑定到已有账号或直接创建新账号',
  },
  '/social-login': {
    title: '第三方登录',
    subtitle: '选择已关联的平台账号快速验证并登录',
  },
  '/recover-account': {
    title: '恢复账号',
    subtitle: '撤销待注销申请并恢复您的统一账号',
  },
  '/passkey-prompt': {
    title: '更快登录',
  },
};

function AuthCardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || '/login';
  const { brand_name, copyright_text } = useBranding();
  const { busy, headerOverride, transitionDir, routeExiting, hasNavigated } = useAuthCard();
  const defaultCopy =
    Object.entries(AUTH_COPY).find(([prefix]) => pathname.startsWith(prefix))?.[1] ||
    AUTH_COPY['/login'];

  const dynamicSubtitle =
    pathname.startsWith('/register')
      ? `创建你的 ${brand_name}，通行全部应用`
      : pathname.startsWith('/login')
        ? `使用你的 ${brand_name}`
        : defaultCopy.subtitle;
  const title = headerOverride?.title ?? defaultCopy.title;
  const subtitle =
    headerOverride && 'subtitle' in headerOverride ? headerOverride.subtitle : dynamicSubtitle;
  const accountChip = headerOverride?.accountChip || null;

  const routeAnimClass = routeExiting
    ? transitionDir === 'forward'
      ? 'anim-step-exit-forward'
      : 'anim-step-exit-backward'
    : hasNavigated
      ? transitionDir === 'forward'
        ? 'anim-step-forward'
        : 'anim-step-backward'
      : '';

  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-between bg-[var(--bg-surface)] px-0 py-0 sm:justify-center sm:bg-[var(--bg-canvas)] sm:px-6 sm:py-8">
      <main className="anim-page-in relative flex w-full max-w-[1040px] flex-1 flex-col overflow-hidden bg-[var(--bg-surface)] px-6 pb-6 pt-[calc(24px+env(safe-area-inset-top,0px))] sm:flex-initial sm:rounded-[28px] sm:p-9 lg:min-h-[416px] sm:dark:ring-1 sm:dark:ring-white/[0.06]">
        {/* Google 原版顶部 4px 双层不确定蓝进度条（结束时继续滑行并在 250ms 内平滑渐隐） */}
        <GoogleProgressBar active={busy} label="正在处理" />

        <div
          aria-busy={busy}
          inert={busy || undefined}
          className={cn(
            'flex flex-1 flex-col transition-opacity duration-150',
            busy && 'pointer-events-none select-none opacity-45',
          )}
        >
          {/* Logo 固定独占顶行（48px 外盒内缩 40px 图形，对齐 Google 光学等重），下方双栏随路由统一退场/飞入 */}
          <div className="mb-6">
            <Link
              href="/"
              aria-label="返回 SSO 账号介绍页"
              className="inline-flex h-12 w-12 items-center justify-center rounded-[12px] transition-opacity hover:opacity-85"
            >
              <BrandMark size={40} />
            </Link>
          </div>

          <div
            key={pathname}
            className={cn(
              'grid flex-1 grid-cols-1 items-stretch gap-8 lg:grid-cols-2 lg:gap-12',
              routeAnimClass,
            )}
          >
            <div className="min-w-0">
              <h1 className="text-[32px] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)] sm:text-[36px] sm:leading-[1.222] 2xl:text-[44px] 2xl:leading-[1.182]">
                {title}
              </h1>
              {subtitle && (
                <p className="mt-4 max-w-[32ch] text-[16px] leading-[1.5] text-[var(--ink-1)]">
                  {subtitle}
                </p>
              )}

              {accountChip && (
                <div className="mt-4">
                  {accountChip.onClick ? (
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
                  ) : (
                    <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 pl-1.5 pr-3 text-[13.5px] font-medium text-[var(--ink-1)]">
                      <Avatar
                        src={accountChip.avatarUrl}
                        name={accountChip.name || accountChip.label}
                        size="sm"
                        className="!h-5 !w-5 !text-[10px]"
                      />
                      <span className="max-w-[240px] truncate">{accountChip.label}</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex w-full min-w-0 flex-col lg:pt-2">{children}</div>
          </div>
        </div>
      </main>

      <footer className="flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-3 px-6 pb-[calc(20px+env(safe-area-inset-bottom,0px))] pt-2 text-[12px] text-[var(--ink-3)] sm:mt-4 sm:px-5 sm:pb-0 sm:pt-0">
        <ThemeToggle showLabel placement="top-start" />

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
          <span className="tnum">{copyright_text}</span>
        </div>
      </footer>
    </div>
  );
}

/**
 * 认证页统一外壳（Google 原厂 1040px / 76px 中缝 / 48px 官方 Logo / 双层进度条 / 跨页退场飞入）。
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
