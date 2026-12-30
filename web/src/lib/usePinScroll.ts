'use client';

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

export interface PinProgressOptions {
  /** direct = 1:1 零延迟跟手映射（推荐工具/画廊）；damped = 帧率无关指数阻尼 */
  mode?: 'direct' | 'damped';
  lambda?: number;
  disabled?: boolean;
  disabledValue?: number;
  topOffset?: number;
  onProgress: (progress: number) => void;
}

function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return () => {};
      }
      const mq = window.matchMedia(query);
      mq.addEventListener('change', onStoreChange);
      return () => mq.removeEventListener('change', onStoreChange);
    },
    [query],
  );

  const getSnapshot = useCallback(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(query).matches;
  }, [query]);

  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/**
 * 响应式窄屏检测（基于 useSyncExternalStore 订阅 matchMedia，SSR 安全且避免 setState-in-effect）。
 */
export function useIsMobile(maxWidth = 899): boolean {
  return useMediaQuery(`(max-width: ${maxWidth}px)`);
}

export function usePrefersReducedMotion(): boolean {
  return useMediaQuery('(prefers-reduced-motion: reduce)');
}

/**
 * S 曲线平滑插值：柔化进入与离开整屏吸附区时的加速度，消除撞墙感。
 */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * 平滑纵向滚动到指定位置（尊重减弱动态效果设置）。
 */
export function smoothScrollToY(targetY: number, durationMs = 440): void {
  if (typeof window === 'undefined') return;
  const reduced = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const clamped = Math.max(0, targetY);
  if (reduced || durationMs <= 0) {
    window.scrollTo(0, clamped);
    return;
  }
  const startY = window.scrollY;
  const delta = clamped - startY;
  if (Math.abs(delta) < 1) return;
  const startTime = performance.now();
  let cancelled = false;
  let rafId = 0;

  const cleanup = () => {
    window.removeEventListener('wheel', cancel);
    window.removeEventListener('touchstart', cancel);
    window.removeEventListener('pointerdown', cancel);
    window.removeEventListener('keydown', cancel);
  };
  const cancel = () => {
    cancelled = true;
    if (rafId) window.cancelAnimationFrame(rafId);
    cleanup();
  };

  window.addEventListener('wheel', cancel, { passive: true, once: true });
  window.addEventListener('touchstart', cancel, { passive: true, once: true });
  window.addEventListener('pointerdown', cancel, { passive: true, once: true });
  window.addEventListener('keydown', cancel, { passive: true, once: true });

  const step = (now: number) => {
    if (cancelled) return;
    const t = Math.min(1, (now - startTime) / durationMs);
    const eased = 1 - Math.pow(1 - t, 3);
    window.scrollTo(0, startY + delta * eased);
    if (t < 1) {
      rafId = window.requestAnimationFrame(step);
    } else {
      cleanup();
    }
  };
  rafId = window.requestAnimationFrame(step);
}

/**
 * 原生零依赖整屏吸附进度钩子：
 * 滚动期间直接回调 DOM 更新，静止态零 rAF 占用；rawTravel < 48 时安全跳过防止瞬跳。
 */
export function usePinProgress(
  trackRef: React.RefObject<HTMLElement | null>,
  options: PinProgressOptions,
) {
  const {
    mode = 'direct',
    lambda = 12,
    disabled = false,
    disabledValue = 0,
    topOffset = 56,
    onProgress,
  } = options;
  const cbRef = useRef(onProgress);

  useEffect(() => {
    cbRef.current = onProgress;
  }, [onProgress]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el || typeof window === 'undefined') return;

    const reduced = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    if (disabled || reduced) {
      const tid = window.requestAnimationFrame(() => cbRef.current(disabledValue));
      return () => window.cancelAnimationFrame(tid);
    }

    let target = 0;
    let current = 0;
    let rafId = 0;
    let lastTime = performance.now();

    const readTarget = () => {
      const rect = el.getBoundingClientRect();
      const stickyEl = el.firstElementChild as HTMLElement | null;
      const viewportH =
        stickyEl && stickyEl.offsetHeight > 0
          ? stickyEl.offsetHeight
          : Math.max(1, window.innerHeight - topOffset);
      const rawTravel = el.offsetHeight - viewportH;
      if (rawTravel < 48) {
        return;
      }
      target = Math.min(1, Math.max(0, (topOffset - rect.top) / rawTravel));
    };

    const tick = (now: number) => {
      if (mode === 'direct') {
        current = target;
        cbRef.current(current);
        rafId = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      const diff = target - current;
      if (Math.abs(diff) > 0.00025) {
        const alpha = 1 - Math.exp(-lambda * dt);
        current += diff * alpha;
        cbRef.current(current);
        rafId = window.requestAnimationFrame(tick);
      } else {
        current = target;
        cbRef.current(current);
        rafId = 0;
      }
    };

    const onScroll = () => {
      readTarget();
      if (mode === 'direct') {
        current = target;
        cbRef.current(current);
        return;
      }
      if (!rafId) {
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const initRaf = window.requestAnimationFrame(() => {
      readTarget();
      current = target;
      cbRef.current(current);
    });

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      window.cancelAnimationFrame(initRaf);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [trackRef, mode, lambda, disabled, disabledValue, topOffset]);
}
