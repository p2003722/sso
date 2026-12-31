'use client';

import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cn } from '@/lib/utils';

interface SwitchProps {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

/**
 * 开关控件（基于 Radix Switch Primitives）：
 * - 全圆胶囊轨道（浅色关闭态加深至 #cfd6e0 确保 ≥3:1 对比度，滑块左右对称偏移）
 */
export default function Switch({
  id,
  checked,
  onChange,
  disabled = false,
  size = 'md',
  className,
  ariaLabel,
  ariaLabelledBy,
  'aria-label': nativeAriaLabel,
  'aria-labelledby': nativeAriaLabelledBy,
}: SwitchProps) {
  const isSm = size === 'sm';

  return (
    <SwitchPrimitive.Root
      id={id}
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={ariaLabel ?? nativeAriaLabel}
      aria-labelledby={ariaLabelledBy ?? nativeAriaLabelledBy}
      className={cn(
        'relative inline-flex shrink-0 cursor-pointer select-none items-center rounded-[var(--rad-pill)] border transition-colors duration-150 ease-[var(--ease-out)] disabled:cursor-not-allowed disabled:opacity-50',
        isSm ? 'h-[22px] w-[38px]' : 'h-6 w-11',
        checked
          ? 'border-transparent bg-[var(--ink-btn)]'
          : 'border-[#b9c2cf] bg-[#cfd6e0] dark:border-white/25 dark:bg-white/15',
        className,
      )}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          'pointer-events-none block rounded-full shadow-[var(--shadow-control)] transition-transform duration-150 ease-[var(--ease-out)]',
          checked ? 'bg-[var(--on-ink-btn)]' : 'bg-white dark:bg-[#e3e3e3]',
          isSm
            ? 'h-4 w-4 translate-x-[2px] data-[state=checked]:translate-x-[18px]'
            : 'h-5 w-5 translate-x-[1px] data-[state=checked]:translate-x-[21px]',
        )}
      />
    </SwitchPrimitive.Root>
  );
}
