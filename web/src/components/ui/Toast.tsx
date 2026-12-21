'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@iconify/react';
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
 * 瞬时反馈提示条（独立 Portal + 稳定定时器）：
 * - 不依赖 Radix Toast 的失焦/悬停暂停机制，避免在 Radix Dialog 弹窗内或切出窗口后倒计时挂起不消失
 * - 容器标记 data-toast-layer，配合 Modal 阻止点击关闭按钮时误关弹窗
 */
export default function Toast({
  message,
  type = 'success',
  onClose,
  duration = 3000,
}: ToastProps) {
  const mounted = useSyncExternalStore(subscribeNoop, getClientMounted, getServerMounted);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!mounted || !message || duration <= 0 || !Number.isFinite(duration)) return;
    const timer = window.setTimeout(() => {
      onCloseRef.current();
    }, duration);
    return () => {
      window.clearTimeout(timer);
    };
  }, [mounted, message, type, duration]);

  if (!mounted || !message) return null;

  const dotClass =
    type === 'success'
      ? 'bg-[var(--ok)]'
      : type === 'error'
        ? 'bg-[var(--err)]'
        : 'bg-[var(--accent)]';

  return createPortal(
    <div
      data-toast-layer="true"
      className="pointer-events-none fixed left-1/2 top-16 z-[1100] flex max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col items-center gap-2"
    >
      <div
        role={type === 'error' ? 'alert' : 'status'}
        aria-live={type === 'error' ? 'assertive' : 'polite'}
        className={cn(
          'anim-popover pointer-events-auto flex items-center gap-2.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated)] py-2.5 pl-4 pr-2.5 text-[13px] font-medium text-[var(--ink-1)] shadow-[var(--shadow-overlay)]',
        )}
      >
        <span aria-hidden="true" className={cn('h-2 w-2 shrink-0 rounded-full', dotClass)} />
        <span className="leading-snug">{message}</span>
        <button
          type="button"
          aria-label="关闭提示"
          onClick={() => onCloseRef.current()}
          className="ml-1 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-3)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
        >
          <Icon icon="lucide:x" width={12} height={12} aria-hidden="true" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
