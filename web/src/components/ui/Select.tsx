'use client';

import { useState, type CSSProperties } from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import { Icon } from '@iconify/react';
import { cn } from '@/lib/utils';

interface Option {
  value: string;
  label: string;
  description?: string;
}

interface SelectProps {
  options: Option[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  placeholder?: string;
}

/**
 * 下拉选择器（Radix Select Primitives）：
 * - Trigger --rad-sm (12px) + 蓝色 3px 焦点光环
 * - 浮层 --rad-md (16px) + 内项 --rad-md-inner (10px)
 */
export default function Select({
  options,
  value,
  onChange,
  className,
  style,
  disabled,
  placeholder = '请选择',
}: SelectProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <SelectPrimitive.Root
      value={value}
      onValueChange={onChange}
      disabled={disabled}
      open={isOpen}
      onOpenChange={setIsOpen}
    >
      <SelectPrimitive.Trigger
        style={style}
        className={cn(
          'inline-flex h-10 w-full cursor-pointer select-none items-center justify-between gap-2 rounded-[var(--rad-sm)] border bg-[var(--bg-surface)] px-3.5 text-left text-[13px] text-[var(--ink-1)] outline-none transition-[border-color,box-shadow,background-color] duration-150 ease-[var(--ease-out)] hover:not(:disabled):border-[var(--border-strong)] focus:border-[var(--accent)] focus:shadow-[0_0_0_3px_var(--accent-soft)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-[var(--bg-sunken)] disabled:text-[var(--ink-3)] disabled:opacity-60',
          isOpen
            ? 'border-[var(--accent)] shadow-[0_0_0_3px_var(--accent-soft)]'
            : 'border-[var(--border-default)]',
          className,
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>

        <SelectPrimitive.Icon className="flex shrink-0 items-center text-[var(--ink-3)]">
          <Icon
            icon="lucide:chevron-down"
            width={16}
            height={16}
            className={cn(
              'transition-transform duration-150',
              isOpen && 'rotate-180 text-[var(--accent)]',
            )}
          />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>

      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={6}
          align="start"
          style={{
            minWidth: 'var(--radix-select-trigger-width)',
          }}
          className="anim-popover z-[9999] max-h-[320px] max-w-[440px] overflow-hidden rounded-[var(--rad-md)] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 shadow-[var(--shadow-overlay)]"
        >
          <SelectPrimitive.Viewport className="flex flex-col gap-0.5">
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                className="flex cursor-pointer select-none items-center gap-2 rounded-[var(--rad-md-inner)] px-2.5 py-2 text-[13px] text-[var(--ink-1)] outline-none transition-colors data-[highlighted]:bg-[var(--bg-hover)] data-[state=checked]:bg-[var(--accent-soft)] data-[state=checked]:font-semibold data-[state=checked]:text-[var(--accent)]"
              >
                <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--accent)]">
                  <SelectPrimitive.ItemIndicator className="inline-flex items-center justify-center">
                    <Icon icon="lucide:check" width={14} height={14} />
                  </SelectPrimitive.ItemIndicator>
                </span>
                <SelectPrimitive.ItemText>
                  <span className="whitespace-nowrap">{option.label}</span>
                </SelectPrimitive.ItemText>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
