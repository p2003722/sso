'use client';

import Skeleton from '@/components/ui/Skeleton';
import MobileBackButton from '@/components/layout/MobileBackButton';

/**
 * 个人信息页骨架屏（对齐新版 Google 2026 M3 Expressive 居中单列 2px 微缝白卡）
 */
export default function ProfileSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite" className="mx-auto w-full max-w-[700px] pb-8 pt-2">
      <span className="sr-only" role="status">
        正在加载个人信息…
      </span>

      <div className="flex items-center gap-2">
        <MobileBackButton />
        <Skeleton variant="text" width="124px" height="32px" />
      </div>
      <Skeleton variant="text" width="296px" height="15px" className="mt-2.5 hidden md:block" />

      <div className="m3-seg-list mt-4 md:mt-6">
        <div className="m3-seg-item flex items-center gap-4 px-5 py-4">
          <Skeleton variant="circular" width="20px" height="20px" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton variant="text" width="104px" height="15px" />
            <Skeleton variant="text" width="210px" height="13px" />
          </div>
          <Skeleton variant="circular" width="48px" height="48px" />
        </div>

        {[
          { t: '52px', d: '124px' },
          { t: '84px', d: '140px' },
          { t: '72px', d: '196px' },
          { t: '72px', d: '164px' },
          { t: '68px', d: '96px' },
        ].map((row, idx) => (
          <div key={idx} className="m3-seg-item flex items-center gap-4 px-5 py-4">
            <Skeleton variant="circular" width="20px" height="20px" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton variant="text" width={row.t} height="15px" />
              <Skeleton variant="text" width={row.d} height="13px" />
            </div>
            {idx < 4 && <Skeleton variant="circular" width="18px" height="18px" />}
          </div>
        ))}
      </div>

      <div className="mt-8">
        <Skeleton variant="text" width="144px" height="18px" />
        <Skeleton variant="text" width="220px" height="13px" className="mt-2" />
        <div className="m3-seg-list mt-3">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="m3-seg-item flex items-center justify-between gap-4 px-5 py-4">
              <div className="flex min-w-0 flex-1 items-center gap-4">
                <Skeleton variant="circular" width="26px" height="26px" />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Skeleton variant="text" width="108px" height="15px" />
                  <Skeleton variant="text" width="160px" height="13px" />
                </div>
              </div>
              <Skeleton variant="rectangular" width="60px" height="32px" borderRadius="9999px" />
            </div>
          ))}
        </div>
      </div>

      <div className="m3-seg-card mt-8 flex items-center justify-between gap-4 px-5 py-4">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <Skeleton variant="circular" width="36px" height="36px" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton variant="text" width="220px" height="15px" />
            <Skeleton variant="text" width="260px" height="13px" />
          </div>
        </div>
        <Skeleton variant="circular" width="18px" height="18px" />
      </div>
    </div>
  );
}
