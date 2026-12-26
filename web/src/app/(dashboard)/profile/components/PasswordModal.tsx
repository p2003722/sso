'use client';

import { useState } from 'react';
import Modal from '@/components/ui/Modal';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import PasswordStrength from '@/components/ui/PasswordStrength';
import { validatePasswordPolicy } from '@/lib/password';

interface PasswordModalProps {
  isOpen: boolean;
  onClose: () => void;
  hasPassword: boolean;
  showToast: (message: string, type: 'success' | 'error') => void;
  onSuccess: () => void;
}

export default function PasswordModal({ isOpen, onClose, hasPassword, showToast, onSuccess }: PasswordModalProps) {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordSubmitting, setPasswordSubmitting] = useState(false);

  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordError('');
    }
  }

  const handleUpdatePassword = async () => {
    setPasswordError('');

    if (hasPassword && !oldPassword) {
      setPasswordError('请输入当前密码');
      return;
    }
    const policyErr = validatePasswordPolicy(newPassword);
    if (policyErr) {
      setPasswordError(policyErr);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('两次输入的密码不一致');
      return;
    }

    setPasswordSubmitting(true);
    try {
      const res = await fetch('/api/user/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPasswordError(data.error || data.message || '操作失败');
        return;
      }
      showToast(hasPassword ? '密码修改成功' : '密码设置成功', 'success');
      onClose();
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordError('');
      onSuccess();
    } catch {
      setPasswordError('网络错误，请稍后重试');
    } finally {
      setPasswordSubmitting(false);
    }
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title={hasPassword ? '修改账号密码' : '设置账号密码'}
      preventCloseOnOverlayClick={true}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleUpdatePassword();
        }}
        className="flex flex-col gap-4"
      >
        {passwordError && (
          <div
            role="alert"
            className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3 py-2 text-[13px] text-[var(--err)]"
          >
            {passwordError}
          </div>
        )}

        {hasPassword && (
          <Input
            label="当前密码"
            name="current-password"
            type="password"
            autoComplete="current-password"
            enterKeyHint="next"
            placeholder="请输入当前账号密码"
            value={oldPassword}
            onChange={(e) => setOldPassword(e.target.value)}
            required
            autoFocus
          />
        )}

        <div className="flex flex-col gap-2">
          <Input
            label="新密码"
            name="new-password"
            type="password"
            autoComplete="new-password"
            enterKeyHint="next"
            placeholder="至少 8 位，包含大小写字母、数字或特殊字符"
            value={newPassword}
            onChange={(e) => {
              setNewPassword(e.target.value);
              if (passwordError) setPasswordError('');
            }}
            required
            autoFocus={!hasPassword}
          />
          <PasswordStrength password={newPassword} />
        </div>

        <Input
          label="确认新密码"
          name="confirm-password"
          type="password"
          autoComplete="new-password"
          enterKeyHint="done"
          placeholder="请再次输入新密码"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          required
        />

        <div className="mt-2 flex items-center justify-end gap-2.5">
          <Button type="button" variant="secondary" onClick={onClose} disabled={passwordSubmitting}>
            取消
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={passwordSubmitting}
            disabled={passwordSubmitting}
          >
            确认并保存
          </Button>
        </div>
      </form>
    </Modal>
  );
}
