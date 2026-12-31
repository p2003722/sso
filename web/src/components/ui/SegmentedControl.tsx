'use client';

import {
  type ReactNode,
  type CSSProperties,
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
} from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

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
  ariaLabel?: string;
}

/**
 * 分段切换器（基于 Radix Tabs Primitives + 共享 GPU 滑动拨片）：
 * - 对齐规范：--bg-sunken 槽 + 3px 内距 + 浮起拨片（--shadow-control）
 * - 首次挂载同步落位零飞入，切换时以 translate3d 220ms M3 曲线滑行
 * - 横向溢出时自动展示左右边缘渐隐提示（fade mask）
 */
export default function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  className,
  size = 'md',
  wrap = false,
  style,
  ariaLabel,
}: SegmentedControlProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const hasAnimatedRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: false });

  const updateScrollEdges = useCallback(() => {
    const list = listRef.current;
    if (!list || wrap) {
      setScrollEdges((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const left = list.scrollLeft > 2;
    const right = list.scrollLeft + list.clientWidth < list.scrollWidth - 2;
    setScrollEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, [wrap]);

  const syncIndicator = useCallback((immediate: boolean) => {
    const list = listRef.current;
    const indicator = indicatorRef.current;
    if (!list || !indicator) return;
    const activeEl = list.querySelector<HTMLElement>('[data-state="active"]');
    if (!activeEl) {
      indicator.style.opacity = '0';
      return;
    }

    const left = activeEl.offsetLeft;
    const top = activeEl.offsetTop;
    const width = activeEl.offsetWidth;
    const height = activeEl.offsetHeight;

    if (immediate) {
      indicator.style.transition = 'none';
    } else {
      indicator.style.transition =
        'transform 220ms cubic-bezier(0.2, 0, 0, 1), width 220ms cubic-bezier(0.2, 0, 0, 1), height 220ms cubic-bezier(0.2, 0, 0, 1)';
    }
    indicator.style.width = `${width}px`;
    indicator.style.height = `${height}px`;
    indicator.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    indicator.style.opacity = '1';
  }, []);

  useIsomorphicLayoutEffect(() => {
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const shouldImmediate = !hasAnimatedRef.current || reduced;
    syncIndicator(shouldImmediate);

    if (!hasAnimatedRef.current) {
      rafRef.current = window.requestAnimationFrame(() => {
        hasAnimatedRef.current = true;
      });
    }
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [value, options.length, wrap, size, syncIndicator]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    updateScrollEdges();
    list.addEventListener('scroll', updateScrollEdges, { passive: true });
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            syncIndicator(true);
            updateScrollEdges();
          })
        : null;
    ro?.observe(list);
    return () => {
      list.removeEventListener('scroll', updateScrollEdges);
      ro?.disconnect();
    };
  }, [syncIndicator, updateScrollEdges]);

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
    sm: 'px-2.5 py-1 text-[12px]',
    md: 'px-3.5 py-1.5 text-[13px]',
    lg: 'px-4 py-2 text-[14px]',
  };

  const maskImage =
    !wrap && (scrollEdges.left || scrollEdges.right)
      ? `linear-gradient(to right, ${scrollEdges.left ? 'transparent 0%, black 22px' : 'black 0%'}, ${scrollEdges.right ? 'black calc(100% - 22px), transparent 100%' : 'black 100%'})`
      : undefined;

  return (
    <TabsPrimitive.Root
      value={value}
      onValueChange={(next) => onChange(next as T)}
      className={cn('w-full', className)}
      style={style}
    >
      <TabsPrimitive.List
        ref={listRef}
        aria-label={ariaLabel}
        style={maskImage ? { maskImage, WebkitMaskImage: maskImage } : undefined}
        className={cn(
          'relative flex w-full items-center gap-0.5 bg-[var(--bg-sunken)] p-[3px]',
          wrap
            ? 'flex-wrap rounded-[var(--rad-lg)]'
            : 'no-scrollbar overflow-x-auto overflow-y-hidden rounded-[var(--rad-pill)]',
        )}
      >
        <span
          ref={indicatorRef}
          aria-hidden="true"
          style={{ opacity: 0 }}
          className={cn(
            'pointer-events-none absolute left-0 top-0 z-0 bg-[var(--bg-surface)] shadow-[var(--shadow-control)] will-change-transform',
            wrap ? 'rounded-[calc(var(--rad-lg)-3px)]' : 'rounded-[var(--rad-pill)]',
          )}
        />
        {options.map((opt) => (
          <TabsPrimitive.Trigger
            key={opt.key}
            value={opt.key}
            className={cn(
              'relative z-10 inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-1 whitespace-nowrap rounded-[var(--rad-pill)] font-medium text-[var(--ink-2)] outline-none transition-colors duration-150 ease-[var(--ease-out)] hover:text-[var(--ink-1)] focus-visible:outline-offset-[-2px] data-[state=active]:text-[var(--ink-1)]',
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
      {/* 提供无占位的空 Content 节点，避免 Radix Tabs Trigger 产生悬空 aria-controls */}
      {options.map((opt) => (
        <TabsPrimitive.Content key={`panel-${opt.key}`} value={opt.key} hidden forceMount className="hidden" />
      ))}
    </TabsPrimitive.Root>
  );
}
