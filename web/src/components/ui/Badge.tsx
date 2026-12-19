import type { ReactNode, CSSProperties } from 'react';
import { cn } from '@/lib/utils';

export type BadgeVariant = 'default' | 'success' | 'warning' | 'error' | 'primary';

interface BadgeProps {
  variant?: BadgeVariant;
  dot?: boolean;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  default: 'bg-[var(--bg-sunken)] text-[var(--ink-2)] border-[var(--border-hairline)]',
  primary: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]',
  success: 'bg-[var(--ok-soft)] text-[var(--ok)] border-[var(--ok)]/25',
  warning: 'bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn)]/25',
  error: 'bg-[var(--err-soft)] text-[var(--err)] border-[var(--err)]/25',
};

const DOT_CLASSES: Record<BadgeVariant, string> = {
  default: 'h-1.5 w-1.5 rounded-full border-[1.5px] border-[var(--ink-3)] bg-transparent',
  primary: 'h-1.5 w-1.5 rounded-full bg-[var(--accent)]',
  success: 'h-1.5 w-1.5 rounded-full bg-[var(--ok)]',
  warning: 'h-1.5 w-1.5 rotate-45 rounded-[1px] bg-[var(--warn)]',
  error: 'h-1.5 w-1.5 rounded-[1.5px] bg-[var(--err)]',
};

/**
 * 状态标签（三重编码：语义色 + 异形状态点 + 文字）。
 */
export default function Badge({
  variant = 'default',
  dot = true,
  children,
  className,
  style,
}: BadgeProps) {
  return (
    <span
      style={style}
      className={cn(
        'tnum inline-flex shrink-0 select-none items-center gap-1.5 whitespace-nowrap rounded-[var(--rad-pill)] border px-2 py-0.5 text-[11px] font-medium leading-[1.4]',
        VARIANT_CLASSES[variant],
        className,
      )}
    >
      {dot && <span aria-hidden="true" className={cn('shrink-0', DOT_CLASSES[variant])} />}
      {children}
    </span>
  );
}
