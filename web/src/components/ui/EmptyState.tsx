import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

type EmptyStateSize = 'xs' | 'sm' | 'md' | 'lg';

interface EmptyStateProps {
  title?: string;
  description?: string;
  action?: ReactNode;
  size?: EmptyStateSize;
  className?: string;
}

const sizeStyles: Record<EmptyStateSize, { container: string; img: string; title: string }> = {
  xs: {
    container: 'py-3 gap-2',
    img: 'w-[96px]',
    title: 'text-[12.5px] text-[var(--ink-3)]',
  },
  sm: {
    container: 'py-5 gap-2.5',
    img: 'w-[120px]',
    title: 'text-[13px] text-[var(--ink-3)]',
  },
  md: {
    container: 'py-8 gap-3',
    img: 'w-[152px]',
    title: 'text-[13.5px] text-[var(--ink-3)]',
  },
  lg: {
    container: 'py-10 gap-3',
    img: 'w-[180px]',
    title: 'text-[16px] font-semibold text-[var(--ink-1)]',
  },
};

/**
 * 统一空状态组件：使用无背景品牌插画 nodata.png，按容器尺寸四档自适应。
 */
export default function EmptyState({
  title = '暂无数据',
  description,
  action,
  size = 'md',
  className,
}: EmptyStateProps) {
  const s = sizeStyles[size];
  const titleClass =
    size === 'md' && description ? 'text-[15px] font-semibold text-[var(--ink-1)]' : s.title;

  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        s.container,
        className,
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/images/nodata.png"
        alt=""
        aria-hidden="true"
        width={864}
        height={477}
        draggable={false}
        className={cn(s.img, 'h-auto select-none object-contain opacity-90 dark:opacity-75')}
      />
      <div className={titleClass}>{title}</div>
      {description && (
        <p className="max-w-[380px] text-[13.5px] leading-relaxed text-[var(--ink-3)]">
          {description}
        </p>
      )}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}
