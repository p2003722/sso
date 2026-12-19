'use client';

import Skeleton from '@/components/ui/Skeleton';
import Card from '@/components/ui/Card';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';

/**
 * 个人信息页骨架：与终态布局逐块同构（顶带页头 + 单列信息流 + 右轨模块）。
 */
export default function ProfileSkeleton() {
  return (
    <>
      <PageHeadPortal>
        <div className="border-b border-[var(--border-hairline)] pb-4">
          <Skeleton variant="text" width="140px" height="30px" />
          <Skeleton variant="text" width="240px" height="16px" className="mt-2" />
        </div>
      </PageHeadPortal>

      <ModulesPortal>
        <Card padding="md">
          <div className="mb-3 flex items-center justify-between">
            <Skeleton variant="text" width="120px" height="16px" />
            <Skeleton variant="rectangular" width="52px" height="20px" borderRadius="var(--rad-pill)" />
          </div>
          <div className="grid place-items-center py-3">
            <Skeleton variant="circular" width="108px" height="108px" />
          </div>
          <div className="flex flex-col gap-2.5 pt-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} variant="text" width={`${76 - i * 6}%`} height="14px" />
            ))}
          </div>
        </Card>

        <Card padding="md">
          <div className="mb-3 flex items-center justify-between">
            <Skeleton variant="text" width="84px" height="16px" />
            <Skeleton variant="text" width="32px" height="13px" />
          </div>
          <div className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} variant="text" width="90%" height="14px" />
            ))}
          </div>
        </Card>
      </ModulesPortal>

      <div className="flex flex-col gap-5">
        <Card padding="md">
          <div className="flex items-center gap-4">
            <Skeleton variant="circular" width="68px" height="68px" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton variant="text" width="160px" height="20px" />
              <Skeleton variant="text" width="220px" height="13px" />
            </div>
            <Skeleton variant="rectangular" width="88px" height="34px" borderRadius="var(--rad-sm)" />
          </div>
        </Card>

        <Card padding="md">
          <Skeleton variant="text" width="110px" height="18px" className="mb-4" />
          <div className="divide-y divide-[var(--border-hairline)]">
            {[0, 1].map((i) => (
              <div key={i} className="grid grid-cols-1 gap-3 py-3.5 sm:grid-cols-[150px_minmax(0,1fr)] sm:items-center">
                <Skeleton variant="text" width="64px" height="14px" />
                <div className="flex flex-col gap-1.5">
                  <Skeleton variant="rectangular" width="100%" height="40px" borderRadius="var(--rad-sm)" />
                  <Skeleton variant="text" width="42%" height="12px" />
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card padding="md">
          <Skeleton variant="text" width="144px" height="18px" className="mb-4" />
          <div className="flex flex-col divide-y divide-[var(--border-hairline)]">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center justify-between gap-4 py-4">
                <div className="flex flex-1 flex-col gap-2">
                  <Skeleton variant="text" width="32%" height="15px" />
                  <Skeleton variant="text" width="58%" height="12px" />
                </div>
                <Skeleton variant="rectangular" width="72px" height="34px" borderRadius="var(--rad-sm)" />
              </div>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}
