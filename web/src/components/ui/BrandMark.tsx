'use client';

import { cn } from '@/lib/utils';

export interface BrandMarkProps {
  size?: number;
  inverted?: boolean;
  className?: string;
}

/**
 * SSO 官方品牌徽记：恢复使用环境变量 NEXT_PUBLIC_LOGO_URL 或本地 /logo.svg。
 * 保留 inverted 属性以兼容现有调用方签名。
 */
export function BrandMark({ size = 28, className }: BrandMarkProps) {
  const logoSrc = process.env.NEXT_PUBLIC_LOGO_URL || '/logo.svg';
  return (
    <img
      src={logoSrc}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className={cn('inline-block shrink-0 select-none object-contain', className)}
      style={{ width: size, height: size }}
    />
  );
}

export default BrandMark;
