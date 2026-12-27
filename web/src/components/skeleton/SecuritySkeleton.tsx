'use client';

import Skeleton from '@/components/ui/Skeleton';
import MobileBackButton from '@/components/layout/MobileBackButton';

/**
 * 安全性与登录页骨架屏（对齐 /security 居中单列 2px 微缝白卡）
 */
export default function SecuritySkeleton() {
  return (
    <div aria-busy="true" aria-live="polite" className="mx-auto w-full max-w-[700px] pb-8 pt-2">
      <span className="sr-only" role="status">
        正在加载安全设置…
      </span>

      <div className="flex items-center gap-2">
        <MobileBackButton />
        <Skeleton variant="text" width="152px" height="32px" />
      </div>

      {/* 顶部安全评分横幅 */}
      <div className="m3-seg-card mt-4 flex flex-wrap items-center justify-between gap-4 px-5 py-4 md:mt-5">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <Skeleton variant="circular" width="44px" height="44px" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton variant="text" width="46%" height="16px" />
            <Skeleton variant="text" width="70%" height="13px" />
          </div>
        </div>
        <Skeleton variant="rectangular" width="96px" height="32px" borderRadius="9999px" />
      </div>

      {/* 近期安全性活动 */}
      <div className="mt-7">
        <Skeleton variant="text" width="124px" height="18px" className="mb-3" />
        <div className="m3-seg-list">
          {[0, 1, 2].map((i) => (
            <div key={i} className="m3-seg-item flex flex-col gap-1.5 px-5 py-3.5">
              <Skeleton variant="text" width={i === 1 ? '44%' : '36%'} height="14px" />
              <Skeleton variant="text" width="28%" height="12px" />
            </div>
          ))}
          <div className="m3-seg-item flex items-center justify-between gap-3 px-5 py-3.5">
            <Skeleton variant="text" width="118px" height="14px" />
            <Skeleton variant="rectangular" width="32px" height="24px" borderRadius="8px" />
          </div>
        </div>
      </div>

      {/* 登录选项 */}
      <div className="mt-7">
        <Skeleton variant="text" width="136px" height="18px" />
        <Skeleton variant="text" width="290px" height="13px" className="mt-1.5 mb-3" />
        <div className="m3-seg-list">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="m3-seg-item flex items-center justify-between gap-4 px-5 py-4">
              <div className="flex min-w-0 flex-1 items-center gap-4">
                <Skeleton variant="circular" width="20px" height="20px" />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Skeleton variant="text" width={i % 2 === 0 ? '34%' : '42%'} height="15px" />
                  <Skeleton variant="text" width={i < 2 ? '84px' : '56%'} height="13px" />
                </div>
              </div>
              {i === 0 ? (
                <Skeleton variant="rectangular" width="176px" height="36px" borderRadius="8px" />
              ) : i === 1 ? (
                <Skeleton variant="rectangular" width="60px" height="32px" borderRadius="9999px" />
              ) : (
                <Skeleton variant="circular" width="18px" height="18px" />
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 底部注销账号微卡 */}
      <div className="m3-seg-card mt-8 flex items-center justify-between gap-4 px-5 py-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Skeleton variant="text" width="96px" height="15px" />
          <Skeleton variant="text" width="260px" height="13px" />
        </div>
        <Skeleton variant="rectangular" width="104px" height="32px" borderRadius="9999px" />
      </div>
    </div>
  );
}
