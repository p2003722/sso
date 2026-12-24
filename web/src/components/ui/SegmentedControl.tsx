'use client';

import { type ReactNode, type CSSProperties, useRef, useEffect } from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';

export interface SegmentedOption<T extends string = string> {
  key: T;
  label: ReactNode;
  icon?: ReactNode;
}

interface SegmentedControlProps<T extends string = string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  wrap?: boolean;
  style?: CSSProperties;
}

/**
 * 分段切换器（基于 Radix Tabs Primitives）：
 * - 对齐规范：--bg-sunken 槽 + 3px 内距 + 浮起拨片（--shadow-control）
 * - 支持键盘左右键切换；超宽横滑仅滚动容器自身 scrollLeft，绝不触发页面垂直滚动
 */
export default function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  className,
  size = 'md',
  wrap = false,
  style,
}: SegmentedControlProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (wrap) return;
    const list = listRef.current;
    if (!list) return;
    const activeEl = list.querySelector<HTMLElement>('[data-state="active"]');
    if (!activeEl) return;
    const left = activeEl.offsetLeft;
    const right = left + activeEl.offsetWidth;
    if (left < list.scrollLeft) {
      list.scrollTo({ left: Math.max(0, left - 8), behavior: 'smooth' });
    } else if (right > list.scrollLeft + list.clientWidth) {
      list.scrollTo({ left: right - list.clientWidth + 8, behavior: 'smooth' });
    }
  }, [value, wrap]);

  const sizeClasses: Record<'sm' | 'md' | 'lg', string> = {
    sm: 'px-3 py-1 text-[12px]',
    md: 'px-3.5 py-1.5 text-[13px]',
    lg: 'px-4 py-2 text-[14px]',
  };

  return (
    <TabsPrimitive.Root
      value={value}
      onValueChange={(next) => onChange(next as T)}
      className={cn('w-full', className)}
      style={style}
    >
      <TabsPrimitive.List
        ref={listRef}
        className={cn(
          'flex w-full items-center gap-0.5 bg-[var(--bg-sunken)] p-[3px]',
          wrap
            ? 'flex-wrap rounded-[var(--rad-lg)]'
            : 'no-scrollbar overflow-x-auto overflow-y-hidden rounded-[var(--rad-pill)]',
        )}
      >
        {options.map((opt) => (
          <TabsPrimitive.Trigger
            key={opt.key}
            value={opt.key}
            className={cn(
              'inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--rad-pill)] font-medium text-[var(--ink-2)] outline-none transition-[background-color,color,box-shadow] duration-150 ease-[var(--ease-out)] hover:text-[var(--ink-1)] focus-visible:outline-offset-[-2px] data-[state=active]:bg-[var(--bg-surface)] data-[state=active]:font-medium data-[state=active]:text-[var(--ink-1)] data-[state=active]:shadow-[var(--shadow-control)]',
              !wrap && 'flex-1',
              sizeClasses[size],
            )}
          >
            {opt.icon && (
              <span className="inline-flex shrink-0 items-center text-current">{opt.icon}</span>
            )}
            <span>{opt.label}</span>
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  );
}
