'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import {
  smoothScrollToY,
  smoothstep,
  useIsMobile,
  usePinProgress,
  usePrefersReducedMotion,
} from '@/lib/usePinScroll';

export interface LabsShowcaseCategory<C extends string = string> {
  id: C;
  label: string;
  headline: string;
  subline: string;
  themeClass: string;
}

export interface LabsShowcaseCard<C extends string = string> {
  id: string;
  index: string;
  category: Exclude<C, 'all'> | string;
  tag: string;
  title: string;
  description: string;
  meta?: string;
  href?: string;
  ctaLabel?: string;
  stage: React.ReactNode;
}

export interface LabsShowcaseProps<C extends string = string> {
  id?: string;
  eyebrow?: string;
  categories: readonly LabsShowcaseCategory<C>[];
  activeCategory: C;
  onCategoryChange: (next: C) => void;
  cards: readonly LabsShowcaseCard<C>[];
  ariaLabel?: string;
}

/**
 * 整屏吸附横向画廊：
 * 桌面端纵向滚动映射横向 translateX，左侧 0px 刀锋齐平对齐 max-w-7xl，右侧自由溢出；
 * 移动端降级为原生 scroll-snap 横向滑动，零滚动劫持。
 */
export function LabsShowcase<C extends string = string>({
  id = 'labs-showcase',
  eyebrow,
  categories,
  activeCategory,
  onCategoryChange,
  cards,
  ariaLabel = '核心能力画廊',
}: LabsShowcaseProps<C>) {
  const isMobile = useIsMobile(899);
  const reducedMotion = usePrefersReducedMotion();
  const usePin = !isMobile && !reducedMotion;

  const trackRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const meterRef = useRef<HTMLDivElement>(null);
  const maxTranslateRef = useRef(0);
  const pendingLockTopRef = useRef<number | null>(null);

  const [trackHeight, setTrackHeight] = useState<number | undefined>(undefined);
  const [activeIdx, setActiveIdx] = useState(0);

  const visibleItems = useMemo(
    () =>
      activeCategory === 'all'
        ? cards
        : cards.filter((item) => item.category === activeCategory),
    [cards, activeCategory],
  );

  const catMeta = categories.find((c) => c.id === activeCategory) ?? categories[0];
  const total = visibleItems.length;

  const measureRail = useCallback(() => {
    const viewport = viewportRef.current;
    const rail = railRef.current;
    if (!viewport || !rail) return;
    const maxShift = Math.max(0, rail.scrollWidth - viewport.clientWidth);
    maxTranslateRef.current = maxShift;
    if (usePin && maxShift > 16) {
      const stickyH = Math.max(540, window.innerHeight);
      const travel = Math.max(Math.round(maxShift * 0.92), 520);
      setTrackHeight(stickyH + travel);
    } else {
      setTrackHeight(undefined);
    }
  }, [usePin]);

  useEffect(() => {
    let rafId = window.requestAnimationFrame(() => {
      measureRail();
      if (pendingLockTopRef.current !== null) {
        window.scrollTo(0, pendingLockTopRef.current);
        pendingLockTopRef.current = null;
      }
    });
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            window.cancelAnimationFrame(rafId);
            rafId = window.requestAnimationFrame(measureRail);
          })
        : null;
    if (ro && viewportRef.current) ro.observe(viewportRef.current);
    if (ro && railRef.current) ro.observe(railRef.current);
    const onResize = () => {
      window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(measureRail);
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, [measureRail, activeCategory, visibleItems.length]);

  usePinProgress(trackRef, {
    mode: 'direct',
    disabled: !usePin || !trackHeight,
    disabledValue: 0,
    topOffset: 0,
    onProgress: (rawP) => {
      if (!usePin) return;
      const p = smoothstep(0.06, 0.94, rawP);
      const rail = railRef.current;
      const meter = meterRef.current;
      const shift = maxTranslateRef.current * p;
      if (rail) {
        rail.style.transform = `translate3d(-${shift.toFixed(1)}px, 0, 0)`;
      }
      if (meter) {
        const minScale = 1 / Math.max(1, total);
        meter.style.transform = `scaleX(${(minScale + (1 - minScale) * p).toFixed(4)})`;
      }
      const nextIdx = Math.min(total - 1, Math.round(p * Math.max(0, total - 1)));
      setActiveIdx((prev) => (prev === nextIdx ? prev : nextIdx));
    },
  });

  const handleCategorySwitch = (nextCat: C) => {
    if (nextCat === activeCategory) return;
    const nextCount =
      nextCat === 'all' ? cards.length : cards.filter((item) => item.category === nextCat).length;
    if (trackRef.current && usePin) {
      const targetTop = Math.round(trackRef.current.getBoundingClientRect().top + window.scrollY);
      pendingLockTopRef.current = targetTop;
      window.scrollTo(0, targetTop);
    }
    onCategoryChange(nextCat);
    setActiveIdx(0);
    if (railRef.current) {
      railRef.current.style.transform = 'translate3d(0, 0, 0)';
    }
    if (meterRef.current) {
      meterRef.current.style.transform = `scaleX(${(1 / Math.max(1, nextCount)).toFixed(4)})`;
    }
    if (viewportRef.current) {
      viewportRef.current.scrollTo({ left: 0, behavior: 'auto' });
    }
  };

  const jumpToCard = (targetIdx: number) => {
    const clamped = Math.max(0, Math.min(total - 1, targetIdx));
    if (usePin && trackRef.current && maxTranslateRef.current > 16) {
      const rect = trackRef.current.getBoundingClientRect();
      const trackTop = rect.top + window.scrollY;
      const travel = Math.max(1, (trackHeight ?? window.innerHeight) - window.innerHeight);
      const p = clamped / Math.max(1, total - 1);
      smoothScrollToY(trackTop + (0.06 + p * 0.88) * travel, 420);
      setActiveIdx(clamped);
    } else if (viewportRef.current) {
      const card = viewportRef.current.querySelectorAll<HTMLElement>('[data-labs-card]')[clamped];
      card?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
      setActiveIdx(clamped);
    }
  };

  const pinActive = usePin && Boolean(trackHeight);

  return (
    <section
      id={id}
      ref={trackRef}
      aria-label={ariaLabel}
      style={{
        overflowAnchor: 'none',
        ...(pinActive && trackHeight ? { height: `${trackHeight}px` } : {}),
      }}
      className="labs-pin-track relative scroll-mt-14"
      data-mobile-flow="true"
    >
      <div
        className={
          pinActive
            ? 'labs-pin-sticky justify-center pt-14'
            : usePin
              ? 'flex min-h-[100dvh] flex-col justify-center overflow-hidden pt-14'
              : 'py-20 pt-24'
        }
      >
        <div className="mx-auto w-full max-w-7xl px-5 sm:px-8">
          <div className="flex flex-wrap items-center gap-2">
            {eyebrow && (
              <span
                className="mr-2 font-mono-cn text-[11px] font-medium uppercase tracking-[0.08em]"
                style={{ color: 'var(--labs-muted)' }}
              >
                {eyebrow}
              </span>
            )}
            {categories.map((cat) => {
              const active = cat.id === activeCategory;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => handleCategorySwitch(cat.id)}
                  style={{
                    backgroundColor: active
                      ? 'var(--labs-pill-active-bg)'
                      : 'var(--labs-pill-bg)',
                    color: active ? 'var(--labs-pill-active-text)' : 'var(--labs-pill-text)',
                  }}
                  className="cursor-pointer rounded-full px-4 py-1.5 text-xs font-medium whitespace-nowrap transition-transform duration-150 hover:scale-[1.03] active:scale-[0.97]"
                >
                  {cat.label}
                </button>
              );
            })}
          </div>

          <div className="mt-5 flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl">
              <h2
                className="text-[clamp(1.75rem,3vw,2.65rem)] font-semibold leading-[1.2] tracking-[-0.01em]"
                style={{ color: 'var(--labs-text)' }}
              >
                {catMeta?.headline}
              </h2>
              <p className="mt-2 text-sm sm:text-[15px]" style={{ color: 'var(--labs-muted)' }}>
                {catMeta?.subline}
              </p>
            </div>

            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <span className="tnum font-mono-cn text-xs font-medium">
                  {String(Math.min(activeIdx + 1, total)).padStart(2, '0')}
                </span>
                <div
                  className="h-[2px] w-16 overflow-hidden rounded-full"
                  style={{ backgroundColor: 'var(--labs-border)' }}
                >
                  <div
                    ref={meterRef}
                    className="h-full w-full origin-left rounded-full"
                    style={{
                      backgroundColor: 'var(--labs-accent)',
                      transform: `scaleX(${(Math.min(activeIdx + 1, total) / Math.max(1, total)).toFixed(4)})`,
                    }}
                  />
                </div>
                <span className="tnum font-mono-cn text-xs opacity-60">
                  {String(total).padStart(2, '0')}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => jumpToCard(activeIdx - 1)}
                  disabled={activeIdx <= 0}
                  aria-label="上一张卡片"
                  style={{
                    borderColor: 'var(--labs-border)',
                    backgroundColor: 'var(--labs-surface)',
                    color: 'var(--labs-text)',
                  }}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <Icon icon="lucide:arrow-left" className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => jumpToCard(activeIdx + 1)}
                  disabled={activeIdx >= total - 1}
                  aria-label="下一张卡片"
                  style={{
                    borderColor: 'var(--labs-border)',
                    backgroundColor: 'var(--labs-surface)',
                    color: 'var(--labs-text)',
                  }}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <Icon icon="lucide:arrow-right" className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          <div
            ref={viewportRef}
            style={
              pinActive
                ? { clipPath: 'inset(-20px -100vw -28px -4px)' }
                : { touchAction: 'pan-x pan-y' }
            }
            className={
              pinActive
                ? 'mt-8 w-full overflow-visible'
                : 'labs-no-scrollbar -mx-5 mt-8 snap-x snap-mandatory scroll-pl-5 overflow-x-auto px-5 pb-2 sm:-mx-8 sm:scroll-pl-8 sm:px-8'
            }
          >
            <div ref={railRef} className="flex w-max gap-5 pr-8 will-change-transform">
              {visibleItems.map((card) => (
                <article
                  key={card.id}
                  data-labs-card
                  style={{
                    borderColor: 'var(--labs-border)',
                    backgroundColor: 'var(--labs-surface)',
                    color: 'var(--labs-text)',
                  }}
                  className="group flex w-[min(84vw,368px)] shrink-0 snap-start flex-col justify-between rounded-[28px] border p-3 shadow-sm transition duration-200 hover:-translate-y-1 hover:shadow-lg"
                >
                  <div>
                    <div className="h-[168px] overflow-hidden rounded-[22px]">{card.stage}</div>

                    <div className="mt-4 flex items-center justify-between gap-2 px-2">
                      <span
                        className="rounded-full px-2.5 py-0.5 font-mono-cn text-[11px] font-medium"
                        style={{
                          backgroundColor: 'var(--labs-surface-soft)',
                          color: 'var(--labs-text)',
                        }}
                      >
                        {card.tag}
                      </span>
                      <span className="tnum font-mono-cn text-[11px] opacity-55">
                        #{card.index}
                      </span>
                    </div>

                    <h3 className="mt-2.5 px-2 text-lg font-semibold leading-snug">
                      {card.title}
                    </h3>
                    <p
                      className="mt-1.5 px-2 text-[13.5px] leading-[1.65]"
                      style={{ color: 'var(--labs-muted)' }}
                    >
                      {card.description}
                    </p>
                  </div>

                  <div
                    className="mt-4 flex items-center justify-between border-t px-2 pb-1 pt-3 text-xs font-medium"
                    style={{ borderColor: 'var(--labs-border)' }}
                  >
                    <span className="font-mono-cn text-[11px] opacity-65">
                      {card.meta || '已内置开箱即用'}
                    </span>
                    {card.href && (
                      <Link
                        href={card.href}
                        style={{ color: 'var(--labs-accent)' }}
                        className="inline-flex items-center gap-1 transition hover:opacity-80"
                      >
                        <span>{card.ctaLabel || '查看文档'}</span>
                        <Icon
                          icon="lucide:arrow-right"
                          className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5"
                        />
                      </Link>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
