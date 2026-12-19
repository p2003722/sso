import { forwardRef, type ReactNode, type CSSProperties, type HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: 'default' | 'elevated' | 'dark' | 'interactive';
  padding?: 'none' | 'sm' | 'md' | 'lg';
  className?: string;
  children: ReactNode;
  style?: CSSProperties;
  interactive?: boolean;
}

const Card = forwardRef<HTMLDivElement, CardProps>(function Card(
  {
    variant = 'default',
    padding,
    className,
    children,
    onClick,
    style,
    interactive,
    ...props
  },
  ref,
) {
  const isInteractive = Boolean(interactive || variant === 'interactive' || onClick);
  const resolvedPadding =
    padding ?? (variant === 'elevated' || variant === 'dark' ? 'lg' : 'md');

  const paddingClasses: Record<'none' | 'sm' | 'md' | 'lg', string> = {
    none: 'p-0',
    sm: 'p-4',
    md: 'p-6',
    lg: 'p-7',
  };

  const variantClasses: Record<'default' | 'elevated' | 'dark' | 'interactive', string> = {
    default:
      'border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-[var(--shadow-ambient)]',
    elevated:
      'border border-[var(--border-default)] bg-[var(--bg-elevated)] shadow-[var(--shadow-overlay)]',
    dark:
      'border border-[var(--border-hairline)] bg-[var(--ink-1)] text-[var(--bg-canvas)] shadow-[var(--shadow-ambient)]',
    interactive:
      'border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-[var(--shadow-ambient)]',
  };

  return (
    <div
      ref={ref}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.currentTarget.click();
              }
            }
          : undefined
      }
      style={style}
      className={cn(
        'relative rounded-[var(--rad-lg)] transition-[border-color,background-color] duration-150 ease-[var(--ease-out)]',
        variantClasses[variant],
        paddingClasses[resolvedPadding],
        isInteractive && 'cursor-pointer hover:border-[var(--border-strong)]',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
});

export default Card;
