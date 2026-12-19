'use client';

import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import * as ToastPrimitive from '@radix-ui/react-toast';
import { cn } from '@/lib/utils';

const subscribeNoop = () => () => {};
const getClientMounted = () => true;
const getServerMounted = () => false;

interface ToastProps {
  message: string;
  type?: 'success' | 'error' | 'info';
  onClose: () => void;
  duration?: number;
}

/**
 * 瞬时反馈提示条（基于 Radix Toast Primitives + Portal 挂载）：
 * - 对齐常规 Web 规范：rounded-xl + 漫反射阴影 + 1px 细描边
 * - 仅承载瞬时确认文案，不承载长错误详情
 */
export default function Toast({
  message,
  type = 'success',
  onClose,
  duration = 3000,
}: ToastProps) {
  const mounted = useSyncExternalStore(subscribeNoop, getClientMounted, getServerMounted);

  if (!mounted || !message) return null;

  const dotClass =
    type === 'success'
      ? 'bg-[var(--ok)]'
      : type === 'error'
        ? 'bg-[var(--err)]'
        : 'bg-[var(--accent)]';

  return createPortal(
    <ToastPrimitive.Provider swipeDirection="up" duration={duration}>
      <ToastPrimitive.Root
        type={type === 'error' ? 'foreground' : 'background'}
        open={Boolean(message)}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        className={cn(
          'anim-popover pointer-events-auto flex items-center gap-2.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated)] px-4 py-2.5 text-[13px] font-medium text-[var(--ink-1)] shadow-[var(--shadow-overlay)]',
        )}
      >
        <span aria-hidden="true" className={cn('h-2 w-2 shrink-0 rounded-full', dotClass)} />
        <ToastPrimitive.Title className="leading-snug">{message}</ToastPrimitive.Title>
      </ToastPrimitive.Root>
      <ToastPrimitive.Viewport className="fixed left-1/2 top-16 z-[1100] flex max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col items-center gap-2 outline-none" />
    </ToastPrimitive.Provider>,
    document.body,
  );
}
