'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import { smoothScrollToY, smoothstep, useIsMobile, usePinProgress } from '@/lib/usePinScroll';
import { LiquidPill } from './LiquidPill';

export type LabsMotionState = 'static' | 'entering' | 'leaving';

interface SlideSlot {
  uid: number;
  slideIdx: number;
  motion: LabsMotionState;
}

export interface LabsHeroSlide {
  id: string;
  eyebrow: string;
  title: string;
  subtitle: string;
  bg: string;
  accent: string;
  icon: string;
  primaryLabel: string;
  primaryHref?: string;
  primaryExternal?: boolean;
  primaryTargetId?: string;
  primaryOnClick?: () => void;
  secondaryLabel?: string;
  secondaryHref?: string;
  secondaryExternal?: boolean;
  secondaryTargetId?: string;
  secondaryIcon?: string;
  secondaryOnClick?: () => void;
}

export interface PlayableHeroCardProps {
  posClass: string;
  tilt: string;
  flyX: string;
  flyY: string;
  flyRot: string;
  tagIndex: number;
  bobDur: string;
  motion: LabsMotionState;
  onEngageChange: (engaged: boolean) => void;
  onTap?: () => void;
  ariaLabel: string;
  children: React.ReactNode;
}

/**
 * 首屏四角可交互悬浮玻璃卡：鼠标 3D 透视倾斜 + 指针拖拽松手弹簧回弹。
 */
export const PlayableHeroCard: React.FC<PlayableHeroCardProps> = ({
  posClass,
  tilt,
  flyX,
  flyY,
  flyRot,
  tagIndex,
  bobDur,
  motion,
  onEngageChange,
  onTap,
  ariaLabel,
  children,
}) => {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const pointerHandledRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const isLeaving = motion === 'leaving';

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = innerRef.current;
    if (!el) return;
    const drag = dragRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.hypot(dx, dy) >= 6) drag.moved = true;
      const rx = dx * 0.42;
      const ry = dy * 0.42;
      const rot = Math.max(-18, Math.min(18, dx * 0.08));
      el.style.transition = 'none';
      el.style.transform = `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0) rotate(${rot.toFixed(2)}deg) scale(1.04)`;
      return;
    }

    if (e.pointerType !== 'mouse') return;
    const rect = el.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    el.style.transition = 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)';
    el.style.transform = `perspective(720px) rotateX(${(-ny * 9).toFixed(2)}deg) rotateY(${(nx * 10).toFixed(2)}deg) translate3d(${(nx * 5).toFixed(1)}px, ${(ny * 5 - 4).toFixed(1)}px, 0) scale(1.04)`;
  };

  const handlePointerLeave = () => {
    if (!dragRef.current && innerRef.current) {
      innerRef.current.style.transition = 'transform 520ms cubic-bezier(0.16, 1.12, 0.3, 1)';
      innerRef.current.style.transform = 'translate3d(0, 0, 0) scale(1)';
    }
    onEngageChange(false);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
    };
    setDragging(true);
    onEngageChange(true);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const wasTap = !drag.moved;
    dragRef.current = null;
    setDragging(false);

    if (innerRef.current) {
      innerRef.current.style.transition = 'transform 580ms cubic-bezier(0.16, 1.12, 0.3, 1)';
      innerRef.current.style.transform = wasTap
        ? 'translate3d(0, -6px, 0) scale(1.05)'
        : 'translate3d(0, 0, 0) scale(1)';
      if (wasTap) {
        window.setTimeout(() => {
          if (innerRef.current && !dragRef.current) {
            innerRef.current.style.transition = 'transform 380ms cubic-bezier(0.22, 1, 0.36, 1)';
            innerRef.current.style.transform = 'translate3d(0, 0, 0) scale(1)';
          }
        }, 160);
      }
    }
    if (wasTap && onTap) {
      pointerHandledRef.current = true;
      window.setTimeout(() => {
        pointerHandledRef.current = false;
      }, 300);
      onTap();
    }
  };

  return (
    <div
      data-motion={motion}
      aria-hidden={isLeaving ? true : undefined}
      style={
        {
          '--tilt': tilt,
          '--fly-x': flyX,
          '--fly-y': flyY,
          '--fly-rot': flyRot,
          '--tag-i': tagIndex,
        } as React.CSSProperties
      }
      className={`labs-tilt-tag absolute ${posClass} select-none ${
        isLeaving
          ? 'pointer-events-none z-[9]'
          : `pointer-events-auto ${dragging ? 'z-40' : 'z-10 hover:z-30'}`
      }`}
    >
      <div className="labs-float-bob" style={{ '--bob-dur': bobDur } as React.CSSProperties}>
        <div
          ref={innerRef}
          role="button"
          tabIndex={isLeaving ? -1 : 0}
          aria-label={ariaLabel}
          onClick={() => {
            if (isLeaving || pointerHandledRef.current) return;
            onTap?.();
          }}
          onKeyDown={(e) => {
            if (isLeaving) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onTap?.();
            }
          }}
          onPointerEnter={isLeaving ? undefined : () => onEngageChange(true)}
          onPointerLeave={isLeaving ? undefined : handlePointerLeave}
          onPointerDown={isLeaving ? undefined : handlePointerDown}
          onPointerMove={isLeaving ? undefined : handlePointerMove}
          onPointerUp={isLeaving ? undefined : handlePointerUp}
          onPointerCancel={isLeaving ? undefined : handlePointerUp}
          style={{ touchAction: 'none', cursor: dragging ? 'grabbing' : 'grab' }}
          className="rounded-2xl border border-white/15 bg-[#101622]/92 p-3.5 text-left text-white shadow-[0_18px_40px_rgba(0,0,0,0.44)] will-change-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#48f08b] lg:p-4"
        >
          {children}
        </div>
      </div>
    </div>
  );
};

