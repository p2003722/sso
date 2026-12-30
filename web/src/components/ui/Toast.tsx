'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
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
 * 瞬时反馈提示条（独立 Portal + 双向进出场动画 + 稳定定时器）：
 * - 不依赖 Radix Toast 的失焦/悬停暂停机制，避免在 Radix Dialog 弹窗内或切出窗口后倒计时挂起不消失
 * - 关闭或倒计时到期时先播放 180ms 退场动画，完成后再回调卸载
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
  const toastKey = `${message}::${type}`;
  const [prevToastKey, setPrevToastKey] = useState(toastKey);
  const [closing, setClosing] = useState(false);

  if (toastKey !== prevToastKey) {
    setPrevToastKey(toastKey);
    setClosing(false);
  }

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!mounted || !message || closing || duration <= 0 || !Number.isFinite(duration)) return;
    const timer = window.setTimeout(() => {
      setClosing(true);
    }, duration);
    return () => {
      window.clearTimeout(timer);
    };
  }, [mounted, message, toastKey, closing, duration]);

  useEffect(() => {
    if (!mounted || !closing) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(() => {
      onCloseRef.current();
    }, reduced ? 10 : 180);
    return () => {
      window.clearTimeout(timer);
    };
  }, [mounted, closing]);

  if (!mounted || !message) return null;

  const iconName =
    type === 'success'
      ? 'lucide:check-circle-2'
      : type === 'error'
        ? 'lucide:alert-circle'
        : 'lucide:info';

  const iconColorClass =
    type === 'success'
      ? 'text-[#48f08b] dark:text-[#137333]'
      : type === 'error'
        ? 'text-[#f28b82] dark:text-[#b3261e]'
        : 'text-[#8ab4f8] dark:text-[#0b57d0]';

  return createPortal(
    <div
      data-toast-layer="true"
      className="pointer-events-none fixed bottom-[calc(20px+env(safe-area-inset-bottom,0px))] right-5 z-[1100] flex max-w-[calc(100vw-40px)] flex-col items-end gap-2"
    >
      <div
        role={type === 'error' ? 'alert' : 'status'}
        aria-live={type === 'error' ? 'assertive' : 'polite'}
        data-state={closing ? 'closed' : 'open'}
        className={cn(
          'anim-toast pointer-events-auto flex items-center gap-2.5 rounded-[var(--rad-md)] border border-white/10 bg-[var(--snackbar-bg)] py-3 pl-4 pr-2.5 text-[13px] font-medium text-[var(--snackbar-ink)] shadow-[var(--shadow-overlay)] dark:border-black/10',
        )}
      >
        <Icon icon={iconName} width={16} height={16} aria-hidden="true" className={cn('shrink-0', iconColorClass)} />
        <span className="leading-snug">{message}</span>
        <button
          type="button"
          aria-label="关闭提示"
          onClick={() => setClosing(true)}
          className="ml-1 inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[var(--snackbar-ink)]/70 transition-colors hover:bg-white/15 hover:text-[var(--snackbar-ink)] dark:hover:bg-black/10"
        >
          <Icon icon="lucide:x" width={14} height={14} aria-hidden="true" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
