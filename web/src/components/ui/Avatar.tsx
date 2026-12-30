'use client';

import { useState, type CSSProperties } from 'react';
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
 * 头像组件：无图片或加载失败时统一回落至中性冷灰首字母基底。
 */
export default function Avatar({
  src,
  name,
  size = 'md',
  className,
  style,
}: AvatarProps) {
  const avatarName = name || '用户';
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(src) && src !== failedSrc;

  return (
    <div
      style={style}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full border border-[var(--border-hairline)] bg-[var(--bg-sunken)] font-semibold text-[var(--ink-2)]',
        SIZE_CLASSES[size],
        className,
      )}
    >
      {showImage ? (
        <img
          src={src as string}
          alt={avatarName}
          onError={() => setFailedSrc(src || null)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span>{getInitials(avatarName)}</span>
      )}
    </div>
  );
}
