'use client';

import Card from '@/components/ui/Card';
import Skeleton from '@/components/ui/Skeleton';

/**
 * 订单列表骨架屏（含分段筛选条与响应式列表行）
 */
export function OrdersListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-live="polite" className="flex flex-col gap-5">
      <span className="sr-only" role="status">
        正在加载订单数据…
      </span>
      <div className="no-scrollbar flex max-w-full items-center gap-1 overflow-x-auto rounded-full bg-[var(--bg-sunken)] p-[3px] sm:w-fit">
        {[52, 64, 64, 72, 64, 64].map((w, i) => (
          <Skeleton
            key={i}
            variant="rectangular"
            width={`${w}px`}
            height="28px"
            borderRadius="9999px"
          />
        ))}
      </div>

      <Card padding="none" className="divide-y divide-[var(--border-hairline)] overflow-hidden">
        {Array.from({ length: rows }).map((_, idx) => (
          <div key={idx} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton variant="text" width={idx % 2 === 0 ? '42%' : '54%'} height="15px" />
              <Skeleton variant="text" width="28%" height="12px" />
            </div>
            <Skeleton variant="text" width="68px" height="15px" />
            <Skeleton variant="rectangular" width="64px" height="22px" borderRadius="9999px" />
            <Skeleton variant="text" width="118px" height="12px" className="hidden sm:block" />
            <Skeleton variant="rectangular" width="60px" height="32px" borderRadius="9999px" />
          </div>
        ))}
      </Card>
    </div>
  );
}

/**
 * 订单详情弹窗内部骨架屏
 */
export function OrderDetailSkeleton() {
  return (
    <div aria-busy="true" className="space-y-5">
      <span className="sr-only" role="status">
        正在加载订单详情…
      </span>
      <div className="flex items-start justify-between gap-4 rounded-[var(--rad-md)] bg-[var(--bg-sunken)]/70 p-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Skeleton variant="text" width="58%" height="18px" />
          <Skeleton variant="text" width="42%" height="13px" />
        </div>
        <div className="flex flex-col items-end gap-2">
          <Skeleton variant="text" width="84px" height="26px" />
          <Skeleton variant="rectangular" width="60px" height="20px" borderRadius="9999px" />
        </div>
      </div>

      <div className="divide-y divide-[var(--border-hairline)]">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="flex items-center justify-between gap-4 py-2.5">
            <Skeleton variant="text" width="76px" height="13px" />
            <Skeleton variant="text" width={i % 2 === 0 ? '48%' : '36%'} height="13px" />
          </div>
        ))}
      </div>

      <div className="space-y-3 pt-1">
        <Skeleton variant="text" width="98px" height="14px" />
        <div className="space-y-3 border-l border-[var(--border-hairline)] pl-5">
          {[0, 1].map((i) => (
            <div key={i} className="space-y-1.5">
              <Skeleton variant="text" width="44%" height="13px" />
              <Skeleton variant="text" width="60%" height="12px" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * 卡片列表骨架屏（供 /authorized-apps 与 /agent-delegations 复用）
 */
export function AppCardsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <Card padding="none" className="divide-y divide-[var(--border-hairline)] overflow-hidden" aria-busy="true">
      <span className="sr-only" role="status">
        正在加载列表…
      </span>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 flex-1 items-center gap-3.5">
              <Skeleton variant="rectangular" width="40px" height="40px" borderRadius="var(--rad-lg-inner)" />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex items-center gap-2">
                  <Skeleton variant="text" width="136px" height="16px" />
                  <Skeleton variant="rectangular" width="52px" height="20px" borderRadius="9999px" />
                </div>
                <Skeleton variant="text" width="210px" height="12px" />
              </div>
            </div>
            <Skeleton variant="rectangular" width="96px" height="32px" borderRadius="9999px" />
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-3">
            <div className="flex items-center gap-2">
              <Skeleton variant="rectangular" width="76px" height="22px" borderRadius="9999px" />
              <Skeleton variant="rectangular" width="92px" height="22px" borderRadius="9999px" />
            </div>
            <Skeleton variant="text" width="112px" height="12px" />
          </div>
        </div>
      ))}
    </Card>
  );
}

/**
 * 系统设置三方渠道双列网格骨架屏
 */
export function SettingsGridSkeleton({ count = 8 }: { count?: number }) {
  return (
    <div aria-busy="true" className="grid grid-cols-1 gap-3.5 @2xl:grid-cols-2">
      <span className="sr-only" role="status">
        正在加载配置项…
      </span>
      {Array.from({ length: count }).map((_, i) => (
        <Card key={i} padding="sm" className="flex items-center justify-between gap-3 p-4">
          <div className="flex min-w-0 flex-1 items-center gap-3.5">
            <Skeleton variant="rectangular" width="40px" height="40px" borderRadius="var(--rad-sm)" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton variant="text" width="84px" height="15px" />
              <Skeleton variant="text" width="144px" height="12px" />
            </div>
          </div>
          <Skeleton variant="rectangular" width="54px" height="22px" borderRadius="9999px" />
        </Card>
      ))}
    </div>
  );
}

/**
 * 系统设置表单卡片骨架屏
 */
export function SettingsFormSkeleton({ fields = 4 }: { fields?: number }) {
  return (
    <Card aria-busy="true">
      <span className="sr-only" role="status">
        正在加载设置…
      </span>
      <Skeleton variant="text" width="210px" height="18px" />
      <Skeleton variant="text" width="68%" height="13px" className="mt-2 mb-5" />
      <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
        {Array.from({ length: fields }).map((_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton variant="text" width="96px" height="13px" />
            <Skeleton variant="rectangular" width="100%" height="44px" borderRadius="8px" />
          </div>
        ))}
      </div>
    </Card>
  );
}

/**
 * 管理端弹窗内紧凑子表格骨架屏
 */
export function CompactTableSkeleton({
  columns = 4,
  rows = 5,
}: {
  columns?: number;
  rows?: number;
}) {
  return (
    <div
      aria-busy="true"
      className="overflow-hidden rounded-[var(--rad-sm)] border border-[var(--border-hairline)]"
    >
      <span className="sr-only" role="status">
        正在加载表格数据…
      </span>
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sunken)]">
            {Array.from({ length: columns }).map((_, c) => (
              <th key={c} className="px-3.5 py-2.5">
                <Skeleton variant="text" width="56px" height="12px" />
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border-hairline)]">
          {Array.from({ length: rows }).map((_, r) => (
            <tr key={r}>
              {Array.from({ length: columns }).map((_, c) => (
                <td key={c} className="px-3.5 py-2.5">
                  <Skeleton variant="text" width={c === 0 ? '72%' : '58%'} height="13px" />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
