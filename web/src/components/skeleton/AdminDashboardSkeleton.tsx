'use client';

import Skeleton from '@/components/ui/Skeleton';
import Card from '@/components/ui/Card';
import MobileBackButton from '@/components/layout/MobileBackButton';

export default function AdminDashboardSkeleton() {
  return (
    <div className="flex flex-col gap-5">
      <div className="pb-1">
        <div className="flex items-center gap-2">
          <MobileBackButton />
          <Skeleton variant="text" width="128px" height="28px" />
        </div>
        <Skeleton variant="text" width="220px" height="14px" className="mt-2 hidden md:block" />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[1, 2, 3, 4].map((i) => (
          <Card key={i} padding="md">
            <div className="flex items-center gap-3.5">
              <Skeleton variant="rectangular" width="44px" height="44px" borderRadius="var(--rad-lg-inner)" />
              <div className="flex flex-col gap-1.5">
                <Skeleton variant="text" width="64px" height="26px" />
                <Skeleton variant="text" width="76px" height="12px" />
              </div>
            </div>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.6fr_1fr]">
        <Card padding="md">
          <div className="mb-4 flex items-center justify-between border-b border-[var(--border-hairline)] pb-3">
            <Skeleton variant="text" width="110px" height="16px" />
            <Skeleton variant="text" width="64px" height="13px" />
          </div>
          <div className="flex flex-col divide-y divide-[var(--border-hairline)]">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="flex items-center gap-3 py-3">
                <Skeleton variant="circular" width="32px" />
                <div className="flex flex-1 flex-col gap-1.5">
                  <div className="flex items-center gap-2">
                    <Skeleton variant="rectangular" width="60px" height="20px" borderRadius="var(--rad-pill)" />
                    <Skeleton variant="text" width="140px" height="13px" />
                  </div>
                  <Skeleton variant="text" width="90px" height="11px" />
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card padding="md">
          <div className="mb-4 border-b border-[var(--border-hairline)] pb-3">
            <Skeleton variant="text" width="88px" height="16px" />
          </div>
          <div className="flex flex-col gap-2.5">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-3.5"
              >
                <Skeleton variant="text" width="84px" height="14px" />
                <Skeleton variant="text" width="136px" height="12px" className="mt-1.5" />
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
