'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { clearPrefetchPool } from '@/lib/prefetch-pool';

const PTR_DISABLED_PREFIXES = [
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/2fa',
  '/passkey-prompt',
  '/recover-account',
  '/social-bind',
  '/social-login',
  '/consent',
  '/device',
  '/auth/',
  '/admin/settings',
  '/admin/ai',
];

function isPtrDisabledRoute(pathname: string): boolean {
  return PTR_DISABLED_PREFIXES.some((p) => pathname === p || pathname.startsWith(p));
}

type PullPhase = 'idle' | 'pulling' | 'armed' | 'refreshing';

const THRESHOLD = 70;
const MAX_PULL = 94;
const DEAD_ZONE = 8;
const ARC_RADIUS = 7;
const ARC_CIRCUMFERENCE = 2 * Math.PI * ARC_RADIUS;

function isScrollableY(el: HTMLElement): boolean {
  const style = window.getComputedStyle(el);
  const oy = style.overflowY;
  return (oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1;
}

function hasScrolledAncestor(target: EventTarget | null): boolean {
  let node: HTMLElement | null = target instanceof HTMLElement ? target : null;
  while (node && node !== document.body && node !== document.documentElement) {
    if (isScrollableY(node) && node.scrollTop > 0) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

function getWindowScrollTop(): number {
  return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
}

/**
 * 全端统一的 Android 原生 Material 3 风格下拉刷新悬浮圆球组件（CircularProgressDrawable）。
 * 下拉过程弧线逐渐拉长、头部切线三角箭头同步生长并顺时针旋转，松手切换为呼吸旋转加载环。
 */
export default function PullToRefresh() {
  const pathname = usePathname() || '/';
  const disabledByRoute = isPtrDisabledRoute(pathname);
  const [phase, setPhase] = useState<PullPhase>('idle');
  const orbRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const arcRef = useRef<SVGCircleElement>(null);
  const arrowRotateRef = useRef<SVGGElement>(null);
  const arrowScaleRef = useRef<SVGGElement>(null);
  const phaseRef = useRef<PullPhase>('idle');
  const fallbackTimerRef = useRef<number | null>(null);
  const reloadTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (disabledByRoute) return;
    let tracking = false;
    let engaged = false;
    let startX = 0;
    let startY = 0;
    let pullDistance = 0;

    const setPhaseSync = (next: PullPhase) => {
      if (phaseRef.current === next) return;
      phaseRef.current = next;
      setPhase(next);
    };

    const applyVisual = (damped: number, progress: number, animated: boolean) => {
      const orb = orbRef.current;
      const svg = svgRef.current;
      const arc = arcRef.current;
      const arrowRotate = arrowRotateRef.current;
      const arrowScaleEl = arrowScaleRef.current;
      const currentPhase = phaseRef.current;

      if (orb) {
        orb.style.transition = animated
          ? 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease'
          : 'none';

        if (currentPhase === 'idle' && damped <= 0.5) {
          orb.style.transform = 'translate3d(-50%, -56px, 0) scale(0.75)';
          orb.style.opacity = '0';
        } else if (currentPhase === 'refreshing') {
          orb.style.transform = 'translate3d(-50%, 14px, 0) scale(1)';
          orb.style.opacity = '1';
        } else {
          const y = damped - 34;
          const clamped = Math.min(1, Math.max(0, progress));
          const scale = currentPhase === 'armed' ? 1.05 : 0.82 + clamped * 0.18;
          orb.style.transform = `translate3d(-50%, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
          orb.style.opacity = String(Math.min(1, clamped * 1.8).toFixed(3));
        }
      }

      if (currentPhase !== 'refreshing') {
        const clamped = Math.min(1, Math.max(0, progress));
        const extra = Math.max(0, progress - 1);
        const ratio = 0.08 + clamped * 0.7;
        const sweepDeg = ratio * 360;
        const arrowScale = Math.min(1, Math.max(0, (clamped - 0.12) / 0.73));
        const baseAngle = -110 + clamped * 210 + extra * 55;

        if (arc) {
          arc.style.strokeDashoffset = (ARC_CIRCUMFERENCE * (1 - ratio)).toFixed(2);
        }
        if (arrowRotate) {
          arrowRotate.setAttribute('transform', `rotate(${sweepDeg.toFixed(1)} 12 12)`);
        }
        if (arrowScaleEl) {
          arrowScaleEl.setAttribute('transform', `translate(19 12) scale(${arrowScale.toFixed(3)})`);
        }
        if (svg) {
          svg.style.transform = `rotate(${baseAngle.toFixed(1)}deg)`;
          svg.style.opacity = String((0.35 + clamped * 0.65).toFixed(3));
        }
      } else if (svg) {
        svg.style.transform = '';
        svg.style.opacity = '1';
      }
    };

    const resetIdle = () => {
      tracking = false;
      engaged = false;
      pullDistance = 0;
      setPhaseSync('idle');
      applyVisual(0, 0, true);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (phaseRef.current === 'refreshing') return;
      if (e.touches.length !== 1) {
        tracking = false;
        return;
      }
      if (getWindowScrollTop() > 1) return;
      if (
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper], [data-ptr-ignore]',
        )
      ) {
        return;
      }
      const target = e.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) {
        return;
      }
      if (hasScrolledAncestor(target)) return;

      tracking = true;
      engaged = false;
      pullDistance = 0;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!tracking || phaseRef.current === 'refreshing') return;
      if (e.touches.length !== 1) {
        resetIdle();
        return;
      }

      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!engaged) {
        if (getWindowScrollTop() > 1 || dy < -DEAD_ZONE || Math.abs(dx) > Math.abs(dy) * 1.1) {
          tracking = false;
          return;
        }
        if (dy > DEAD_ZONE && dy > Math.abs(dx) * 1.35) {
          engaged = true;
          setPhaseSync('pulling');
        } else {
          return;
        }
      }

      if (dy <= 0) {
        pullDistance = 0;
        setPhaseSync('pulling');
        applyVisual(0, 0, false);
        return;
      }

      e.preventDefault();
      // 指数渐近阻尼，手感贴近原生弹簧
      const damped = MAX_PULL * (1 - Math.exp(-dy / 165));
      pullDistance = damped;
      const progress = damped / THRESHOLD;

      if (damped >= THRESHOLD && phaseRef.current !== 'armed') {
        setPhaseSync('armed');
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(10);
          }
        } catch {
          // 忽略不支持震动的浏览器
        }
      } else if (damped < THRESHOLD && phaseRef.current === 'armed') {
        setPhaseSync('pulling');
      }

      applyVisual(damped, progress, false);
    };

    const onTouchEnd = () => {
      if (!tracking) return;
      const wasArmed = engaged && phaseRef.current === 'armed' && pullDistance >= THRESHOLD;
      tracking = false;
      engaged = false;

      if (!wasArmed) {
        resetIdle();
        return;
      }

      setPhaseSync('refreshing');
      applyVisual(MAX_PULL, 1, true);
      clearPrefetchPool();

      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        if (fallbackTimerRef.current !== null) {
          window.clearTimeout(fallbackTimerRef.current);
          fallbackTimerRef.current = null;
        }
        resetIdle();
      };

      // 优先派发可取消的局部静默刷新事件，绝不在表单/未接管页面执行整页 reload 丢草稿
      const event = new CustomEvent('sso:pull-refresh', {
        cancelable: true,
        detail: { done },
      });
      const notCancelled = window.dispatchEvent(event);
      if (notCancelled) {
        // 无页面订阅局部刷新时直接平滑收起指示环
        reloadTimerRef.current = window.setTimeout(done, 240);
        return;
      }

      // 极端情况（如监听页网络挂起）8 秒兜底恢复，避免永久悬停
      fallbackTimerRef.current = window.setTimeout(done, 8000);
    };

    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('touchend', onTouchEnd, { passive: true });
    document.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', onTouchEnd);
      document.removeEventListener('touchcancel', onTouchEnd);
      if (reloadTimerRef.current !== null) window.clearTimeout(reloadTimerRef.current);
      if (fallbackTimerRef.current !== null) window.clearTimeout(fallbackTimerRef.current);
    };
  }, [disabledByRoute]);

  if (disabledByRoute) return null;

  const isRefreshing = phase === 'refreshing';
  const isHighlighted = phase === 'armed' || isRefreshing;
  const ariaLabel = isRefreshing ? '正在刷新页面' : phase === 'armed' ? '松开刷新页面' : '下拉刷新页面';

  return (
    <div
      ref={orbRef}
      role="status"
      aria-live="polite"
      aria-label={ariaLabel}
      aria-hidden={phase === 'idle'}
      style={{
        transform: 'translate3d(-50%, -56px, 0) scale(0.75)',
        opacity: 0,
      }}
      className="pointer-events-none fixed left-1/2 top-[calc(env(safe-area-inset-top,0px)+10px)] z-[1200] flex h-[40px] w-[40px] select-none items-center justify-center rounded-full bg-[var(--bg-elevated)] shadow-[0_4px_14px_rgb(15_23_42/0.12),0_1px_3px_rgb(15_23_42/0.08),0_0_0_1px_rgb(15_23_42/0.05)] dark:shadow-[0_6px_20px_rgb(0_0_0/0.55),0_0_0_1px_rgb(255_255_255/0.08)]"
    >
      <svg
        ref={svgRef}
        viewBox="0 0 24 24"
        width="22"
        height="22"
        aria-hidden="true"
        className={`transition-colors duration-150 ${
          isHighlighted ? 'text-[var(--accent)]' : 'text-[var(--ink-3)]'
        } ${isRefreshing ? 'ptr-spinner' : ''}`}
      >
        {isRefreshing ? (
          <circle
            cx="12"
            cy="12"
            r={ARC_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            className="ptr-spinner-arc"
          />
        ) : (
          <>
            <circle
              ref={arcRef}
              cx="12"
              cy="12"
              r={ARC_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="butt"
              strokeDasharray={ARC_CIRCUMFERENCE}
              strokeDashoffset={ARC_CIRCUMFERENCE * 0.92}
            />
            <g ref={arrowRotateRef} transform="rotate(28.8 12 12)">
              <g ref={arrowScaleRef} transform="translate(19 12) scale(0)">
                <path d="M -2.7 -0.4 L 2.7 -0.4 L 0 2.9 Z" fill="currentColor" />
              </g>
            </g>
          </>
        )}
      </svg>
    </div>
  );
}
