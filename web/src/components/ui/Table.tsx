import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import EmptyState from '@/components/ui/EmptyState';

interface Column<T> {
  key: string;
  title: string;
  render?: (item: T) => ReactNode;
  width?: string;
}

interface TableProps<T> {
  columns: Column<T>[];
  data: T[];
  rowKey?: string;
  emptyText?: string;
  className?: string;
}

/**
 * 数据表组件：
 * - divide-y 细发丝行分隔，严禁斑马纹
 * - 统一 .tnum 等宽数字对齐，支持横滑防窄屏挤压
 */
export default function Table<T extends Record<string, unknown>>({
  columns,
  data,
  rowKey = 'id',
  emptyText = '暂无记录，等待数据产生后展示',
  className,
}: TableProps<T>) {
  return (
    <div
      tabIndex={0}
      className={cn(
        'w-full overflow-x-auto rounded-[var(--rad-lg)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-[var(--shadow-ambient)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/40',
        className,
      )}
    >
      <table className="tnum w-full min-w-[600px] border-collapse text-left text-[13px]">
        <thead>
          <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]">
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                style={col.width ? { width: col.width } : undefined}
                className="whitespace-nowrap px-4 py-3 text-[12px] font-medium text-[var(--ink-3)]"
              >
                {col.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border-hairline)]">
          {data.length === 0 ? (
            <tr>
              <td
                colSpan={columns.length}
                className="px-4 py-4 text-center text-[13px] text-[var(--ink-3)]"
              >
                <EmptyState size="sm" title={emptyText} />
              </td>
            </tr>
          ) : (
            data.map((item) => (
              <tr
                key={String(item[rowKey])}
                className="transition-colors duration-150 hover:bg-[var(--bg-hover)]"
              >
                {columns.map((col) => (
                  <td key={col.key} className="px-4 py-3.5 align-middle text-[var(--ink-1)]">
                    {col.render ? col.render(item) : (item[col.key] as ReactNode) ?? '—'}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
