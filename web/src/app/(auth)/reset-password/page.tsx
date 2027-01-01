'use client';

import { useState, useEffect, useRef, Suspense, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import M3TextField from '@/components/ui/M3TextField';
import Button from '@/components/ui/Button';
import PasswordStrength from '@/components/ui/PasswordStrength';
import { validatePasswordPolicy } from '@/lib/password';
import {
  useAuthCard,
  waitMinTransition,
  AuthTransitionLink,
} from '@/contexts/AuthCardContext';
import { buildAuthQuerySuffix, buildLoginBackHref } from '@/lib/utils';
import { stripSensitiveQueryParams } from '@/lib/auth-flow-storage';

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const { setBusy, setHeaderOverride, navigateWithTransition } = useAuthCard();

  const [token] = useState(() => searchParams.get('token') || '');
  const initialCode = searchParams.get('code') || '';
  const rawRedirect = searchParams.get('redirect') || '';
  const isAddAccount = searchParams.get('add_account') === '1' || searchParams.get('add_account') === 'true';
  const loginBackHref = buildLoginBackHref({ redirect: rawRedirect, addAccount: isAddAccount });
  const forgotQuery = buildAuthQuerySuffix({ redirect: rawRedirect, addAccount: isAddAccount });
  const forgotHref = forgotQuery ? `/forgot-password?${forgotQuery}` : '/forgot-password';
  const isTokenMode = Boolean(token) && !initialCode;
  const redirectTimerRef = useRef<number | null>(null);

  useEffect(() => {
    stripSensitiveQueryParams(['token']);
    return () => {
      if (redirectTimerRef.current !== null) {
        window.clearTimeout(redirectTimerRef.current);
        redirectTimerRef.current = null;
      }
    };
  }, []);

  const [identifier, setIdentifier] = useState('');
  const [resetCode, setResetCode] = useState(initialCode);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{
    identifier?: string;
    code?: string;
    password?: string;
    confirm?: string;
  }>({});
  const [success, setSuccess] = useState(false);

  const identifierRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  const [prevInitialCode, setPrevInitialCode] = useState(initialCode);
  if (initialCode !== prevInitialCode) {
    setPrevInitialCode(initialCode);
    if (initialCode) {
      setResetCode(initialCode);
    }
  }

  useEffect(() => {
    if (success) {
      setHeaderOverride({
        title: '密码已重置',
        subtitle: '您的密码已更新，即将前往登录页',
        accountChip: null,
      });
    } else if (isTokenMode) {
      setHeaderOverride({
        title: '设置新密码',
        subtitle: '请为您的账号设置一个新的高强度密码',
        accountChip: null,
      });
    } else {
      setHeaderOverride({
        title: '重置密码',
        subtitle: '输入账号与管理员提供的一次性重置码以设置新密码',
        accountChip: null,
      });
    }
  }, [isTokenMode, setHeaderOverride, success]);

  const formatResetCodeInput = (raw: string) =>
    raw.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    const nextErrors: {
      identifier?: string;
      code?: string;
      password?: string;
      confirm?: string;
    } = {};

    if (!isTokenMode && !identifier.trim()) {
      nextErrors.identifier = '请输入用户名、已绑定邮箱或手机号';
    }
    if (!isTokenMode && !resetCode.trim()) {
      nextErrors.code = '请输入管理员提供的密码重置码';
    }
    const passwordError = validatePasswordPolicy(password);
    if (passwordError) {
      nextErrors.password = passwordError;
    }
    if (password !== confirmPassword) {
      nextErrors.confirm = '两次输入的密码不一致';
    }
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      if (nextErrors.identifier) identifierRef.current?.focus();
      else if (nextErrors.code) codeRef.current?.focus();
      else if (nextErrors.password) passwordRef.current?.focus();
      else confirmRef.current?.focus();
      return;
    }

    setFieldErrors({});
    setLoading(true);
    setBusy(true);
    try {
      const endpoint = isTokenMode ? '/api/auth/reset-password' : '/api/auth/reset-password/code';
      const payload = isTokenMode
        ? { token, new_password: password }
        : { identifier: identifier.trim(), code: resetCode.trim(), new_password: password };

      const res = await waitMinTransition(
        fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(payload),
        }),
        2000,
      );

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || '重置失败');
      }

      setBusy(false);
      setSuccess(true);
      redirectTimerRef.current = window.setTimeout(() => {
        redirectTimerRef.current = null;
        void navigateWithTransition(loginBackHref, 'backward', 600);
      }, 2400);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '重置失败，请重试';
      if (msg.includes('密码')) {
        setFieldErrors((prev) => ({ ...prev, password: msg }));
        requestAnimationFrame(() => passwordRef.current?.focus());
      } else {
        setError(msg);
      }
      setBusy(false);
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <div className="flex flex-1 flex-col justify-between py-1">
        <div className="flex items-start gap-3.5 rounded-[var(--rad-lg)] bg-[var(--ok-soft)]/70 p-4 text-[var(--ok)]">
          <Icon icon="lucide:check-circle-2" width={22} height={22} className="mt-0.5 shrink-0" />
          <div className="text-[14px] leading-[1.6] text-[var(--ink-1)]">
            您的密码已成功重置，正在自动跳转到登录页…
          </div>
        </div>

        <div className="mt-auto flex justify-end pt-8">
          <AuthTransitionLink
            href={loginBackHref}
            direction="backward"
            onClick={() => {
              if (redirectTimerRef.current !== null) {
                window.clearTimeout(redirectTimerRef.current);
                redirectTimerRef.current = null;
              }
            }}
            className="inline-flex h-10 min-w-[88px] items-center justify-center rounded-full bg-[var(--ink-btn)] px-6 text-[14px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)]"
          >
            前往登录
          </AuthTransitionLink>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-1 flex-col justify-between">
      <div className="flex flex-col gap-5">
        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
          >
            <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {!isTokenMode && (
          <>
            <M3TextField
              ref={identifierRef}
              label="确认账号"
              name="username"
              type="text"
              autoComplete="username"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              enterKeyHint="next"
              value={identifier}
              error={fieldErrors.identifier}
              onChange={(e) => {
                setIdentifier(e.target.value);
                if (fieldErrors.identifier) {
                  setFieldErrors((prev) => ({ ...prev, identifier: undefined }));
                }
              }}
              autoFocus
            />
            <M3TextField
              ref={codeRef}
              label="密码重置码"
              name="reset_code"
              type="text"
              autoComplete="one-time-code"
              spellCheck={false}
              autoCapitalize="characters"
              enterKeyHint="next"
              placeholder="XXXX-XXXX-XXXX-XXXX"
              value={resetCode}
              error={fieldErrors.code}
              onChange={(e) => {
                setResetCode(formatResetCodeInput(e.target.value));
                if (fieldErrors.code) {
                  setFieldErrors((prev) => ({ ...prev, code: undefined }));
                }
              }}
              className="tnum font-mono uppercase tracking-[0.06em]"
            />
          </>
        )}

        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <M3TextField
              ref={passwordRef}
              label="新密码"
              name="new-password"
              type="password"
              autoComplete="new-password"
              enterKeyHint="next"
              placeholder="至少 8 个字符"
              value={password}
              error={fieldErrors.password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (fieldErrors.password) {
                  setFieldErrors((prev) => ({ ...prev, password: undefined }));
                }
              }}
              autoFocus={isTokenMode}
            />
            <M3TextField
              ref={confirmRef}
              label="确认新密码"
              name="confirm-password"
              type="password"
              autoComplete="new-password"
              enterKeyHint="done"
              value={confirmPassword}
              error={fieldErrors.confirm}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (fieldErrors.confirm) {
                  setFieldErrors((prev) => ({ ...prev, confirm: undefined }));
                }
              }}
            />
          </div>
          <PasswordStrength password={password} hidePolicyHint={Boolean(fieldErrors.password)} />
        </div>
      </div>

      <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-8">
        <div className="flex items-center gap-4">
          {!isTokenMode && (
            <AuthTransitionLink
              href={forgotHref}
              direction="backward"
              className="-ml-3.5 rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
            >
              自助找回
            </AuthTransitionLink>
          )}
          <AuthTransitionLink
            href={loginBackHref}
            direction="backward"
            className={
              isTokenMode
                ? '-ml-3.5 rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55'
                : 'rounded-full px-3 py-2 text-[13.5px] font-medium text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]'
            }
          >
            返回登录
          </AuthTransitionLink>
        </div>

        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={loading}
          className="h-10 min-w-[88px] px-6"
        >
          重置密码
        </Button>
      </div>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetPasswordForm />
    </Suspense>
  );
}
