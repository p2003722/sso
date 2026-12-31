'use client';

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
