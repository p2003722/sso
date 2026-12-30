'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import { cn, devError } from '@/lib/utils';

interface ErrorFallbackProps {
  error: Error & { digest?: string };
  reset: () => void;
  title?: string;
  homeHref?: string;
}

export default function ErrorFallback({
  error,
  reset,
  title = '页面加载出错',
  homeHref = '/home',
}: ErrorFallbackProps) {
  useEffect(() => {
    devError('捕获未处理页面错误:', error);
  }, [error]);

  return (
    <div className="flex min-h-[55vh] items-center justify-center px-4 py-10">
      <Card
        variant="default"
        padding="lg"
        className="w-full max-w-[440px] rounded-[var(--rad-xl)] text-center"
      >
        <div
          aria-hidden="true"
          className="mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-[var(--rad-lg-inner)] bg-[var(--err-soft)] text-[var(--err)]"
        >
          <Icon icon="lucide:alert-triangle" width={22} height={22} />
        </div>

        <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-[var(--ink-1)]">
          {title}
        </h2>

        <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
          页面渲染时发生异常，请尝试重新加载或返回首页。
          {error.digest && (
            <span className="mt-1 block font-mono text-[11.5px] text-[var(--ink-3)]">
              错误编号：{error.digest}
            </span>
          )}
        </p>

        <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
          <Button variant="primary" fullWidth onClick={reset} className="sm:flex-1">
            重新加载
          </Button>
          <Link
            href={homeHref}
            className={cn(
              'inline-flex h-10 w-full items-center justify-center rounded-[var(--rad-pill)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4.5 text-[14px] font-medium text-[var(--ink-1)] transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-sunken)] sm:flex-1',
            )}
          >
            返回首页
          </Link>
        </div>
      </Card>
    </div>
  );
}
