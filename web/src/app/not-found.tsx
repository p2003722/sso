'use client';

import Link from 'next/link';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';

export default function NotFound() {
  const handleGoBack = () => {
    if (typeof window !== 'undefined') {
      const originalPath = window.location.pathname;
      window.history.back();
      setTimeout(() => {
        if (window.location.pathname === originalPath) {
          window.location.href = '/';
        }
      }, 150);
    }
  };

  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--bg-canvas)] px-6 py-12 text-center">
      <Card variant="default" padding="lg" className="w-full max-w-[440px]">
        <div
          aria-hidden="true"
          className="mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-[var(--rad-lg-inner)] bg-[var(--accent-soft)] text-[var(--accent)]"
        >
          <Icon icon="lucide:compass" width={22} height={22} />
        </div>

        <div className="tnum font-mono text-[56px] font-bold leading-none tracking-[-0.035em] text-[var(--ink-1)]">
          404
        </div>

        <h1 className="mt-3 text-[20px] font-semibold tracking-[-0.01em] text-[var(--ink-1)]">
          页面未找到
        </h1>

        <p className="mt-2 text-[14px] leading-relaxed text-[var(--ink-2)]">
          您访问的页面可能已被移除、重命名或暂不可用。
        </p>

        <div className="mt-7 flex flex-col gap-2.5">
          <Button variant="primary" size="lg" fullWidth onClick={handleGoBack}>
            返回上个页面
          </Button>
          <Link href="/" className="w-full">
            <Button variant="secondary" size="lg" shape="pill" fullWidth>
              返回首页
            </Button>
          </Link>
        </div>
      </Card>
    </div>
  );
}
