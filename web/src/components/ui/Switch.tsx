'use client';

import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cn } from '@/lib/utils';

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  ariaLabel?: string;
}

/**
 * 开关控件（基于 Radix Switch Primitives）：
 * - 全圆胶囊轨道（选中墨黑底 + 反色拇指）+ transform 硬件加速滑块
 */
export default function Switch({
  checked,
  onChange,
  disabled = false,
  size = 'md',
  className,
  ariaLabel,
}: SwitchProps) {
  const isSm = size === 'sm';

  return (
    <SwitchPrimitive.Root
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={ariaLabel}
      className={cn(
        'relative inline-flex shrink-0 cursor-pointer select-none items-center rounded-[var(--rad-pill)] border border-transparent transition-colors duration-150 ease-[var(--ease-out)] disabled:cursor-not-allowed disabled:opacity-50',
        isSm ? 'h-[22px] w-[38px]' : 'h-6 w-11',
        checked ? 'bg-[var(--ink-btn)]' : 'bg-[var(--border-default)]',
        className,
      )}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          'pointer-events-none block rounded-full bg-[var(--on-ink-btn)] shadow-[var(--shadow-control)] transition-transform duration-150 ease-[var(--ease-out)]',
          isSm
            ? 'h-4 w-4 translate-x-[2px] data-[state=checked]:translate-x-[18px]'
            : 'h-5 w-5 translate-x-[1px] data-[state=checked]:translate-x-[21px]',
        )}
      />
    </SwitchPrimitive.Root>
  );
}
