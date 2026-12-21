'use client';

import { type ReactNode, useRef, useEffect } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Icon } from '@iconify/react';
import { cn } from '@/lib/utils';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  preventCloseOnOverlayClick?: boolean;
}

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'sm:max-w-[500px]',
  md: 'sm:max-w-[660px]',
  lg: 'sm:max-w-[840px]',
};

/**
 * 统一弹窗（Radix Dialog Primitives）：
 * - Portal 渲染 + 必备 Title & Description（无障碍兜底）
 * - 光学外圆角 --rad-lg (22px) + 1px 内高光 + 漫反射浮层阴影
 * - 窄屏 (≤640px) 平滑切换为底部抽屉
 */
export default function Modal({
  open,
  onClose,
  title,
  description,
  children,
  size = 'sm',
  preventCloseOnOverlayClick = false,
}: ModalProps) {
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      contentRef.current?.classList.remove('anim-modal-shake');
    }
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-[1000] bg-[var(--scrim)]" />
        <Dialog.Content
          ref={contentRef}
          onPointerDownOutside={(e) => {
            if ((e.target as HTMLElement | null)?.closest('[data-toast-layer]')) {
              e.preventDefault();
              return;
            }
            if (preventCloseOnOverlayClick) {
              e.preventDefault();
              if (contentRef.current) {
                contentRef.current.classList.remove('anim-modal-shake');
                void contentRef.current.offsetWidth;
                contentRef.current.classList.add('anim-modal-shake');
              }
            }
          }}
          onInteractOutside={(e) => {
            if ((e.target as HTMLElement | null)?.closest('[data-toast-layer]')) {
              e.preventDefault();
            }
          }}
          className={cn(
            'anim-modal fixed z-[1001] flex max-h-[88dvh] w-full flex-col overflow-hidden border border-[var(--border-default)] bg-[var(--bg-elevated)] shadow-[var(--shadow-overlay),inset_0_1px_0_var(--glass-line)] outline-none',
            'bottom-0 left-0 right-0 rounded-t-[var(--rad-lg)] sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-1/2 sm:w-[92vw] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[var(--rad-lg)]',
            SIZE_CLASSES[size],
          )}
        >
          {title ? (
            <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-6 py-4">
              <Dialog.Title className="text-[17px] font-semibold tracking-[-0.01em] text-[var(--ink-1)]">
                {title}
              </Dialog.Title>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="关闭"
                  className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[var(--rad-sm)] border border-transparent bg-transparent text-[var(--ink-3)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
                >
                  <Icon icon="lucide:x" width={16} height={16} />
                </button>
              </Dialog.Close>
            </div>
          ) : (
            <Dialog.Title className="sr-only">对话框</Dialog.Title>
          )}

          {description ? (
            <Dialog.Description className="px-6 pt-3 text-[13px] text-[var(--ink-3)]">
              {description}
            </Dialog.Description>
          ) : (
            <Dialog.Description className="sr-only">
              {title ? `${title}操作面板` : '操作面板'}
            </Dialog.Description>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 pb-[calc(20px+env(safe-area-inset-bottom,0px))] sm:pb-6">
            {children}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
