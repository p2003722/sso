'use client';

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface CollapsibleProps {
  open: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * 双向平滑折叠/展开容器（基于显式 CSS Grid 0fr <-> 1fr + opacity 过渡）：
 * - 展开与收起均通过 data-state="open"|"closed" 驱动对称动画，无需测量 DOM 高度
 * - 收起态设置 inert 与 pointer-events-none，防止键盘 Tab 误聚焦隐藏元素
 */
export default function Collapsible({ open, children, className }: CollapsibleProps) {
  return (
    <div
      data-state={open ? 'open' : 'closed'}
      aria-hidden={!open}
      inert={!open ? true : undefined}
      className={cn(
        'anim-collapsible',
        !open && 'pointer-events-none',
        className,
      )}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}
