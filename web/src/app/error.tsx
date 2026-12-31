'use client';

import ErrorFallback from '@/components/ui/ErrorFallback';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  if (
    error.message?.includes('NEXT_NOT_FOUND') ||
    error.digest === 'NEXT_NOT_FOUND' ||
    error.message?.includes('NEXT_REDIRECT')
  ) {
    throw error;
  }

  return <ErrorFallback error={error} reset={reset} title="出现了错误" homeHref="/" />;
}
