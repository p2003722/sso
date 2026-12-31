'use client';

import { useEffect } from 'react';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import { useAuthCard } from '@/contexts/AuthCardContext';
import { buildLoginBackHref, devError, getSafeRedirectParam } from '@/lib/utils';

export default function AuthErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { setBusy, setHeaderOverride } = useAuthCard();

  if (
    error.message?.includes('NEXT_NOT_FOUND') ||
    error.digest === 'NEXT_NOT_FOUND' ||
    error.message?.includes('NEXT_REDIRECT')
  ) {
    throw error;
  }

  useEffect(() => {
    setBusy(false);
    setHeaderOverride({
      title: '无法加载此步骤',
      subtitle: '请重新加载当前页面或返回登录起点重试',
    });
    devError('认证页面捕获未处理错误:', error);
    return () => {
      setHeaderOverride(null);
    };
  }, [error, setBusy, setHeaderOverride]);

  const backHref =
    typeof window !== 'undefined'
      ? buildLoginBackHref({
          redirect: getSafeRedirectParam(new URLSearchParams(window.location.search)),
        })
      : '/login';

  return (
    <div className="flex flex-1 flex-col justify-between gap-6">
      <div className="flex items-start gap-3 rounded-[12px] border border-[var(--err)]/25 bg-[var(--err-soft)] px-4 py-3.5 text-[13.5px] leading-relaxed text-[var(--err)]">
        <Icon icon="lucide:alert-triangle" width={18} height={18} className="mt-0.5 shrink-0" aria-hidden="true" />
        <div>
          <p className="font-medium">当前认证流程暂时中断</p>
          <p className="mt-1 text-[12.5px] opacity-90">
            这可能是临时网络波动或状态过期所致。{error.digest ? `错误编号：${error.digest}` : ''}
          </p>
        </div>
      </div>

      <div className="mt-auto flex flex-wrap items-center justify-end gap-3 pt-4">
        <a
          href={backHref}
          className="inline-flex h-10 items-center rounded-full px-4 text-[14px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
        >
          返回登录
        </a>
        <Button type="button" variant="primary" size="md" onClick={reset} className="h-10 min-w-[96px] px-6">
          重试
        </Button>
      </div>
    </div>
  );
}
