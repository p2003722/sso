'use client';

import { useState, type CSSProperties } from 'react';
import { useBranding } from '@/contexts/BrandingContext';
import { cn } from '@/lib/utils';

export interface BrandMarkProps {
  size?: number;
  inverted?: boolean;
  className?: string;
  /** 可选：管理后台预览时覆盖显示尚未保存的 Logo 地址 */
  srcOverride?: string;
}

/**
 * SSO 官方品牌徽记（NilKey 同源折面体系）：
 * - 默认标启用透明底亮暗双色（/logo-light.svg & /logo-dark.svg），严格遵循双主题同极性零白块规范；
 * - 后台自定义图片地址（如 /custom/logo.jpg 或外链）保留 rounded-[24%] object-cover 环边裁剪，加载失败回退默认双色标。
 */
export function BrandMark({ size = 28, inverted = false, className, srcOverride }: BrandMarkProps) {
  const { logo_url } = useBranding();
  const configuredSrc = (srcOverride !== undefined ? srcOverride.trim() : logo_url) || '/logo.svg';
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const logoSrc = failedSrc === configuredSrc ? '/logo.svg' : configuredSrc;
  const isDefaultMark =
    logoSrc === '/logo.svg' || logoSrc === '/logo-light.svg' || logoSrc === '/logo-dark.svg';

  if (isDefaultMark) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          'inline-flex shrink-0 select-none items-center justify-center [width:var(--brand-size)] [height:var(--brand-size)]',
          className,
        )}
        style={{ '--brand-size': `${size}px` } as CSSProperties}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={inverted ? '/logo-dark.svg' : '/logo-light.svg'}
          alt=""
          width={size}
          height={size}
          className="block h-full w-full object-contain dark:hidden"
        />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={inverted ? '/logo-light.svg' : '/logo-dark.svg'}
          alt=""
          width={size}
          height={size}
          className="hidden h-full w-full object-contain dark:block"
        />
      </span>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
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
