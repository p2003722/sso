'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';

type AppLogoSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';

interface AppLogoProps {
  src?: string | null;
  name?: string | null;
  size?: AppLogoSize;
  className?: string;
}

const SIZE_CLASSES: Record<AppLogoSize, string> = {
  xs: 'h-6 w-6 rounded-[6px] text-[11px]',
  sm: 'h-8 w-8 rounded-[var(--rad-sm)] text-[13px]',
  md: 'h-11 w-11 rounded-[var(--rad-sm)] text-[17px]',
  lg: 'h-[52px] w-[52px] rounded-[var(--rad-sm)] text-[19px]',
  xl: 'h-14 w-14 rounded-[var(--rad-md)] text-[22px]',
  '2xl': 'h-16 w-16 rounded-[var(--rad-md)] text-[24px]',
};

/**
 * 统一应用图标组件：有图展示裁剪图并在加载失败时自动回落，
 * 无图统一使用浅绿柔边 + 主题绿首字母，保持全站视觉一致。
 */
export default function AppLogo({
  src,
  name,
  size = 'md',
  className,
}: AppLogoProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const safeName = (name || '').trim() || '应用';
  const showImage = Boolean(src && failedSrc !== src);
  const initial = ((name || '').trim().slice(0, 1) || 'A').toUpperCase();

  return (
    <div
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center overflow-hidden border',
        showImage
          ? 'border-[var(--border-default)] bg-[var(--bg-sunken)]'
          : 'border-[var(--accent-border)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]',
        SIZE_CLASSES[size],
        className,
      )}
    >
      {showImage ? (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          src={src!}
          alt={safeName}
          className="block h-full w-full object-cover"
          onError={() => setFailedSrc(src ?? null)}
        />
      ) : (
        <span>{initial}</span>
      )}
    </div>
  );
}
