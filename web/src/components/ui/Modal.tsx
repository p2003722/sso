'use client';

import { type ReactNode, useRef, useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Icon } from '@iconify/react';
import { cn } from '@/lib/utils';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  preventCloseOnOverlayClick?: boolean;
}

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'sm:max-w-[500px]',
  md: 'sm:max-w-[660px]',
  lg: 'sm:max-w-[840px]',
};

function isEmptyNode(node: ReactNode): boolean {
  return node === null || node === undefined || node === false || node === '';
}

/**
 * 统一弹窗（Radix Dialog Primitives）：
 * - Portal 渲染 + 必备 Title & Description（无障碍兜底）
 * - 打开态实时同步内容，关闭退场期间保留上一帧快照避免 {item && ...} 闪空塌陷
 * - 光学外圆角 28px + 漫反射浮层阴影；窄屏 (≤640px) 平滑切换为底部抽屉
 */
export default function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'sm',
  preventCloseOnOverlayClick = false,
}: ModalProps) {
  const shakeRef = useRef<HTMLDivElement>(null);
  const [snapshot, setSnapshot] = useState<{
    title?: string;
    description?: string;
    children: ReactNode;
  }>(() => ({
    title,
    description,
    children,
  }));

  useEffect(() => {
    if (!open) {
      shakeRef.current?.classList.remove('anim-modal-shake');
      return;
    }
    if (isEmptyNode(children) && !title) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setSnapshot((prev) => {
        if (
          prev.title === title &&
          prev.description === description &&
          prev.children === children
        ) {
          return prev;
        }
        return {
          title: title ?? prev.title,
          description,
          children: isEmptyNode(children) ? prev.children : children,
        };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [open, title, description, children]);

  const displayTitle = open ? title : (title || snapshot.title);
  const displayDescription = open ? description : (description || snapshot.description);
  const displayChildren = open ? children : (isEmptyNode(children) ? snapshot.children : children);

  return (
    <Dialog.Root open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-[1000] bg-[var(--scrim)] backdrop-blur-[2px]" />
        <Dialog.Content
          onPointerDownOutside={(e) => {
            if ((e.target as HTMLElement | null)?.closest('[data-toast-layer], [data-radix-popper-content-wrapper]')) {
              e.preventDefault();
              return;
            }
            if (preventCloseOnOverlayClick) {
              e.preventDefault();
              if (shakeRef.current) {
                shakeRef.current.classList.remove('anim-modal-shake');
                void shakeRef.current.offsetWidth;
                shakeRef.current.classList.add('anim-modal-shake');
              }
            }
          }}
          onInteractOutside={(e) => {
            if ((e.target as HTMLElement | null)?.closest('[data-toast-layer], [data-radix-popper-content-wrapper]')) {
              e.preventDefault();
            }
          }}
          className={cn(
            'anim-modal fixed z-[1001] w-full outline-none',
            'bottom-0 left-0 right-0 sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-1/2 sm:w-[92vw] sm:-translate-x-1/2 sm:-translate-y-1/2',
            SIZE_CLASSES[size],
          )}
        >
          <div
            ref={shakeRef}
            onAnimationEnd={(e) => {
              if (e.target === e.currentTarget && e.animationName === 'modalShakeX') {
                e.currentTarget.classList.remove('anim-modal-shake');
              }
            }}
            className="flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-[28px] bg-[var(--bg-surface)] shadow-[var(--shadow-overlay)] dark:ring-1 dark:ring-white/[0.08] sm:rounded-[28px]"
          >
            {displayTitle ? (
              <div className="flex shrink-0 items-center justify-between gap-4 px-6 pb-2 pt-6">
                <Dialog.Title className="text-[19px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
                  {displayTitle}
                </Dialog.Title>
                <Dialog.Close asChild>
                  <button
                    type="button"
                    aria-label="关闭"
                    className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-transparent bg-transparent text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
                  >
                    <Icon icon="lucide:x" width={16} height={16} />
                  </button>
                </Dialog.Close>
              </div>
            ) : (
              <Dialog.Title className="sr-only">对话框</Dialog.Title>
            )}

            {displayDescription ? (
              <Dialog.Description className="px-6 pt-1 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                {displayDescription}
              </Dialog.Description>
            ) : (
              <Dialog.Description className="sr-only">
                {displayTitle ? `${displayTitle}操作面板` : '操作面板'}
              </Dialog.Description>
            )}

            <div
              className={cn(
                'min-h-0 flex-1 overflow-y-auto px-6 pt-4',
                footer ? 'pb-4' : 'pb-[calc(24px+env(safe-area-inset-bottom,0px))] sm:pb-6',
                !open && 'pointer-events-none',
              )}
            >
              {displayChildren}
            </div>
            {footer && (
              <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] px-6 pb-[calc(16px+env(safe-area-inset-bottom,0px))] pt-3 sm:pb-4">
                {footer}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
