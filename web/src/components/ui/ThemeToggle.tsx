'use client';

import { useState, useEffect, useSyncExternalStore, type CSSProperties } from 'react';
import { Icon } from '@iconify/react';
import {
  getThemeMode,
  setThemeMode as persistThemeMode,
  applyThemeMode,
  type ThemeMode,
} from '@/lib/theme';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/DropdownMenu';
import { cn } from '@/lib/utils';

const subscribeTheme = (callback: () => void) => {
  window.addEventListener('storage', callback);
  window.addEventListener('sso:theme-change', callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener('sso:theme-change', callback);
  };
};
const getServerThemeMode = (): ThemeMode => 'system';

interface ThemeToggleProps {
  placement?: 'top' | 'top-start' | 'top-end' | 'bottom' | 'bottom-start' | 'bottom-end';
  compact?: boolean;
  showLabel?: boolean;
  className?: string;
  buttonClassName?: string;
  style?: CSSProperties;
}

const THEME_OPTIONS: { value: ThemeMode; label: string; icon: string }[] = [
  { value: 'light', label: '浅色模式', icon: 'lucide:sun' },
  { value: 'dark', label: '深色模式', icon: 'lucide:moon' },
  { value: 'system', label: '跟随系统', icon: 'lucide:laptop' },
];

/**
 * 主题切换器（基于 Radix DropdownMenu Primitives）：
 * - 全圆角低存在感触发器，支持 compact 紧凑模式与自定义 buttonClassName
 */
export default function ThemeToggle({
  placement = 'bottom-end',
  compact = false,
  showLabel = false,
  className,
  buttonClassName,
  style,
}: ThemeToggleProps) {
  const themeMode = useSyncExternalStore(subscribeTheme, getThemeMode, getServerThemeMode);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    // 仅应用当前存储的主题，不盲目写回 localStorage 覆盖其他标签页设定
    applyThemeMode(getThemeMode());
  }, []);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    if (themeMode !== 'system') return;
    const onChange = () => applyThemeMode('system');
    mediaQuery.addEventListener('change', onChange);
    return () => mediaQuery.removeEventListener('change', onChange);
  }, [themeMode]);

  const handleSelect = (mode: ThemeMode) => {
    persistThemeMode(mode);
  };

  const resolvedSide =
    placement === 'top' || placement === 'top-start' || placement === 'top-end' ? 'top' : 'bottom';
  const resolvedAlign =
    placement === 'top' || placement === 'bottom'
      ? 'center'
      : placement === 'top-start' || placement === 'bottom-start'
        ? 'start'
        : 'end';

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="切换外观主题"
          title="切换外观主题"
          style={style}
          className={cn(
            showLabel
              ? 'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 text-[12px] text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]'
              : 'inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full border border-transparent bg-transparent transition-colors duration-150',
            !showLabel && (compact ? 'h-7 w-7' : 'h-9 w-9'),
            buttonClassName
              ? buttonClassName
              : cn(
                  'text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]',
                  open && 'bg-[var(--bg-hover)] text-[var(--ink-1)]',
                ),
            className,
          )}
        >
          {showLabel ? (
            <>
              <Icon
                icon={
                  themeMode === 'system'
                    ? 'lucide:laptop'
                    : themeMode === 'dark'
                      ? 'lucide:moon'
                      : 'lucide:sun'
                }
                width={14}
                height={14}
              />
              <span>
                {themeMode === 'system'
                  ? '跟随系统'
                  : themeMode === 'dark'
                    ? '深色外观'
                    : '浅色外观'}
              </span>
              <Icon icon="lucide:chevron-down" width={12} height={12} className="opacity-70" />
            </>
          ) : (
            <>
              <Icon
                icon="lucide:sun"
                width={compact ? 14 : 17}
                height={compact ? 14 : 17}
                className="dark:hidden"
              />
              <Icon
                icon="lucide:moon"
                width={compact ? 14 : 17}
                height={compact ? 14 : 17}
                className="hidden dark:block"
              />
            </>
          )}
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        side={resolvedSide}
        align={resolvedAlign}
        sideOffset={8}
        className="min-w-[144px]"
      >
        {THEME_OPTIONS.map((option) => {
          const isSelected = option.value === themeMode;
          return (
            <DropdownMenuItem
              key={option.value}
              onSelect={() => handleSelect(option.value)}
              className={cn(isSelected && 'bg-[var(--accent-soft)] text-[var(--accent)]')}
            >
              <Icon
                icon={option.icon}
                width={15}
                height={15}
                className={isSelected ? 'text-[var(--accent)]' : 'text-[var(--ink-3)]'}
              />
              <span className="flex-1">{option.label}</span>
              {isSelected && <Icon icon="lucide:check" width={14} height={14} />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
