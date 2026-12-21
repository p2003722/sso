'use client';

import { useState, useEffect, type FormEvent } from 'react';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Spinner from '@/components/ui/Spinner';
import SegmentedControl from '@/components/ui/SegmentedControl';
import PasswordStrength from '@/components/ui/PasswordStrength';
import { useWebOTP } from '@/hooks/useWebOTP';

export default function ForgotPasswordPage() {
  const [mode, setMode] = useState<'self' | 'admin_code'>('self');
  const [step, setStep] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [identifier, setIdentifier] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [userId, setUserId] = useState('');
  const [tempToken, setTempToken] = useState('');
  const [methods, setMethods] = useState<string[]>([]);
  const [maskedPhone, setMaskedPhone] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');

  const [selectedMethod, setSelectedMethod] = useState('');
  const [code, setCode] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [smsOtpTrigger, setSmsOtpTrigger] = useState(0);

  const { abort: abortWebOtp } = useWebOTP({
    active: step === 2 && selectedMethod === 'phone',
    triggerKey: smsOtpTrigger,
    onCode: (otpCode) => setCode(otpCode),
  });

  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [adminIdentifier, setAdminIdentifier] = useState('');
  const [adminCode, setAdminCode] = useState('');
  const [adminNewPassword, setAdminNewPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');

  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (countdown > 0) {
      timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [countdown]);

  const handleInit = async (e: FormEvent) => {
    e.preventDefault();
    if (!identifier) {
      setError('请输入用户名、邮箱或手机号');
      return;
    }
    setError('');
    setLoading(true);

    try {
      const res = await fetch('/api/auth/forgot-password/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '账号验证失败，请重试');
      }

      setUserId(data.user_id);
      setTempToken(data.temp_token);
      setMethods(data.methods || []);
      setMaskedPhone(data.masked_phone || '');
      setMaskedEmail(data.masked_email || '');

      const availableMethods = data.methods || [];
      if (availableMethods.length === 0) {
        throw new Error('该账号未绑定任何验证方式，请联系管理员');
      }

      setSelectedMethod(availableMethods[0]);
      setStep(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  };

  const handleSendCode = async () => {
    setError('');
    setSendingCode(true);

    try {
      const res = await fetch('/api/auth/forgot-password/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: userId,
          temp_token: tempToken,
          method: selectedMethod,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码发送失败');
      }
      if (selectedMethod === 'phone') {
        setSmsOtpTrigger((n) => n + 1);
      }
      setCountdown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handleVerify = async (e: FormEvent) => {
    e.preventDefault();
    abortWebOtp();
    if (!code || code.length !== 6) {
      setError('请输入 6 位验证码');
      return;
    }
    setError('');
    setLoading(true);

    try {
      const res = await fetch('/api/auth/forgot-password/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: userId,
          temp_token: tempToken,
          method: selectedMethod,
          code,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码错误，请重试');
      }

      setResetToken(data.reset_token);
      setStep(3);
    } catch (err) {
      setError(err instanceof Error ? err.message : '核验失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      setError('密码长度不能少于 8 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }
    setError('');
    setLoading(true);

    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: resetToken,
          new_password: newPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '重置密码失败，请重试');
      }

      setStep(4);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  const formatResetCodeInput = (raw: string) =>
    raw.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);

  const handleAdminCodeReset = async (e: FormEvent) => {
    e.preventDefault();
    const cleanedIdentifier = adminIdentifier.trim();
    const cleaned = adminCode.trim();
    if (!cleanedIdentifier) {
      setError('请输入您的用户名、已绑定邮箱或手机号以确认账号归属');
      return;
    }
    if (!cleaned) {
      setError('请输入管理员提供的密码重置码');
      return;
    }
    if (adminNewPassword.length < 8) {
      setError('密码长度不能少于 8 位');
      return;
    }
    if (adminNewPassword !== adminConfirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }
    setError('');
    setLoading(true);

    try {
      const res = await fetch('/api/auth/reset-password/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: cleanedIdentifier,
          code: cleaned,
          new_password: adminNewPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '重置密码失败，请确认重置码是否正确或已过期');
      }

      setStep(4);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="w-full">
      <h1 className="text-[28px] font-semibold leading-[1.22] tracking-[-0.01em] text-[var(--ink-1)]">
        {step === 0 && '忘记密码'}
        {step === 1 && '安全核验'}
        {step === 2 && '身份验证'}
        {step === 3 && '重置密码'}
        {step === 4 && '密码重置成功'}
      </h1>

      <p className="mt-1.5 mb-6 text-[14.5px] leading-relaxed text-[var(--ink-2)]">
        {step === 0 &&
          (mode === 'self'
            ? '第一步：输入您的账号标识符（用户名 / 邮箱 / 手机号）'
            : '输入您的账号信息与管理员提供的一次性重置码，确认归属后设置新密码')}
        {step === 1 && '第二步：请选择用于重置密码的验证方式'}
        {step === 2 &&
          (selectedMethod === 'totp'
            ? '第三步：验证安全验证器 App 显示的 6 位动态验证码'
            : selectedMethod === 'phone'
              ? `第三步：验证发送到手机的短信验证码 (${maskedPhone})`
              : `第三步：验证发送到邮箱的验证码 (${maskedEmail})`)}
        {step === 3 && '最后一步：请为您的账号设置一个新的密码'}
        {step === 4 && '您的账号密码已成功重置，现在可以使用新密码重新登录。'}
      </p>

      {error && step !== 4 && (
        <div
          role="alert"
          className="mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
        >
          <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {step === 0 && (
        <div className="flex flex-col gap-5">
          <SegmentedControl
            options={[
              { key: 'self' as const, label: '自助找回' },
              { key: 'admin_code' as const, label: '管理员重置码' },
            ]}
            value={mode}
            onChange={(next) => {
              setMode(next);
              setError('');
            }}
            size="sm"
          />

          {mode === 'self' ? (
            <form onSubmit={handleInit} className="flex flex-col gap-4">
              <Input
                label="账号标识符"
                name="username"
                type="text"
                autoComplete="username"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                placeholder="请输入用户名、注册邮箱或手机号"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
                autoFocus
              />
              <Button type="submit" variant="primary" fullWidth size="lg" loading={loading} className="mt-1">
                下一步
              </Button>
            </form>
          ) : (
            <form onSubmit={handleAdminCodeReset} className="flex flex-col gap-4">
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
                value={adminIdentifier}
                onChange={(e) => setAdminIdentifier(e.target.value)}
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
                value={adminCode}
                onChange={(e) => setAdminCode(formatResetCodeInput(e.target.value))}
                required
                className="tnum font-mono uppercase tracking-[0.08em]"
              />
              <div className="flex flex-col gap-2">
                <Input
                  label="新密码"
                  name="new-password"
                  type="password"
                  autoComplete="new-password"
                  enterKeyHint="next"
                  placeholder="请输入新密码（至少 8 位，需含三类字符）"
                  value={adminNewPassword}
                  onChange={(e) => setAdminNewPassword(e.target.value)}
                  required
                />
                <PasswordStrength password={adminNewPassword} />
              </div>
              <Input
                label="确认新密码"
                name="confirm-password"
                type="password"
                autoComplete="new-password"
                enterKeyHint="done"
                placeholder="请再次输入新密码"
                value={adminConfirmPassword}
                onChange={(e) => setAdminConfirmPassword(e.target.value)}
                required
              />
              <Button
                type="submit"
                variant="primary"
                fullWidth
                size="lg"
                loading={loading}
                disabled={!adminIdentifier.trim() || !adminCode.trim() || !adminNewPassword || !adminConfirmPassword || loading}
                className="mt-1"
              >
                重置密码
              </Button>
            </form>
          )}

          <div className="mt-1 text-center text-[13.5px] text-[var(--ink-2)]">
            想起密码了？{' '}
            <Link href="/login" className="font-medium text-[var(--accent)] hover:underline">
              返回登录
            </Link>
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="flex flex-col gap-3">
          {methods.map((method) => {
            let label = '验证器 App (动态验证码)';
            if (method === 'phone') label = `短信验证码 (${maskedPhone})`;
            if (method === 'email') label = `邮箱验证码 (${maskedEmail})`;

            return (
              <button
                key={method}
                type="button"
                onClick={() => {
                  setSelectedMethod(method);
                  setStep(2);
                }}
                className="flex w-full cursor-pointer items-center justify-between rounded-[var(--rad-md)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3.5 text-left text-[14px] font-medium text-[var(--ink-1)] shadow-[var(--shadow-ambient)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--bg-sunken)]"
              >
                <span>{label}</span>
                <Icon icon="lucide:chevron-right" width={16} height={16} className="text-[var(--ink-3)]" />
              </button>
            );
          })}
          <Button variant="secondary" onClick={() => setStep(0)} fullWidth className="mt-2">
            上一步
          </Button>
        </div>
      )}

      {step === 2 && (
        <form onSubmit={handleVerify} className="flex flex-col gap-4">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Input
                label={selectedMethod === 'totp' ? '动态验证码' : '6 位验证码'}
                name="otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                enterKeyHint="done"
                placeholder={selectedMethod === 'totp' ? '请输入 6 位动态验证码' : '请输入收到的 6 位验证码'}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                maxLength={6}
                required
                autoFocus
              />
            </div>
            {selectedMethod !== 'totp' && (
              <Button
                type="button"
                variant="secondary"
                disabled={countdown > 0 || sendingCode}
                onClick={handleSendCode}
                className="tnum shrink-0 min-w-[100px]"
              >
                {sendingCode ? <Spinner size="sm" /> : countdown > 0 ? `${countdown}s` : '获取验证码'}
              </Button>
            )}
          </div>

          <div className="mt-2 flex gap-2.5">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setError('');
                setCode('');
                setStep(1);
              }}
              className="flex-1"
            >
              上一步
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={loading}
              disabled={code.length !== 6 || loading}
              className="flex-1"
            >
              核验
            </Button>
          </div>
        </form>
      )}

      {step === 3 && (
        <form onSubmit={handleResetPassword} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Input
              label="新密码"
              name="new-password"
              type="password"
              autoComplete="new-password"
              enterKeyHint="next"
              placeholder="请输入新密码（至少 8 位）"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
              autoFocus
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
          <Button
            type="submit"
            variant="primary"
            fullWidth
            size="lg"
            loading={loading}
            disabled={!newPassword || !confirmPassword || loading}
            className="mt-1"
          >
            重置密码
          </Button>
        </form>
      )}

      {step === 4 && (
        <div className="mt-2 text-center">
          <div className="mx-auto mb-6 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--ok-soft)] text-[var(--ok)]">
            <Icon icon="lucide:check" width={26} height={26} />
          </div>
          <Link href="/login">
            <Button variant="primary" fullWidth size="lg">
              立即登录
            </Button>
          </Link>
        </div>
      )}
    </div>
  );
}
