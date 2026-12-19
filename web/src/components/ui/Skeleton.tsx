'use client';

import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';

interface SkeletonProps {
  width?: string;
  height?: string;
  borderRadius?: string;
  className?: string;
  variant?: 'text' | 'circular' | 'rectangular';
  count?: number;
  style?: CSSProperties;
}

export default function Skeleton({
  width,
  height,
  borderRadius,
  className,
  variant = 'text',
  count = 1,
  style,
}: SkeletonProps) {
  const variantStyles: CSSProperties =
    variant === 'circular'
      ? {
          width: width || '40px',
          height: height || width || '40px',
          borderRadius: '9999px',
        }
      : variant === 'rectangular'
        ? {
            width: width || '100%',
            height: height || '100px',
            borderRadius: borderRadius || 'var(--rad-md)',
          }
        : {
            width: width || '100%',
            height: height || '14px',
            borderRadius: borderRadius || 'var(--rad-xs)',
          };

  if (count > 1) {
    return (
      <div className="flex w-full flex-col gap-2.5">
        {Array.from({ length: count }).map((_, i) => (
          <div
            key={i}
            aria-hidden="true"
            className={cn('anim-skeleton shrink-0', className)}
            style={{
              ...variantStyles,
              ...(variant === 'text' && !width && i === count - 1 ? { width: '60%' } : {}),
              ...style,
            }}
          />
        ))}
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      className={cn('anim-skeleton shrink-0', className)}
      style={{
        ...variantStyles,
        ...style,
      }}
    />
  );
}
