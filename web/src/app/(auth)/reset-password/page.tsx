'use client';

import { useState, Suspense, type FormEvent } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import PasswordStrength from '@/components/ui/PasswordStrength';

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams.get('token') || '';
  const initialCode = searchParams.get('code') || '';
  const isTokenMode = Boolean(token) && !initialCode;

  const [identifier, setIdentifier] = useState('');
  const [resetCode, setResetCode] = useState(initialCode);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);

  const [prevInitialCode, setPrevInitialCode] = useState(initialCode);
  if (initialCode !== prevInitialCode) {
    setPrevInitialCode(initialCode);
    if (initialCode) {
      setResetCode(initialCode);
    }
  }

  const formatResetCodeInput = (raw: string) =>
    raw.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    if (!isTokenMode && !identifier.trim()) {
      setError('请输入您的用户名、已绑定邮箱或手机号以确认账号归属');
      return;
    }
    if (!isTokenMode && !resetCode.trim()) {
      setError('请输入管理员提供的密码重置码');
      return;
    }
    if (password.length < 8) {
      setError('密码至少 8 个字符');
      return;
    }
    if (password !== confirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }

    setLoading(true);
    try {
      const endpoint = isTokenMode ? '/api/auth/reset-password' : '/api/auth/reset-password/code';
      const payload = isTokenMode
        ? { token, new_password: password }
        : { identifier: identifier.trim(), code: resetCode.trim(), new_password: password };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || '重置失败');
      }

      setSuccess(true);
      setTimeout(() => {
        router.replace('/login');
      }, 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <div className="w-full text-center">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--ok-soft)] text-[var(--ok)]">
          <Icon icon="lucide:check" width={26} height={26} />
        </div>
        <h1 className="text-[24px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
          密码已重置
        </h1>
        <p className="mt-2 mb-6 text-[14px] text-[var(--ink-2)]">
          您的密码已成功重置，正在跳转到登录页…
        </p>
        <Link href="/login">
          <Button variant="primary" fullWidth size="lg">
            立即前往登录
          </Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="w-full">
      <h1 className="text-[28px] font-semibold leading-[1.22] tracking-[-0.01em] text-[var(--ink-1)]">
        重置密码
      </h1>
      <p className="mt-1.5 mb-6 text-[14.5px] text-[var(--ink-2)]">
        {isTokenMode
          ? '请为您的账号设置新密码'
          : '输入您的账号信息与管理员提供的一次性重置码，确认归属后设置新密码'}
      </p>

      {error && (
        <div
          role="alert"
          className="mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
        >
          <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {!isTokenMode && (
          <>
            <Input
              label="确认账号"
              name="username"
              type="text"
              autoComplete="username"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              enterKeyHint="next"
              placeholder="请输入用户名、已绑定邮箱或手机号"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              required
              autoFocus
            />
            <Input
              label="密码重置码"
              name="reset_code"
              type="text"
              autoComplete="one-time-code"
              spellCheck={false}
              autoCapitalize="characters"
              enterKeyHint="next"
              placeholder="XXXX-XXXX-XXXX-XXXX"
              value={resetCode}
              onChange={(e) => setResetCode(formatResetCodeInput(e.target.value))}
              required
              className="tnum font-mono uppercase tracking-[0.08em]"
            />
          </>
        )}

        <div className="flex flex-col gap-2">
          <Input
            label="新密码"
            name="new-password"
            type="password"
            autoComplete="new-password"
            enterKeyHint="next"
            placeholder="至少 8 个字符（需含三类字符）"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoFocus={isTokenMode}
          />
          <PasswordStrength password={password} />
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

        <Button
          type="submit"
          variant="primary"
          fullWidth
          size="lg"
          loading={loading}
          disabled={(!isTokenMode && (!identifier.trim() || !resetCode.trim())) || !password || !confirmPassword || loading}
          className="mt-1"
        >
          重置密码
        </Button>
      </form>

      <div className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-[13.5px]">
        {!isTokenMode && (
          <Link href="/forgot-password" className="text-[var(--ink-2)] hover:text-[var(--ink-1)]">
            没有重置码？前往自助找回密码
          </Link>
        )}
        <Link href="/login" className="font-medium text-[var(--accent)] hover:underline">
          返回登录
        </Link>
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetPasswordForm />
    </Suspense>
  );
}
