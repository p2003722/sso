import Link from 'next/link';
import { Icon } from '@iconify/react';
import BrandPanel from '@/components/auth/BrandPanel';
import ThemeToggle from '@/components/ui/ThemeToggle';

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-h-[100dvh] grid-cols-1 bg-[var(--bg-canvas)] lg:grid-cols-2">
      <div className="flex min-h-[100dvh] flex-col items-center justify-between px-5 py-5 sm:px-8">
        <div className="flex w-full max-w-[420px] items-center justify-between">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-[var(--rad-sm)] px-2.5 py-1.5 text-[13px] font-medium text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
          >
            <Icon icon="lucide:chevron-left" width={15} height={15} />
            <span>返回首页</span>
          </Link>

          <ThemeToggle />
        </div>

        <div className="anim-page-in flex w-full max-w-[420px] flex-1 items-center py-8">
          {children}
        </div>

        <div className="flex w-full max-w-[420px] items-center justify-between text-[12px] text-[var(--ink-3)]">
          <span>统一身份认证中心</span>
          <span>{process.env.NEXT_PUBLIC_COPYRIGHT || '© 2026 SSO Portal'}</span>
        </div>
      </div>

      <BrandPanel />
    </div>
  );
}
