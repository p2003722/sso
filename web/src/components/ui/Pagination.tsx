'use client';

import { Icon } from '@iconify/react';
import Select from '@/components/ui/Select';
import { cn } from '@/lib/utils';

interface PaginationProps {
  page: number;
  total: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange?: (nextSize: number) => void;
  pageSizeOptions?: number[];
  loading?: boolean;
  unitLabel?: string;
  showPageNumbers?: boolean;
  className?: string;
}

function getPageNumbers(current: number, totalPages: number): (number | string)[] {
  const pages: (number | string)[] = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else if (current <= 4) {
    pages.push(1, 2, 3, 4, 5, '…', totalPages);
  } else if (current >= totalPages - 3) {
    pages.push(1, '…', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages);
  } else {
    pages.push(1, '…', current - 1, current, current + 1, '…', totalPages);
  }
  return pages;
}

export default function Pagination({
  page,
  total,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 20, 50],
  loading = false,
  unitLabel = '条记录',
  showPageNumbers = true,
  className,
}: PaginationProps) {
  const safePageSize = Math.max(1, pageSize || 1);
  const totalPages = Math.max(1, Math.ceil(Math.max(0, total) / safePageSize));
  const pages = getPageNumbers(page, totalPages);

  return (
    <div
      className={cn(
        'tnum mt-4 flex flex-wrap items-center justify-between gap-3 px-1 py-2 text-[13px] text-[var(--ink-3)]',
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <span>
          共 <strong className="font-semibold text-[var(--ink-1)]">{total}</strong> {unitLabel}
        </span>
        {onPageSizeChange ? (
          <div className="flex items-center gap-1.5">
            <span>每页</span>
            <div className="w-[92px]">
              <Select
                options={pageSizeOptions.map((n) => ({ value: String(n), label: `${n} 条` }))}
                value={String(pageSize)}
                disabled={loading}
                onChange={(val) => onPageSizeChange(Number(val))}
                className="h-8 px-2 text-[12px]"
              />
            </div>
          </div>
        ) : (
          <>
            <span aria-hidden="true" className="text-[var(--border-default)]">
              /
            </span>
            <span>
              第 <strong className="font-semibold text-[var(--ink-1)]">{page}</strong> / {totalPages} 页
            </span>
          </>
        )}
      </div>

      <div className="flex max-w-full flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-label="上一页"
          disabled={page <= 1 || loading}
          onClick={() => onPageChange(page - 1)}
          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[var(--rad-pill)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-2)] transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-sunken)] hover:text-[var(--ink-1)] disabled:pointer-events-none disabled:bg-[var(--bg-sunken)] disabled:text-[var(--ink-3)] disabled:opacity-70"
        >
          <Icon icon="lucide:chevron-left" width={15} height={15} />
        </button>

        {showPageNumbers &&
          pages.map((p, index) =>
            p === '…' ? (
              <span
                key={`ellipsis-${index}`}
                className="inline-flex h-8 w-7 items-center justify-center text-[var(--ink-3)]"
              >
                …
              </span>
            ) : (
              <button
                key={`page-${p}`}
                type="button"
                aria-label={`第 ${p} 页`}
                aria-current={p === page ? 'page' : undefined}
                disabled={loading}
                onClick={() => onPageChange(Number(p))}
                className={cn(
                  'inline-flex h-8 min-w-8 cursor-pointer items-center justify-center rounded-[var(--rad-pill)] border px-2 text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50',
                  p === page
                    ? 'border-transparent bg-[var(--ink-btn)] font-medium text-[var(--on-ink-btn)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-default)] hover:bg-[var(--bg-sunken)] hover:text-[var(--ink-1)]',
                )}
              >
                {p}
              </button>
            ),
          )}

        <button
          type="button"
          aria-label="下一页"
          disabled={page >= totalPages || loading}
          onClick={() => onPageChange(page + 1)}
          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[var(--rad-pill)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-2)] transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-sunken)] hover:text-[var(--ink-1)] disabled:pointer-events-none disabled:bg-[var(--bg-sunken)] disabled:text-[var(--ink-3)] disabled:opacity-70"
        >
          <Icon icon="lucide:chevron-right" width={15} height={15} />
        </button>
      </div>
    </div>
  );
}
