'use client';

import { useMemo } from 'react';
import { BrandMark } from '@/components/ui/BrandMark';
import { cn } from '@/lib/utils';

// 融合自有 index 四色光谱 (#48f08b / #5e9bff / #fcc934 / #ffbdf9) 与 Google 蓝 (#0b57d0)
const STOPS: Array<[number, number, number]> = [
  [72, 240, 139],   // 薄荷绿 #48f08b
  [94, 155, 255],   // 晴空蓝 #5e9bff
  [11, 87, 208],    // Google 蓝 #0b57d0
  [255, 189, 249],  // 樱粉 #ffbdf9
  [252, 201, 52],   // 琥珀 #fcc934
];

function sampleSpectrum(t: number): string {
  const norm = ((t % 1) + 1) % 1;
  const scaled = norm * STOPS.length;
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const a = STOPS[idx % STOPS.length];
  const b = STOPS[(idx + 1) % STOPS.length];
  const r = Math.round(a[0] + (b[0] - a[0]) * frac);
  const g = Math.round(a[1] + (b[1] - a[1]) * frac);
  const bl = Math.round(a[2] + (b[2] - a[2]) * frac);
  return `rgb(${r}, ${g}, ${bl})`;
}

interface Dot {
  key: string;
  cx: string;
  cy: string;
  r: string;
  fill: string;
  opacity: string;
}

function buildDots(compact: boolean): Dot[] {
  const rings = compact
    ? [
        { count: 10, radius: 34, dotR: 2.3, phase: 0, opacity: 0.72 },
        { count: 14, radius: 41.5, dotR: 2.8, phase: Math.PI / 14, opacity: 0.9 },
        { count: 18, radius: 48.5, dotR: 2.4, phase: 0, opacity: 0.8 },
      ]
    : [
        { count: 12, radius: 24, dotR: 2.1, phase: 0, opacity: 0.7 },
        { count: 18, radius: 31.5, dotR: 2.6, phase: Math.PI / 18, opacity: 0.85 },
        { count: 24, radius: 39.5, dotR: 3.1, phase: 0, opacity: 0.94 },
        { count: 30, radius: 47, dotR: 2.4, phase: Math.PI / 30, opacity: 0.78 },
      ];

  const out: Dot[] = [];
  rings.forEach((ring, ri) => {
    for (let i = 0; i < ring.count; i += 1) {
      const frac = i / ring.count;
      const angle = frac * Math.PI * 2 + ring.phase - Math.PI / 2;
      const cx = (50 + Math.cos(angle) * ring.radius).toFixed(2);
      const cy = (50 + Math.sin(angle) * ring.radius).toFixed(2);
      const sizePulse = 0.88 + 0.22 * Math.sin(angle * 2 + ri * 0.9);
      const r = (ring.dotR * sizePulse).toFixed(2);
      out.push({
        key: `${ri}-${i}`,
        cx,
        cy,
        r,
        fill: sampleSpectrum(frac + ri * 0.045),
        opacity: ring.opacity.toFixed(2),
      });
    }
  });
  return out;
}

export interface SpectrumHaloProps {
  /** 整体宽高像素 */
  size?: number;
  /** 紧凑模式（用于登录页/二级卡片小徽标，减少圆点圈数） */
  compact?: boolean;
  className?: string;
}

/**
 * 自有四色光谱同心点阵品牌环：纯确定性极坐标几何计算（零随机数，保障 SSR/CSR 一致）。
 * 中央嵌套高对比度盾牌 BrandMark（浅色近黑 / 深色反白）。
 */
export function SpectrumHalo({ size = 172, compact = false, className }: SpectrumHaloProps) {
  const dots = useMemo(() => buildDots(compact), [compact]);
  const markSize = compact ? Math.round(size * 0.44) : Math.round(size * 0.28);

  return (
    <div
      className={cn('relative inline-flex shrink-0 items-center justify-center select-none', className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full">
        {dots.map((d) => (
          <circle
            key={d.key}
            cx={d.cx}
            cy={d.cy}
            r={d.r}
            fill={d.fill}
            fillOpacity={d.opacity}
          />
        ))}
      </svg>
      <BrandMark
        size={markSize}
        className="relative z-10 rounded-full !bg-[var(--contrast-btn)] !text-[var(--on-contrast-btn)] shadow-[0_6px_18px_rgb(15_23_42/0.12)]"
      />
    </div>
  );
}

export default SpectrumHalo;
