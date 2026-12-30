'use client';

import Skeleton from '@/components/ui/Skeleton';

/**
 * 认证与授权双栏纯白浮卡骨架屏（1:1 对齐 Google 2026 1040px / 28px 外壳）
 */
export function AuthSplitCardSkeleton({ withHeaderBar = false }: { withHeaderBar?: boolean }) {
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[var(--bg-canvas)] px-4 py-8 sm:px-6"
    >
      <span className="sr-only" role="status">
        正在加载页面…
      </span>
      <div className="flex w-full max-w-[1040px] flex-col overflow-hidden rounded-[28px] bg-[var(--bg-surface)] shadow-[var(--shadow-ambient)] lg:min-h-[416px] dark:ring-1 dark:ring-white/[0.06]">
        {withHeaderBar && (
          <div className="flex h-12 items-center gap-3 border-b border-[var(--border-hairline)] px-7 sm:px-9">
            <Skeleton variant="circular" width="22px" height="22px" />
            <Skeleton variant="text" width="132px" height="14px" />
          </div>
        )}

        <div className="flex flex-1 flex-col p-7 sm:p-9">
          {!withHeaderBar && (
            <div className="mb-6">
              <Skeleton variant="rectangular" width="40px" height="40px" borderRadius="12px" />
            </div>
          )}

          <div className="grid flex-1 grid-cols-1 items-stretch gap-8 lg:grid-cols-2 lg:gap-12">
            <div className="space-y-4">
              <Skeleton variant="text" width="176px" height="38px" />
              <Skeleton variant="text" width="248px" height="16px" />
              <Skeleton variant="rectangular" width="196px" height="32px" borderRadius="9999px" />
            </div>

            <div className="flex flex-col justify-between gap-6 lg:pt-2">
              <div className="space-y-4">
                <Skeleton variant="rectangular" width="100%" height="56px" borderRadius="8px" />
                <Skeleton variant="text" width="52%" height="14px" />
              </div>

              <div className="flex items-center justify-end gap-3 pt-4">
                <Skeleton variant="rectangular" width="88px" height="40px" borderRadius="9999px" />
                <Skeleton variant="rectangular" width="96px" height="40px" borderRadius="9999px" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 门户介绍首页骨架屏（对齐 / 顶栏 + 双栏 Hero）
 */
export function IntroPortalSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite" className="flex min-h-[100dvh] flex-col bg-[var(--portal-bg)]">
      <span className="sr-only" role="status">
        正在加载首页…
      </span>
      <header className="border-b border-[var(--border-hairline)]/60">
        <div className="mx-auto flex h-16 max-w-[1160px] items-center justify-between px-5 sm:px-8">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2.5">
              <Skeleton variant="circular" width="26px" height="26px" />
              <Skeleton variant="text" width="76px" height="18px" />
            </div>
            <div className="hidden items-center gap-5 md:flex">
              <Skeleton variant="text" width="40px" height="14px" />
              <Skeleton variant="text" width="68px" height="14px" />
              <Skeleton variant="text" width="56px" height="14px" />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Skeleton variant="circular" width="32px" height="32px" />
            <Skeleton variant="rectangular" width="88px" height="36px" borderRadius="9999px" />
          </div>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-[1160px] flex-1 grid-cols-1 items-center gap-12 px-5 py-16 sm:px-8 lg:grid-cols-2">
        <div className="space-y-5">
          <Skeleton variant="text" width="72%" height="44px" />
          <Skeleton variant="text" width="88%" height="18px" />
          <Skeleton variant="text" width="66%" height="18px" />
          <div className="flex items-center gap-3 pt-2">
            <Skeleton variant="rectangular" width="124px" height="44px" borderRadius="9999px" />
            <Skeleton variant="rectangular" width="108px" height="44px" borderRadius="9999px" />
          </div>
        </div>

        <div className="flex items-center justify-center">
          <Skeleton variant="circular" width="260px" height="260px" />
        </div>
      </main>
    </div>
  );
}
