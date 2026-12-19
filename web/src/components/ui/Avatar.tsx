import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';

interface AvatarProps {
  src?: string | null;
  name?: string | null;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
  style?: CSSProperties;
}

function getInitials(name: string): string {
  const safeName = (name || '').trim();
  if (!safeName) return 'U';
  const parts = safeName.split(/\s+/);
  if (parts.length >= 2) {
    return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase().slice(0, 2);
  }
  return safeName.slice(0, 2).toUpperCase();
}

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg' | 'xl', string> = {
  sm: 'h-8 w-8 text-[12px]',
  md: 'h-10 w-10 text-[14px]',
  lg: 'h-14 w-14 text-[18px]',
  xl: 'h-20 w-20 text-[24px]',
};

/**
 * 头像组件：无图片时统一使用中性冷灰基底，去彩虹假 UI。
 */
export default function Avatar({
  src,
  name,
  size = 'md',
  className,
  style,
}: AvatarProps) {
  const avatarName = name || '用户';
  return (
    <div
      style={style}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full border border-[var(--border-hairline)] bg-[var(--bg-sunken)] font-semibold text-[var(--ink-2)]',
        SIZE_CLASSES[size],
        className,
      )}
    >
      {src ? (
        <img src={src} alt={avatarName} className="h-full w-full object-cover" />
      ) : (
        <span>{getInitials(avatarName)}</span>
      )}
    </div>
  );
}
