'use client';

import { useState, type CSSProperties } from 'react';
import { cn } from '@/lib/utils';

export interface BrandMarkProps {
  size?: number;
  inverted?: boolean;
  className?: string;
}

/**
 * SSO 官方品牌徽记：统一采用大圆角矩形裁剪（rounded-[24%]）与细腻环边，
 * 使用 CSS 变量传递默认尺寸，确保调用方响应式 Tailwind 宽高类不被内联样式覆盖；
 * 若自定义图片加载失败则自动回退到 /logo.svg。
 */
export function BrandMark({ size = 28, className }: BrandMarkProps) {
  const configuredSrc = process.env.NEXT_PUBLIC_LOGO_URL || '/logo.svg';
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const logoSrc = failedSrc === configuredSrc ? '/logo.svg' : configuredSrc;

  return (
    <img
      src={logoSrc}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      onError={() => {
        if (logoSrc !== '/logo.svg') {
          setFailedSrc(configuredSrc);
        }
      }}
      className={cn(
        'inline-block shrink-0 select-none overflow-hidden rounded-[24%] object-cover ring-1 ring-black/[0.06] dark:ring-white/[0.12] [width:var(--brand-size)] [height:var(--brand-size)]',
        className,
      )}
      style={{ '--brand-size': `${size}px` } as CSSProperties}
    />
  );
}

export default BrandMark;
