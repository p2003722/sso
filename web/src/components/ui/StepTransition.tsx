'use client';

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface StepTransitionProps {
  stepKey: string | number;
  direction?: 'forward' | 'backward';
  animated?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * 方向感知步骤过渡容器：
 * - 复用登录页同款 anim-step-forward / anim-step-backward 水平推拉曲线
 * - animated=false 时首帧静止渲染，避免弹窗刚打开时内容横飞
 */
export default function StepTransition({
  stepKey,
  direction = 'forward',
  animated = true,
  className,
  children,
}: StepTransitionProps) {
  return (
    <div
      key={stepKey}
      className={cn(
        animated && (direction === 'forward' ? 'anim-step-forward' : 'anim-step-backward'),
        className,
      )}
    >
      {children}
    </div>
  );
}
