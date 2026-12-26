'use client';

import { useEffect, useState } from 'react';

/**
 * 为非 Radix 托管的浮层（如自定义 Popover）保留退场动画挂载周期：
 * - open 变为 true 时立即挂载并输出 data-state="open"
 * - open 变为 false 时先输出 data-state="closed" 播放退场动画，待 exitMs 后再卸载
 */
export function useAnimatedOpen(open: boolean, exitMs = 160) {
  const [rendered, setRendered] = useState(open);
  const [prevOpen, setPrevOpen] = useState(open);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setRendered(true);
    }
  }

  useEffect(() => {
    if (open || !rendered) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(() => {
      setRendered(false);
    }, reduced ? 10 : exitMs);
    return () => window.clearTimeout(timer);
  }, [open, rendered, exitMs]);

  return {
    rendered: open || rendered,
    state: (open ? 'open' : 'closed') as 'open' | 'closed',
  };
}
