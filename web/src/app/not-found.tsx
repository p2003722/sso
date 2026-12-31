'use client';

import Link from 'next/link';
import { BrandMark } from '@/components/ui/BrandMark';
import Button from '@/components/ui/Button';

export default function NotFound() {
  const handleGoBack = () => {
    if (typeof window !== 'undefined') {
      const hasSameOriginRef =
        Boolean(document.referrer) && document.referrer.startsWith(window.location.origin);
      if (hasSameOriginRef && window.history.length > 1) {
        window.history.back();
        return;
      }
      window.location.assign('/');
    }
  };

  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--bg-canvas)] px-6 pb-[calc(48px+env(safe-area-inset-bottom,0px))] pt-[calc(48px+env(safe-area-inset-top,0px))] text-center">
      <BrandMark size={40} className="mb-6" />

      <div className="tnum font-mono-cn text-[clamp(4rem,10vw,6.5rem)] font-bold leading-none tracking-[-0.04em] text-[var(--ink-1)]">
        404
      </div>

      <h1 className="mt-3 text-[20px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
        页面未找到
      </h1>

      <p className="mt-2 max-w-[360px] text-[13.5px] leading-relaxed text-[var(--ink-2)]">
        您访问的页面可能已被移除、重命名或暂不可用，请返回上一页或回到首页继续操作。
      </p>

      <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
        <Link
          href="/"
          className="inline-flex h-11 shrink-0 items-center justify-center rounded-[var(--rad-pill)] bg-[var(--ink-btn)] px-6 text-[15px] font-medium text-[var(--on-ink-btn)] transition-colors hover:bg-[var(--accent-hover)]"
        >
          返回账号中心
        </Link>
        <Button type="button" variant="secondary" size="lg" onClick={handleGoBack}>
          返回上个页面
        </Button>
      </div>
    </div>
  );
}
