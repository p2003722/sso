'use client';

import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { Icon } from '@iconify/react';
import Button from './Button';

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  message: string;
  onConfirm: () => void;
  confirmLabel?: string;
  confirmVariant?: 'danger' | 'primary';
  loading?: boolean;
}

/**
 * 确认弹窗（基于 Radix AlertDialog Primitives）：
 * - 强制无障碍 Title/Description + Portal
 * - 破坏性动作优先走 --err 语义描边按钮
 */
export default function ConfirmDialog({
  open,
  onClose,
  title,
  message,
  onConfirm,
  confirmLabel = '确定',
  confirmVariant = 'danger',
  loading = false,
}: ConfirmDialogProps) {
  return (
    <AlertDialog.Root open={open} onOpenChange={(isOpen) => { if (!isOpen && !loading) onClose(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="anim-overlay fixed inset-0 z-[1010] bg-[var(--scrim)]" />
        <AlertDialog.Content
          className="anim-modal fixed left-1/2 top-1/2 z-[1011] w-[92vw] max-w-[440px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[var(--rad-lg)] border border-[var(--border-default)] bg-[var(--bg-elevated)] p-6 shadow-[var(--shadow-overlay),inset_0_1px_0_var(--glass-line)] outline-none"
        >
          <div className="flex items-start gap-3.5">
            <div
              aria-hidden="true"
              className={
                confirmVariant === 'danger'
                  ? 'flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-lg-inner)] bg-[var(--err-soft)] text-[var(--err)]'
                  : 'flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-lg-inner)] bg-[var(--warn-soft)] text-[var(--warn)]'
              }
            >
              <Icon icon="lucide:alert-triangle" width={20} height={20} />
            </div>
            <div className="min-w-0 flex-1">
              <AlertDialog.Title className="text-[16px] font-semibold leading-snug text-[var(--ink-1)]">
                {title}
              </AlertDialog.Title>
              <AlertDialog.Description className="mt-1.5 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                {message}
              </AlertDialog.Description>
            </div>
          </div>

          <div className="mt-6 flex items-center justify-end gap-2.5">
            <AlertDialog.Cancel asChild>
              <Button variant="secondary" onClick={onClose} disabled={loading}>
                取消
              </Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button
                variant={confirmVariant === 'danger' ? 'danger-outline' : 'primary'}
                onClick={(e) => {
                  e.preventDefault();
                  onConfirm();
                }}
                loading={loading}
              >
                {confirmLabel}
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
