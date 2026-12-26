'use client';

import { usePathname } from 'next/navigation';
import { BrandMark } from '@/components/ui/BrandMark';
import ThemeToggle from '@/components/ui/ThemeToggle';

const AUTH_COPY: Record<string, { title: string; subtitle: string }> = {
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

/**
 * 认证页统一外壳（Google 2026 无顶栏纯白双栏卡片）：
 * - 全屏 #f0f4f9 / #0f1012 画布，无多余导航栏与竖分割线
 * - 左栏展示自有光谱点阵小徽标 + 页面动态主标题 + 短副文
 * - 卡外底部保留协议发现/文档链接、主题切换与版权信息
 */
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname() || '/login';
  const copy =
    Object.entries(AUTH_COPY).find(([prefix]) => pathname.startsWith(prefix))?.[1] ||
    AUTH_COPY['/login'];

  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[var(--bg-canvas)] px-4 py-8 sm:px-6">
      <main className="anim-page-in w-full max-w-[960px] rounded-[28px] bg-[var(--bg-surface)] p-7 sm:p-10 lg:px-11 lg:py-10 dark:ring-1 dark:ring-white/[0.06]">
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[0.86fr_1.14fr] lg:gap-12">
          <div className="min-w-0">
            <BrandMark
              size={40}
              className="rounded-[12px] !bg-[var(--contrast-btn)] !text-[var(--on-contrast-btn)]"
            />

            <h1 className="mt-5 text-[clamp(28px,3.2vw,36px)] font-normal leading-[1.2] tracking-normal text-[var(--ink-1)]">
              {copy.title}
            </h1>
            <p className="mt-3 max-w-[28ch] text-[15px] leading-[1.6] text-[var(--ink-2)]">
              {copy.subtitle}
            </p>
          </div>

          <div className="w-full min-w-0">{children}</div>
        </div>
      </main>

      <footer className="mt-4 flex w-full max-w-[960px] flex-wrap items-center justify-between gap-3 px-1 text-[12px] text-[var(--ink-3)]">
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
