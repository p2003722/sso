'use client';

import Skeleton from '@/components/ui/Skeleton';
import MobileBackButton from '@/components/layout/MobileBackButton';

interface TableSkeletonProps {
  columns?: number;
  rows?: number;
  headerTitle?: string;
  headerSubtitle?: string;
  showSearch?: boolean;
  showHeaderAction?: boolean;
}

export default function TableSkeleton({
  columns = 4,
  rows = 5,
  headerTitle,
  headerSubtitle,
  showSearch = false,
  showHeaderAction = false,
}: TableSkeletonProps) {
  const getCellWidth = (colIndex: number, rowIndex: number): string => {
    const widths = ['80px', '120px', '100px', '140px', '60px', '90px'];
    return widths[(colIndex + rowIndex) % widths.length];
  };

  const getHeaderWidth = (colIndex: number): string => {
    const widths = ['70px', '50px', '60px', '50px', '80px', '50px'];
    return widths[colIndex % widths.length];
  };

  return (
    <div className="flex flex-col gap-5">
      {(headerTitle || headerSubtitle) && (
        <div className="flex items-center justify-between pb-1">
          <div>
            <div className="flex items-center gap-2">
              <MobileBackButton />
              <Skeleton
                variant="text"
                width={headerTitle ? `${headerTitle.length * 16}px` : '120px'}
                height="28px"
              />
            </div>
            {headerSubtitle !== undefined && (
              <Skeleton
                variant="text"
                width={headerSubtitle ? `${headerSubtitle.length * 10}px` : '200px'}
                height="14px"
                className="mt-2 hidden md:block"
              />
            )}
          </div>
          {showHeaderAction && (
            <Skeleton variant="rectangular" width="120px" height="40px" borderRadius="var(--rad-pill)" />
          )}
        </div>
      )}

      {showSearch && (
        <div className="max-w-[360px]">
          <Skeleton variant="rectangular" width="100%" height="40px" borderRadius="var(--rad-sm)" />
        </div>
      )}

      <div className="w-full overflow-x-auto rounded-[var(--rad-lg)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-[var(--shadow-ambient)]">
        <table className="w-full min-w-[600px] border-collapse">
          <thead>
            <tr className="border-b border-[var(--border-default)] bg-[var(--bg-sunken)]">
              {Array.from({ length: columns }).map((_, i) => (
                <th key={i} className="px-4 py-3 text-left">
                  <Skeleton variant="text" width={getHeaderWidth(i)} height="12px" />
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)]">
            {Array.from({ length: rows }).map((_, rowIndex) => (
              <tr key={rowIndex}>
                {Array.from({ length: columns }).map((_, colIndex) => (
                  <td key={colIndex} className="px-4 py-3.5">
                    {colIndex === 0 ? (
                      <div className="flex items-center gap-3">
                        <Skeleton variant="circular" width="32px" />
                        <div className="flex flex-col gap-1">
                          <Skeleton variant="text" width="90px" height="14px" />
                          <Skeleton variant="text" width="60px" height="11px" />
                        </div>
                      </div>
                    ) : colIndex === columns - 1 ? (
                      <div className="flex items-center gap-2">
                        <Skeleton variant="rectangular" width="56px" height="28px" borderRadius="var(--rad-pill)" />
                        <Skeleton variant="rectangular" width="44px" height="24px" borderRadius="var(--rad-pill)" />
                      </div>
                    ) : (
                      <Skeleton variant="text" width={getCellWidth(colIndex, rowIndex)} height="14px" />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
