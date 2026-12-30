'use client';

import Skeleton from '@/components/ui/Skeleton';
import Card from '@/components/ui/Card';
import MobileBackButton from '@/components/layout/MobileBackButton';

export default function SessionsSkeleton() {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between pb-1">
        <div>
          <div className="flex items-center gap-2">
            <MobileBackButton />
            <Skeleton variant="text" width="120px" height="28px" />
          </div>
          <Skeleton variant="text" width="200px" height="14px" className="mt-2 hidden md:block" />
        </div>
        <Skeleton variant="rectangular" width="144px" height="36px" borderRadius="var(--rad-pill)" />
      </div>

      <div className="flex max-w-[680px] flex-col gap-3">
        {[1, 2, 3, 4].map((i) => (
          <Card key={i} padding="md">
            <div className="flex items-center gap-4">
              <Skeleton variant="rectangular" width="44px" height="44px" borderRadius="var(--rad-lg-inner)" />
              <div className="flex flex-1 flex-col gap-2">
                <div className="flex items-center gap-2">
                  <Skeleton variant="text" width="84px" height="14px" />
                  <Skeleton variant="text" width="68px" height="13px" />
                  {i === 1 && (
                    <Skeleton variant="rectangular" width="64px" height="20px" borderRadius="var(--rad-pill)" />
                  )}
                </div>
                <Skeleton variant="text" width="240px" height="13px" />
              </div>
              {i !== 1 && (
                <Skeleton variant="rectangular" width="60px" height="32px" borderRadius="var(--rad-pill)" />
              )}
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
