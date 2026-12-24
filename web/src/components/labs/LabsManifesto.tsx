'use client';

import React, { useRef } from 'react';
import { smoothstep, useIsMobile, usePinProgress } from '@/lib/usePinScroll';

export interface LabsManifestoSegment {
  text: string;
  highlight?: string;
  ink?: string;
}

export interface LabsManifestoProps {
  id?: string;
  ariaLabel?: string;
  segments: readonly LabsManifestoSegment[];
  chips: readonly string[];
}

/**
 * 整屏吸附逐词点亮宣言 + 四角单闭合路径实色几何体聚拢。
 */
export const LabsManifesto: React.FC<LabsManifestoProps> = ({
  id = 'labs-manifesto',
  ariaLabel = '核心主张宣言',
  segments,
  chips,
}) => {
  const trackRef = useRef<HTMLElement | null>(null);
  const wordRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const shapeRefs = useRef<(HTMLDivElement | null)[]>([]);
  const badgeRowRef = useRef<HTMLDivElement | null>(null);
  const isMobile = useIsMobile(899);

  usePinProgress(trackRef, {
    mode: 'damped',
    lambda: isMobile ? 9 : 10,
    topOffset: 0,
    disabledValue: 1,
    onProgress: (rawP) => {
      const p = smoothstep(0.02, 0.96, rawP);
      const total = segments.length;
      const windowSpan = 0.72;
      const startOffset = 0.05;
      const k = isMobile ? 0.55 : 1;

      for (let i = 0; i < total; i++) {
        const el = wordRefs.current[i];
        if (!el) continue;
        const segStart = startOffset + (i / total) * windowSpan;
        const segEnd = segStart + 0.14;
        const eased = smoothstep(segStart, segEnd, p);
        el.style.opacity = (0.24 + eased * 0.76).toFixed(3);
        el.style.transform = `translate3d(0, ${((1 - eased) * 8 * k).toFixed(2)}px, 0)`;
        if (el.dataset.hl === '1') {
          el.style.setProperty('--hl-scale', eased.toFixed(3));
        }
      }

      const s0 = shapeRefs.current[0];
      if (s0) {
        s0.style.transform = `translate3d(${((1 - p) * 90 * k).toFixed(1)}px, ${(p * 34 * k).toFixed(1)}px, 0) rotate(${(-14 + p * 26).toFixed(2)}deg) scale(${(0.86 + p * 0.18).toFixed(3)})`;
      }
      const s1 = shapeRefs.current[1];
      if (s1) {
        s1.style.transform = `translate3d(${(-(1 - p) * 85 * k).toFixed(1)}px, ${(-p * 36 * k).toFixed(1)}px, 0) scale(${(0.88 + p * 0.14).toFixed(3)})`;
      }
      const s2 = shapeRefs.current[2];
      if (s2) {
        s2.style.transform = `translate3d(${((1 - p) * 75 * k).toFixed(1)}px, ${(-p * 28 * k).toFixed(1)}px, 0) rotate(${(18 - p * 24).toFixed(2)}deg) scale(${(0.85 + p * 0.17).toFixed(3)})`;
      }
      const s3 = shapeRefs.current[3];
      if (s3) {
        s3.style.transform = `translate3d(${(-(1 - p) * 80 * k).toFixed(1)}px, ${(p * 30 * k).toFixed(1)}px, 0) rotate(${(p * 42).toFixed(2)}deg) scale(${(0.84 + p * 0.2).toFixed(3)})`;
      }

      if (badgeRowRef.current) {
        const bt = Math.min(1, Math.max(0, (p - 0.62) / 0.28));
        const be = 1 - Math.pow(1 - bt, 3);
        badgeRowRef.current.style.opacity = be.toFixed(3);
        badgeRowRef.current.style.transform = `translate3d(0, ${((1 - be) * 18 * k).toFixed(1)}px, 0)`;
      }
    },
  });

  return (
    <section
      id={id}
      ref={trackRef}
      data-mobile-pin="true"
      aria-label={ariaLabel}
      className="labs-pin-track"
      style={{ '--pin-h': '190vh', '--mobile-pin-h': '155svh' } as React.CSSProperties}
    >
      <div className="labs-pin-sticky items-center justify-center px-5 pb-6 pt-16 sm:px-8 sm:pt-0">
        {/* 四角纯净单闭合路径几何体 */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <div
            ref={(el) => {
              shapeRefs.current[0] = el;
            }}
            className="absolute -right-12 top-6 h-[126px] w-[126px] opacity-65 will-change-transform sm:-right-24 sm:top-10 sm:h-[310px] sm:w-[310px] sm:opacity-90"
          >
            <svg viewBox="0 0 200 200" className="h-full w-full">
              <path
                d="M100 10 L176 54 Q188 61 188 75 L188 125 Q188 139 176 146 L100 190 Q88 197 76 190 L24 146 Q12 139 12 125 L12 75 Q12 61 24 54 L100 10 Z"
                fill="#48f08b"
              />
            </svg>
          </div>

          <div
            ref={(el) => {
              shapeRefs.current[1] = el;
            }}
            className="absolute -bottom-10 -left-10 h-[120px] w-[120px] opacity-65 will-change-transform sm:-bottom-16 sm:-left-16 sm:h-[250px] sm:w-[250px] sm:opacity-90"
          >
            <svg viewBox="0 0 200 200" className="h-full w-full">
              <circle cx="100" cy="100" r="90" fill="#5e9bff" />
            </svg>
          </div>

          <div
            ref={(el) => {
              shapeRefs.current[2] = el;
            }}
            className="absolute -bottom-8 -right-8 h-[112px] w-[112px] opacity-65 will-change-transform sm:-bottom-12 sm:-right-12 sm:h-[220px] sm:w-[220px] sm:opacity-85"
          >
            <svg viewBox="0 0 200 200" className="h-full w-full">
              <rect x="20" y="20" width="160" height="160" rx="44" fill="#ffbdf9" />
            </svg>
          </div>

          <div
            ref={(el) => {
              shapeRefs.current[3] = el;
            }}
            className="absolute -left-10 top-12 h-[116px] w-[116px] opacity-65 will-change-transform sm:-left-12 sm:top-16 sm:h-[230px] sm:w-[230px] sm:opacity-85"
          >
            <svg viewBox="0 0 152 152" className="h-full w-full">
              <path
                d="M76 0 C102 0 110 24 106 46 C128 42 152 50 152 76 C152 102 128 110 106 106 C110 128 102 152 76 152 C50 152 42 128 46 106 C24 110 0 102 0 76 C0 50 24 42 46 46 C42 24 50 0 76 0 Z"
                fill="#fcc934"
              />
            </svg>
          </div>
        </div>

        <div className="relative z-10 mx-auto max-w-4xl text-center">
          <p className="text-[clamp(1.6rem,4vw,3.3rem)] font-medium leading-[1.48] tracking-[-0.01em] text-[var(--labs-text)]">
            {segments.map((seg, idx) => {
              if (seg.highlight) {
                return (
                  <span
                    key={`${seg.text}-${idx}`}
                    ref={(el) => {
                      wordRefs.current[idx] = el;
                    }}
                    data-hl="1"
                    style={
                      {
                        '--hl-scale': '1',
                        opacity: 0.24,
                        color: seg.ink || '#111827',
                      } as React.CSSProperties
                    }
                    className="relative mx-1 inline-block rounded-2xl px-2.5 py-0.5 will-change-transform"
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        backgroundColor: seg.highlight,
                        transform: 'scaleX(var(--hl-scale, 1))',
                      }}
                      className="absolute inset-0 -z-10 origin-left rounded-2xl"
                    />
                    {seg.text}
                  </span>
                );
              }
              return (
                <span
                  key={`${seg.text}-${idx}`}
                  ref={(el) => {
                    wordRefs.current[idx] = el;
                  }}
                  style={{ opacity: 0.24 }}
                  className="inline-block will-change-transform"
                >
                  {seg.text}
                </span>
              );
            })}
          </p>

          <div
            ref={badgeRowRef}
            style={{ opacity: 0 }}
            className="mt-10 flex flex-wrap items-center justify-center gap-2.5 font-mono-cn text-xs"
          >
            {chips.map((chip) => (
              <span
                key={chip}
                style={{
                  borderColor: 'var(--labs-border)',
                  backgroundColor: 'var(--labs-surface)',
                  color: 'var(--labs-text)',
                }}
                className="rounded-full border px-3.5 py-1.5 shadow-sm"
              >
                {chip}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
};
