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
      'bg-[var(--bg-surface)] shadow-[var(--shadow-ambient)]',
    elevated:
      'bg-[var(--bg-elevated)] shadow-[var(--shadow-overlay)]',
    dark:
      'border border-white/10 bg-[var(--dark-card-bg)] text-[var(--dark-card-ink)] shadow-[var(--shadow-ambient)]',
    interactive:
      'bg-[var(--bg-surface)] shadow-[var(--shadow-ambient)]',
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
              // 仅响应聚焦在 Card 本身的键盘事件，避免拦截内部输入框或按钮的空格/回车
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.currentTarget.click();
              }
            }
          : undefined
      }
      style={style}
      className={cn(
        'relative rounded-[20px] transition-[border-color,background-color,box-shadow] duration-150 ease-[var(--ease-out)]',
        variantClasses[variant],
        paddingClasses[resolvedPadding],
        isInteractive && 'cursor-pointer hover:bg-[var(--bg-hover)]/45',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
});

export default Card;
