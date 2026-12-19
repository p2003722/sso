import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';

interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  style?: CSSProperties;
}

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'h-4 w-4 border-2',
  md: 'h-6 w-6 border-2',
  lg: 'h-9 w-9 border-[2.5px]',
};

export default function Spinner({ size = 'md', className, style }: SpinnerProps) {
  return (
    <span
      role="status"
      aria-label="加载中"
      style={style}
      className={cn(
        'anim-spin inline-block shrink-0 rounded-full border-[var(--border-default)] border-t-[var(--accent)]',
        SIZE_CLASSES[size],
        className,
      )}
    />
  );
}