export interface LabsHeroProps {
  id?: string;
  ariaLabel?: string;
  slides: readonly LabsHeroSlide[];
  brandBadge?: React.ReactNode;
  scrollHint?: string;
  renderCards?: (
    slideId: string,
    motion: LabsMotionState,
    setCardEngaged: (engaged: boolean) => void,
  ) => React.ReactNode;
}

/**
 * 全屏 100dvh 暗夜舞台多幕轮播 Hero：
 * 点阵叠层、uid 槽位队列、1.24s 抛物线擦拭、7.6s 自动轮播进度条与四角可交互浮动卡片。
 */
export const LabsHero: React.FC<LabsHeroProps> = ({
  id = 'stage-hero',
  ariaLabel = '产品主视觉舞台',
  slides,
  brandBadge,
  scrollHint = '向下滚动，浏览核心能力与开发者接入',
  renderCards,
}) => {
  const trackRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const hintRef = useRef<HTMLDivElement | null>(null);
  const isMobile = useIsMobile(899);

  const [slots, setSlots] = useState<SlideSlot[]>([{ uid: 0, slideIdx: 0, motion: 'static' }]);
  const slotsRef = useRef<SlideSlot[]>(slots);
  const nextUidRef = useRef(1);
  const activeRef = useRef(0);
  const cleanupTimersRef = useRef<Map<number, number>>(new Map());

  const [paused, setPaused] = useState(false);
  const [cardEngaged, setCardEngaged] = useState(false);

  useEffect(() => {
    slotsRef.current = slots;
  }, [slots]);

  const activeSlot =
    [...slots].reverse().find((s) => s.motion !== 'leaving') ?? slots[slots.length - 1];
  const bgIndex = activeSlot ? activeSlot.slideIdx : 0;

  useEffect(() => {
    activeRef.current = bgIndex;
  }, [bgIndex]);

  usePinProgress(trackRef, {
    mode: 'damped',
    lambda: isMobile ? 9 : 11,
    disabledValue: 0,
    topOffset: 0,
    onProgress: (p) => {
      const s = smoothstep(0, 1, p);
      if (contentRef.current) {
        if (isMobile) {
          contentRef.current.style.transform = `translate3d(0, ${(-s * 24).toFixed(2)}px, 0) scale(${(1 - s * 0.05).toFixed(4)})`;
          contentRef.current.style.opacity = (1 - smoothstep(0.25, 1, p) * 0.62).toFixed(3);
        } else {
          contentRef.current.style.transform = `translate3d(0, ${(-s * 42).toFixed(2)}px, 0) scale(${(1 - s * 0.06).toFixed(4)})`;
          contentRef.current.style.opacity = (1 - smoothstep(0.45, 0.98, p)).toFixed(3);
        }
      }
      if (hintRef.current) {
        hintRef.current.style.opacity = (1 - smoothstep(0, isMobile ? 0.45 : 0.4, p)).toFixed(3);
      }
    },
  });

  const goToSlide = useCallback(
    (nextIdx: number) => {
      if (slides.length <= 1) return;
      const normalized = (nextIdx + slides.length) % slides.length;
      if (normalized === activeRef.current) return;
      activeRef.current = normalized;

      const prev = slotsRef.current;
      const leavingUids = prev.filter((s) => s.motion !== 'leaving').map((s) => s.uid);
      const newUid = nextUidRef.current++;
      const next: SlideSlot[] = [
        ...prev.map((s) => (s.motion !== 'leaving' ? { ...s, motion: 'leaving' as const } : s)),
        { uid: newUid, slideIdx: normalized, motion: 'entering' },
      ];
      slotsRef.current = next;
      setSlots(next);

      leavingUids.forEach((uid) => {
        if (cleanupTimersRef.current.has(uid)) return;
        const tid = window.setTimeout(() => {
          cleanupTimersRef.current.delete(uid);
          const filtered = slotsRef.current.filter((s) => s.uid !== uid);
          slotsRef.current = filtered;
          setSlots(filtered);
        }, 1360);
        cleanupTimersRef.current.set(uid, tid);
      });
    },
    [slides.length],
  );

  useEffect(() => {
    const timers = cleanupTimersRef.current;
    return () => {
      timers.forEach((tid) => window.clearTimeout(tid));
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (paused || cardEngaged || slides.length <= 1) return;
    const timer = window.setInterval(() => {
      goToSlide(activeRef.current + 1);
    }, 7600);
    return () => window.clearInterval(timer);
  }, [paused, cardEngaged, bgIndex, goToSlide, slides.length]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goToSlide(bgIndex - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      goToSlide(bgIndex + 1);
    }
  };

  const scrollToTarget = (targetId: string) => {
    const el = document.getElementById(targetId);
    if (!el) return;
    smoothScrollToY(el.getBoundingClientRect().top + window.scrollY - 56, 480);
  };

  return (
    <section
      id={id}
      ref={trackRef}
      tabIndex={0}
      data-mobile-pin="true"
      onKeyDown={handleKeyDown}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      aria-label={ariaLabel}
      className="labs-pin-track bg-[#060a11] focus:outline-none"
      style={{ '--pin-h': '130vh', '--mobile-pin-h': '124svh' } as React.CSSProperties}
    >
      <div className="labs-pin-sticky items-center justify-center bg-[#060a11] text-white">
        {/* 幕背景渐变叠层 */}
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          {slides.map((s, idx) => (
            <div
              key={s.id}
              data-active={idx === bgIndex ? 'true' : 'false'}
              className="labs-hero-bg-layer"
              style={{ background: s.bg }}
            />
          ))}
          <div className="labs-stage-dots absolute inset-0 opacity-65" />
        </div>

        <div
          ref={contentRef}
          className="relative flex h-full w-full flex-col items-center justify-center px-5 pb-20 pt-20 will-change-transform sm:px-8"
        >
          {/* 桌面端四角悬浮微交互卡片（<1024px 隐藏） */}
          {renderCards && (
            <div className="pointer-events-none absolute inset-0 z-10 hidden lg:block">
              {slots.map((slot) => (
                <React.Fragment key={slot.uid}>
                  {renderCards(slides[slot.slideIdx].id, slot.motion, setCardEngaged)}
                </React.Fragment>
              ))}
            </div>
          )}

          {/* 居中标题与双胶囊操作 */}
          <div className="relative z-20 grid min-h-[290px] w-full max-w-[780px] place-items-center sm:min-h-[320px]">
            {slots.map((slot) => {
              const s = slides[slot.slideIdx];
              const isLeaving = slot.motion === 'leaving';
              return (
                <div
                  key={slot.uid}
                  aria-hidden={isLeaving ? true : undefined}
                  className={`col-start-1 row-start-1 flex w-full flex-col items-center justify-center text-center ${
                    isLeaving ? 'pointer-events-none' : ''
                  }`}
                >
                  <div
                    data-motion={slot.motion}
                    style={{ '--enter-delay': '480', '--enter-dur': '640' } as React.CSSProperties}
                    className="labs-cta-motion inline-flex items-center gap-2 rounded-full border border-white/18 bg-white/8 py-1 pl-2 pr-3.5 font-mono-cn text-[11px] tracking-wide text-white/90"
                  >
                    {brandBadge}
                    <Icon icon={s.icon} className="h-3.5 w-3.5" style={{ color: s.accent }} />
                    <span>{s.eyebrow}</span>
                  </div>

                  <div data-motion={slot.motion} className="labs-split-wipe mt-5 w-full">
                    <h1 className="mx-auto max-w-[16ch] text-[clamp(2.15rem,5.2vw,4.35rem)] font-semibold leading-[1.15] tracking-[-0.01em] text-white sm:max-w-[20ch]">
                      {s.title}
                    </h1>
                    <p className="mx-auto mt-4 max-w-[44ch] text-[15px] leading-[1.7] text-white/76 sm:text-[17px]">
                      {s.subtitle}
                    </p>
                  </div>

                  <div
                    data-motion={slot.motion}
                    style={{ '--enter-delay': '540', '--enter-dur': '700' } as React.CSSProperties}
                    className="labs-cta-motion mt-8 flex flex-wrap items-center justify-center gap-3"
                  >
                    <LiquidPill
                      href={s.primaryHref}
                      external={s.primaryExternal}
                      onClick={
                        s.primaryOnClick
                          ? s.primaryOnClick
                          : s.primaryTargetId
                            ? () => scrollToTarget(s.primaryTargetId!)
                            : undefined
                      }
                      tabIndex={isLeaving ? -1 : 0}
                      label={s.primaryLabel}
                      className="h-11 bg-white px-6 text-sm font-medium text-[#091321] shadow-md hover:bg-white/92"
                      trailingIcon={<Icon icon="lucide:arrow-right" className="h-4 w-4" />}
                    />
                    {s.secondaryLabel && (
                      <LiquidPill
                        href={s.secondaryHref}
                        external={s.secondaryExternal}
                        onClick={
                          s.secondaryOnClick
                            ? s.secondaryOnClick
                            : s.secondaryTargetId
                              ? () => scrollToTarget(s.secondaryTargetId!)
                              : undefined
                        }
                        tabIndex={isLeaving ? -1 : 0}
                        label={s.secondaryLabel}
                        className="h-11 border border-white/25 bg-white/8 px-6 text-sm font-medium text-white hover:bg-white/16"
                        trailingIcon={
                          s.secondaryIcon ? (
                            <Icon icon={s.secondaryIcon} className="h-3.5 w-3.5" />
                          ) : undefined
                        }
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 底部控制条：进度胶囊 + 01 / 04 + 滚动提示 */}
        <div className="absolute inset-x-0 bottom-5 z-30 flex flex-col items-center gap-3 px-5">
          {slides.length > 1 && (
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => goToSlide(bgIndex - 1)}
                aria-label="上一幕"
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/28 bg-white/12 text-white/90 backdrop-blur-md transition hover:bg-white/20 hover:text-white active:scale-[0.94]"
              >
                <Icon icon="lucide:chevron-left" className="h-3.5 w-3.5" />
              </button>

              <div
                className="flex items-center gap-2 rounded-full border border-white/12 bg-white/8 px-3 py-1.5 backdrop-blur-md"
                role="tablist"
                aria-label="切换展示幕"
              >
                {slides.map((s, idx) => {
                  const isActive = idx === bgIndex;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      aria-label={`切换到第 ${idx + 1} 幕：${s.title}`}
                      onClick={() => goToSlide(idx)}
                      className="group flex h-5 cursor-pointer items-center"
                    >
                      <span
                        className={`relative block h-2 overflow-hidden rounded-full transition-[width,background-color] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                          isActive
                            ? 'w-12 bg-white/28 sm:w-14'
                            : 'w-2 bg-white/32 group-hover:bg-white/60'
                        }`}
                      >
                        {isActive && (
                          <span
                            key={`${bgIndex}-${paused || cardEngaged ? 'p' : 'r'}`}
                            className="labs-progress-bar block h-full w-full rounded-full bg-white"
                            style={{
                              animationPlayState: paused || cardEngaged ? 'paused' : 'running',
                            }}
                          />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => goToSlide(bgIndex + 1)}
                aria-label="下一幕"
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/28 bg-white/12 text-white/90 backdrop-blur-md transition hover:bg-white/20 hover:text-white active:scale-[0.94]"
              >
                <Icon icon="lucide:chevron-right" className="h-3.5 w-3.5" />
              </button>

              <span className="tnum hidden font-mono-cn text-[11px] text-white/60 sm:inline">
                0{bgIndex + 1} / 0{slides.length}
              </span>
            </div>
          )}

          <div
            ref={hintRef}
            className="inline-flex items-center gap-1.5 font-mono-cn text-[11px] text-white/60"
          >
            <Icon icon="lucide:arrow-down" className="h-3 w-3" />
            <span>{scrollHint}</span>
          </div>
        </div>
      </div>
    </section>
  );
};
