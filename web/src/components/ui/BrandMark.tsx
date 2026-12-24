'use client';

import { cn } from '@/lib/utils';

export interface BrandMarkProps {
  size?: number;
  inverted?: boolean;
  className?: string;
}

/**
 * 统一身份中心品牌徽记：墨黑（或暗夜舞台反白）底色配合简约盾锁矢量图形。
 */
export function BrandMark({ size = 28, inverted = false, className }: BrandMarkProps) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-[var(--rad-xs)] transition-colors',
        inverted
          ? 'bg-white text-[#091321]'
          : 'bg-[var(--ink-btn)] text-[var(--on-ink-btn)]',
        className,
      )}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg
        width={Math.round(size * 0.56)}
        height={Math.round(size * 0.56)}
        viewBox="0 0 24 24"
        fill="none"
      >
        <path
          d="M12 3.2 5.2 6.1v5.1c0 4.3 2.9 8.1 6.8 9.6 3.9-1.5 6.8-5.3 6.8-9.6V6.1L12 3.2Z"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="11" r="2" fill="currentColor" />
        <path d="M12 13v2.6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export default BrandMark;
