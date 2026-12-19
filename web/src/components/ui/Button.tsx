'use client';

import { forwardRef, type ReactNode, type ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'danger'
  | 'social'
  | 'primary-outline'
  | 'danger-outline'
  | 'secondary-outline';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  outline?: boolean;
  size?: 'sm' | 'md' | 'lg';
  shape?: 'pill' | 'rounded';
  fullWidth?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  children?: ReactNode;
}

/**
 * 统一按钮家族（支持 Radix Trigger asChild 透传 ref 与事件）：
 * - primary 默认全圆胶囊（shape="pill"），配对 --accent 与 --accent-ink
 * - danger-outline 使用 --err 语义描边（破坏性操作推荐）
 * - 按压触感 :active scale(0.98)
 */
const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'primary',
    outline = false,
    size = 'md',
    shape,
    fullWidth = false,
    loading = false,
    icon,
    children,
    className,
    disabled,
    type,
    ...props
  },
  ref,
) {
  const resolvedVariant: ButtonVariant = (() => {
    if (!outline) return variant;
    if (variant === 'danger' || variant === 'danger-outline') return 'danger-outline';
    if (variant === 'primary' || variant === 'primary-outline') return 'primary-outline';
    if (variant === 'secondary' || variant === 'secondary-outline') return 'secondary-outline';
    return variant;
  })();

  const resolvedShape =
    resolvedVariant === 'social'
      ? 'pill'
      : shape ?? (resolvedVariant === 'primary' ? 'pill' : 'rounded');

  const variantClasses: Record<ButtonVariant, string> = {
    primary:
      'border border-transparent bg-[var(--accent)] text-[var(--accent-ink)] shadow-[inset_0_-1px_0_rgba(0,0,0,0.12)] hover:bg-[var(--accent-hover)] active:bg-[var(--accent-active)]',
    secondary:
      'border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--ink-1)] shadow-[var(--shadow-control)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-sunken)]',
    ghost:
      'border border-transparent bg-transparent text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]',
    danger:
      'border border-transparent bg-[var(--err)] text-[var(--err-ink)] shadow-[inset_0_-1px_0_rgba(0,0,0,0.12)] hover:opacity-90',
    'primary-outline':
      'border border-[var(--accent-border)] bg-transparent text-[var(--accent)] hover:bg-[var(--accent-soft)]',
    'danger-outline':
      'border border-[var(--err)]/45 bg-transparent text-[var(--err)] hover:bg-[var(--err-soft)] hover:border-[var(--err)]',
    'secondary-outline':
      'border border-[var(--border-default)] bg-transparent text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] hover:text-[var(--ink-1)]',
    social:
      'h-10 w-10 min-w-10 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] p-0 text-[var(--ink-1)] shadow-[var(--shadow-control)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-sunken)]',
  };

  const sizeClasses: Record<'sm' | 'md' | 'lg', string> = {
    sm: 'h-8 px-3 text-[12px] gap-1.5',
    md: 'h-10 px-4 text-[14px] gap-2',
    lg: 'h-11 px-5 text-[15px] gap-2',
  };

  const allowShrink = fullWidth || Boolean(className && /\bflex-1\b/.test(className));

  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cn(
        'inline-flex cursor-pointer select-none items-center justify-center whitespace-nowrap font-medium leading-none transition-[background-color,border-color,color,transform,opacity] duration-150 ease-[var(--ease-out)] active:not(:disabled):scale-[0.98] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
        allowShrink ? 'min-w-0 shrink' : 'shrink-0',
        resolvedShape === 'pill' ? 'rounded-[var(--rad-pill)]' : 'rounded-[var(--rad-sm)]',
        resolvedVariant !== 'social' && sizeClasses[size],
        variantClasses[resolvedVariant],
        fullWidth && 'w-full',
        className,
      )}
      {...props}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className="anim-spin inline-block h-4 w-4 shrink-0 rounded-full border-2 border-current/25 border-t-current"
        />
      ) : icon ? (
        <span className="inline-flex shrink-0 items-center">{icon}</span>
      ) : null}
      {children}
    </button>
  );
});

export default Button;
