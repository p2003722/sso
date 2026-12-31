'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';

export interface GoogleProgressBarProps {
  active: boolean;
  label?: string;
  fixed?: boolean;
}

/**
 * 1:1 Google 顶部 4px 双层线性不确定进度条：
 * - active=false 时滑块继续前进并在 250ms 内平滑渐隐，避免半空截断闪断；
 * - 渐隐结束后自动卸载（静止态零后台动画）；
 * - fixed=true 时固定贴合视口最顶端，供控制台整页遮罩导航使用。
 */
export function GoogleProgressBar({
  active,
  label = '正在处理',
  fixed = false,
}: GoogleProgressBarProps) {
  const [keepMounted, setKeepMounted] = useState(active);

  useEffect(() => {
    if (active) {
      const raf = window.requestAnimationFrame(() => setKeepMounted(true));
      return () => window.cancelAnimationFrame(raf);
    }
    const timer = window.setTimeout(() => setKeepMounted(false), 280);
    return () => window.clearTimeout(timer);
  }, [active]);

  if (!active && !keepMounted) {
    return null;
  }

  return (
    <div
      className={cn(
        'g-progress-track pointer-events-none',
        fixed && 'g-progress-track-fixed !fixed top-[env(safe-area-inset-top,0px)] right-0 left-0 !z-[120] !bg-[#d3e3fd] dark:!bg-[#004a77]/65',
        active ? 'opacity-100' : 'opacity-0',
      )}
      role="progressbar"
      aria-label={label}
      aria-hidden={!active}
    >
      <div className="g-progress-bar g-progress-primary">
        <span className="g-progress-inner" />
      </div>
      <div className="g-progress-bar g-progress-secondary">
        <span className="g-progress-inner" />
      </div>
    </div>
  );
}

export default GoogleProgressBar;
