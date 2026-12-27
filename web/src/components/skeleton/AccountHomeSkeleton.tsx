'use client';

import Skeleton from '@/components/ui/Skeleton';

/**
 * 账号首页骨架屏（对齐 /home 居中 max-w-[620px] 结构）
 */
export default function AccountHomeSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className="mx-auto flex w-full max-w-[620px] flex-col items-center pb-10 pt-4 text-center sm:pt-8"
    >
      <span className="sr-only" role="status">
        正在加载账号首页…
      </span>

      <Skeleton variant="circular" width="104px" height="104px" />
      <Skeleton
        variant="rectangular"
        width="76px"
        height="22px"
        borderRadius="9999px"
        className="mt-2.5"
      />
      <Skeleton variant="text" width="168px" height="30px" className="mt-3" />
      <Skeleton variant="text" width="196px" height="14px" className="mt-2" />

      <Skeleton
        variant="rectangular"
        width="100%"
        height="52px"
        borderRadius="9999px"
        className="mt-7"
      />

      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        {[78, 96, 84, 84, 72].map((w, i) => (
          <Skeleton
            key={i}
            variant="rectangular"
            width={`${w}px`}
            height="32px"
            borderRadius="8px"
          />
        ))}
      </div>

      <div className="mt-7 w-full rounded-[24px] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-ambient)]">
        <div className="flex items-start gap-4">
          <Skeleton variant="circular" width="40px" height="40px" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton variant="text" width="48%" height="18px" />
            <Skeleton variant="text" width="84%" height="14px" />
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Skeleton variant="rectangular" width="56px" height="32px" borderRadius="9999px" />
          <Skeleton variant="rectangular" width="76px" height="32px" borderRadius="9999px" />
        </div>
      </div>

      <div className="mt-12 flex w-full max-w-[420px] items-center justify-center gap-3">
        <Skeleton variant="circular" width="20px" height="20px" />
        <Skeleton variant="text" width="82%" height="13px" />
      </div>
    </div>
  );
}
