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
  placement?: 'top' | 'bottom';
  className?: string;
  style?: CSSProperties;
}

const THEME_OPTIONS: { value: ThemeMode; label: string; icon: string }[] = [
  { value: 'light', label: '浅色模式', icon: 'lucide:sun' },
  { value: 'dark', label: '深色模式', icon: 'lucide:moon' },
  { value: 'system', label: '跟随系统', icon: 'lucide:laptop' },
];

/**
 * 主题切换器（基于 Radix DropdownMenu Primitives）：
 * - 低存在感触发器：默认透明无框，hover 才浮底框
 */
export default function ThemeToggle({ className, style }: ThemeToggleProps) {
  const themeMode = useSyncExternalStore(subscribeTheme, getThemeMode, getServerThemeMode);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    persistThemeMode(getThemeMode());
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
    window.dispatchEvent(new Event('sso:theme-change'));
  };

  const triggerIcon =
    themeMode === 'light'
      ? 'lucide:sun'
      : themeMode === 'dark'
        ? 'lucide:moon'
        : 'lucide:laptop';

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="切换外观主题"
          title="切换外观主题"
          style={style}
          className={cn(
            'inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[var(--rad-sm)] border border-transparent bg-transparent text-[var(--ink-2)] transition-[background-color,color,border-color] duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]',
            open && 'bg-[var(--bg-hover)] text-[var(--ink-1)]',
            className,
          )}
        >
          <Icon icon={triggerIcon} width={17} height={17} />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" sideOffset={8} className="min-w-[144px]">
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
