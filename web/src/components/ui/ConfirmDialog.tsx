'use client';

import { useState } from 'react';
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
 * - 保留打开态文案快照，避免关闭退场动画期间出现空标题或「[]」闪烁
 * - 统一 Google M3 28px 纯白圆角风格，破坏性动作优先走 --err 语义描边按钮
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
  const [snapshot, setSnapshot] = useState({
    title,
    message,
    confirmLabel,
    confirmVariant,
  });

  if (
    open &&
    (snapshot.title !== title ||
      snapshot.message !== message ||
      snapshot.confirmLabel !== confirmLabel ||
      snapshot.confirmVariant !== confirmVariant)
  ) {
    setSnapshot({ title, message, confirmLabel, confirmVariant });
  }

  const displayTitle = open ? title : snapshot.title || title;
  const displayMessage = open ? message : snapshot.message || message;
  const displayConfirmLabel = open ? confirmLabel : snapshot.confirmLabel || confirmLabel;
  const displayConfirmVariant = open ? confirmVariant : snapshot.confirmVariant || confirmVariant;

  return (
    <AlertDialog.Root open={open} onOpenChange={(isOpen) => { if (!isOpen && !loading) onClose(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="anim-overlay fixed inset-0 z-[1010] bg-[var(--scrim)] backdrop-blur-[2px]" />
        <AlertDialog.Content
          className="anim-modal fixed left-1/2 top-1/2 z-[1011] w-[92vw] max-w-[440px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[28px] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-overlay)] outline-none dark:ring-1 dark:ring-white/[0.08]"
        >
          <div className="flex items-start gap-3.5">
            <div
              aria-hidden="true"
              className={
                displayConfirmVariant === 'danger'
                  ? 'flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-lg-inner)] bg-[var(--err-soft)] text-[var(--err)]'
                  : 'flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-lg-inner)] bg-[var(--warn-soft)] text-[var(--warn)]'
              }
            >
              <Icon icon="lucide:alert-triangle" width={20} height={20} />
            </div>
            <div className="min-w-0 flex-1">
              <AlertDialog.Title className="text-[16px] font-semibold leading-snug text-[var(--ink-1)]">
                {displayTitle}
              </AlertDialog.Title>
              <AlertDialog.Description className="mt-1.5 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                {displayMessage}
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
                variant={displayConfirmVariant === 'danger' ? 'danger-outline' : 'primary'}
                onClick={(e) => {
                  e.preventDefault();
                  onConfirm();
                }}
                loading={loading}
              >
                {displayConfirmLabel}
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
