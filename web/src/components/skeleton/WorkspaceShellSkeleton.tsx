'use client';

import Skeleton from '@/components/ui/Skeleton';

/**
 * 控制台整体外壳骨架屏（与 WorkspaceShell 布局 1:1 同构）：
 * 用于冷启动鉴权阶段与根级 loading.tsx，消除空白画布孤立转圈。
 */
export default function WorkspaceShellSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className="flex min-h-[100dvh] w-full flex-col bg-[var(--bg-canvas)] md:flex-row"
    >
      <span className="sr-only" role="status">
        正在加载账号中心…
      </span>

      {/* 移动端粘性顶栏骨架 */}
      <div className="flex h-14 shrink-0 items-center justify-between px-4 md:hidden">
        <div className="flex items-center gap-2">
          <Skeleton variant="circular" width="24px" height="24px" />
          <Skeleton variant="text" width="76px" height="16px" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton variant="circular" width="32px" height="32px" />
          <Skeleton variant="circular" width="32px" height="32px" />
          <Skeleton variant="circular" width="32px" height="32px" />
        </div>
      </div>

      {/* 桌面端左侧栏骨架 */}
      <aside
        aria-hidden="true"
        className="hidden w-64 shrink-0 flex-col justify-between bg-[var(--bg-canvas)] md:flex"
      >
        <div>
          <div className="flex h-16 items-center justify-between px-5">
            <div className="flex items-center gap-2.5">
              <Skeleton variant="circular" width="26px" height="26px" />
              <Skeleton variant="text" width="78px" height="18px" />
            </div>
            <Skeleton variant="circular" width="28px" height="28px" />
          </div>

          <div className="space-y-1.5 px-3 py-2">
            {[74, 88, 96, 84, 90, 96, 78].map((w, idx) => (
              <div key={idx} className="flex items-center gap-3 py-1 pl-1 pr-3">
                <Skeleton variant="circular" width="32px" height="32px" />
                <Skeleton variant="text" width={`${w}px`} height="14px" />
              </div>
            ))}
          </div>
        </div>

        <div className="px-5 py-4">
          <Skeleton variant="text" width="124px" height="12px" />
        </div>
      </aside>

      {/* 右侧主区骨架 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div aria-hidden="true" className="hidden h-16 items-center justify-between gap-4 px-6 md:flex lg:px-8">
          <Skeleton
            variant="rectangular"
            width="100%"
            height="40px"
            borderRadius="9999px"
            className="max-w-[440px]"
          />
          <Skeleton variant="circular" width="36px" height="36px" />
        </div>

        <div className="mx-auto w-full max-w-[700px] flex-1 px-4 pb-10 pt-6 sm:px-6 lg:px-8">
          <Skeleton variant="text" width="148px" height="30px" />
          <Skeleton variant="text" width="260px" height="15px" className="mt-2.5" />

          <div className="m3-seg-list mt-6">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="m3-seg-item flex items-center gap-4 px-5 py-4">
                <Skeleton variant="circular" width="24px" height="24px" />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Skeleton variant="text" width={i % 2 === 0 ? '34%' : '42%'} height="15px" />
                  <Skeleton variant="text" width={i % 2 === 0 ? '58%' : '48%'} height="13px" />
                </div>
                <Skeleton variant="rectangular" width="20px" height="20px" borderRadius="9999px" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
