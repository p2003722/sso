'use client';

import { useEffect } from 'react';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import { devError } from '@/lib/utils';

interface ErrorFallbackProps {
  error: Error & { digest?: string };
  reset: () => void;
  title?: string;
}

export default function ErrorFallback({
  error,
  reset,
  title = '页面加载出错',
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
          {error.message || '发生了意外错误，请重试或稍后再试。'}
        </p>

        <div className="mt-6">
          <Button variant="primary" fullWidth onClick={reset}>
            重新加载
          </Button>
        </div>
      </Card>
    </div>
  );
}
