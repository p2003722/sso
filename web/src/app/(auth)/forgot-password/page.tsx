'use client';

import { useState, useEffect, useRef, useCallback, Suspense, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import M3TextField from '@/components/ui/M3TextField';
import Button from '@/components/ui/Button';
import PasswordStrength from '@/components/ui/PasswordStrength';
import MaskedContactChallenge from '@/components/auth/MaskedContactChallenge';
import TurnstileWidget, { type TurnstileWidgetHandle } from '@/components/auth/TurnstileWidget';
import { useCaptchaConfig } from '@/lib/captcha-config';
import type { EmailMaskParts, PhoneMaskParts } from '@/lib/masked-contact';
import { validatePasswordPolicy } from '@/lib/password';
import {
  useAuthCard,
  waitMinTransition,
  delayMs,
  AuthTransitionLink,
} from '@/contexts/AuthCardContext';
import { useWebOTP } from '@/hooks/useWebOTP';
import { buildLoginBackHref, cn } from '@/lib/utils';

type StepDirection = 'forward' | 'backward';

function ForgotPasswordContent() {
  const searchParams = useSearchParams();
  const initialAccount = (searchParams.get('account') || searchParams.get('identifier') || '').trim();
  const rawRedirect = searchParams.get('redirect') || '';
  const isAddAccount = searchParams.get('add_account') === '1' || searchParams.get('add_account') === 'true';
  const loginBackHref = buildLoginBackHref({ redirect: rawRedirect, addAccount: isAddAccount });
  const { setBusy, claimNavigationBusy, setHeaderOverride } = useAuthCard();
  const captcha = useCaptchaConfig();
  const turnstileRef = useRef<TurnstileWidgetHandle>(null);
  const [turnstileToken, setTurnstileToken] = useState('');

  const [mode, setMode] = useState<'self' | 'admin_code'>('self');
  const [step, setStep] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [direction, setDirection] = useState<StepDirection>('forward');
  const [exiting, setExiting] = useState(false);
  const [autoInitializing, setAutoInitializing] = useState(Boolean(initialAccount));

  const [identifier, setIdentifier] = useState(initialAccount);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [userId, setUserId] = useState('');
  const [tempToken, setTempToken] = useState('');
  const [methods, setMethods] = useState<string[]>([]);
  const [maskedPhone, setMaskedPhone] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [phoneMask, setPhoneMask] = useState<PhoneMaskParts | null>(null);
  const [emailMask, setEmailMask] = useState<EmailMaskParts | null>(null);

  const [selectedMethod, setSelectedMethod] = useState('');
  const [contactChallengeStep, setContactChallengeStep] = useState<'complete' | 'otp'>('complete');
  const [challengeTarget, setChallengeTarget] = useState('');
  const [challengeReady, setChallengeReady] = useState(false);
  const [verifiedTarget, setVerifiedTarget] = useState('');
  const [code, setCode] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [smsOtpTrigger, setSmsOtpTrigger] = useState(0);

  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwErrors, setPwErrors] = useState<{ password?: string; confirm?: string }>({});

  const [adminIdentifier, setAdminIdentifier] = useState(initialAccount);
  const [adminCode, setAdminCode] = useState('');
  const [adminNewPassword, setAdminNewPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');
  const [adminErrors, setAdminErrors] = useState<{
    identifier?: string;
    code?: string;
    password?: string;
    confirm?: string;
  }>({});

  const identifierRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const newPasswordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);
  const adminIdentifierRef = useRef<HTMLInputElement>(null);
  const adminCodeRef = useRef<HTMLInputElement>(null);
  const adminPasswordRef = useRef<HTMLInputElement>(null);
  const adminConfirmRef = useRef<HTMLInputElement>(null);
  const autoInitRef = useRef(false);

  const { abort: abortWebOtp } = useWebOTP({
    active: step === 2 && selectedMethod === 'phone',
    triggerKey: smsOtpTrigger,
    onCode: (otpCode) => setCode(otpCode),
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    if (countdown > 0) {
      timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [countdown]);

  const animateStep = useCallback(
    async (nextStep: 0 | 1 | 2 | 3 | 4, nextDir: StepDirection, waitMs = 1200) => {
      setError('');
      setPwErrors({});
      setAdminErrors({});
      setBusy(true);
      await delayMs(waitMs);
      setDirection(nextDir);
      setExiting(true);
      await delayMs(180);
      setStep(nextStep);
      setExiting(false);
      setBusy(false);
    },
    [setBusy],
  );

  const animateMode = useCallback(
    async (nextMode: 'self' | 'admin_code') => {
      setError('');
      setAdminErrors({});
      if (nextMode === 'admin_code' && !adminIdentifier.trim() && identifier.trim()) {
        setAdminIdentifier(identifier.trim());
      }
      setBusy(true);
      await delayMs(900);
      setDirection(nextMode === 'admin_code' ? 'forward' : 'backward');
      setExiting(true);
      await delayMs(180);
      setMode(nextMode);
      setExiting(false);
      setBusy(false);
    },
    [adminIdentifier, identifier, setBusy],
  );

  // 动态同步左栏标题、副标题与账号切换药丸（零右栏重复 h2）
  useEffect(() => {
    if (autoInitializing) return;
    const chip =
      step >= 1 && step <= 3 && identifier.trim()
        ? {
            label: identifier.trim(),
            name: identifier.trim(),
            onClick: () => void animateStep(0, 'backward', 1000),
          }
        : null;

    if (step === 0 && mode === 'self') {
      setHeaderOverride({
        title: '找回密码',
        subtitle: '请输入您的用户名、邮箱或手机号',
        accountChip: null,
      });
    } else if (step === 0 && mode === 'admin_code') {
      setHeaderOverride({
        title: '管理员重置码',
        subtitle: '输入账号与管理员提供的一次性重置码以设置新密码',
        accountChip: null,
      });
    } else if (step === 1) {
      setHeaderOverride({
        title: '验证身份',
        subtitle: '选择一种方式确认是您本人在操作',
        accountChip: chip,
      });
    } else if (step === 2) {
      if (selectedMethod !== 'totp' && contactChallengeStep === 'complete') {
        setHeaderOverride({
          title: '验证身份',
          subtitle:
            selectedMethod === 'phone'
              ? '请补全已绑定的手机号码以获取短信验证码'
              : '请补全已绑定的邮箱地址以获取邮件验证码',
          accountChip: chip,
        });
      } else {
        setHeaderOverride({
          title: '输入验证码',
          subtitle:
            selectedMethod === 'totp'
              ? '请输入身份验证器 App 显示的 6 位动态验证码'
              : selectedMethod === 'phone'
                ? `请输入发送至 ${maskedPhone || '绑定手机'} 的 6 位验证码`
                : `请输入发送至 ${maskedEmail || '绑定邮箱'} 的 6 位验证码`,
          accountChip: chip,
        });
      }
    } else if (step === 3) {
      setHeaderOverride({
        title: '设置新密码',
        subtitle: '请为您的账号设置新的高强度密码',
        accountChip: chip,
      });
    } else {
      setHeaderOverride({
        title: '密码已重置',
        subtitle: '您现在可以使用新密码登录您的 SSO 账号',
        accountChip: null,
      });
    }
  }, [animateStep, autoInitializing, contactChallengeStep, identifier, maskedEmail, maskedPhone, mode, selectedMethod, setHeaderOverride, step]);

  const runInit = useCallback(
    async (target: string, minWaitMs = 2000, seamless = false) => {
      const trimmed = target.trim();
      if (!trimmed) {
        setAutoInitializing(false);
        setError('请输入用户名、邮箱或手机号');
        identifierRef.current?.focus();
        return;
      }
      setError('');
      setLoading(true);
      setBusy(true);

      try {
        const res = await waitMinTransition(
          fetch('/api/auth/forgot-password/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier: trimmed }),
          }),
          minWaitMs,
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || '账号验证失败，请重试');
        }

        const availableMethods = (data.methods || []) as string[];
        if (!data.temp_token || availableMethods.length === 0) {
          throw new Error('如果该账号已注册且绑定了安全验证方式，请核对输入后重试，或联系管理员使用重置码');
        }

        setUserId(data.user_id);
        setTempToken(data.temp_token);
        setMethods(availableMethods);
        setMaskedPhone(data.masked_phone || '');
        setMaskedEmail(data.masked_email || '');
        setPhoneMask(data.phone_mask || null);
        setEmailMask(data.email_mask || null);
        setSelectedMethod(availableMethods[0]);

        setDirection('forward');
        if (seamless) {
          setAutoInitializing(false);
          setStep(1);
          setBusy(false);
        } else {
          setExiting(true);
          await delayMs(180);
          setStep(1);
          setExiting(false);
          setBusy(false);
        }
      } catch (err) {
        setAutoInitializing(false);
        setError(err instanceof Error ? err.message : '操作失败，请稍后重试');
        setBusy(false);
        requestAnimationFrame(() => identifierRef.current?.focus());
      } finally {
        setLoading(false);
      }
    },
    [setBusy],
  );

  // 若登录页已透传账号参数，首帧立即声明接管跨页进度条并在微任务中无缝查询验证方式
  useEffect(() => {
    if (!initialAccount || autoInitRef.current) return;
    claimNavigationBusy();
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled || autoInitRef.current) return;
      autoInitRef.current = true;
      void runInit(initialAccount, 0, true);
    });
    return () => {
      cancelled = true;
    };
  }, [claimNavigationBusy, initialAccount, runInit]);

  const handleInit = async (e: FormEvent) => {
    e.preventDefault();
    await runInit(identifier, 2000);
  };

  const handleChallengeStateChange = useCallback((fullTarget: string, isComplete: boolean) => {
    setChallengeTarget(fullTarget);
    setChallengeReady(isComplete);
  }, []);

  const handleSendCode = async (targetOverride?: string, advanceToOtp = false) => {
    if (sendingCode) return;
    const target = (targetOverride ?? (advanceToOtp ? challengeTarget : verifiedTarget)).trim();
    if (advanceToOtp && (!challengeReady || !target)) {
      setError(selectedMethod === 'phone' ? '请先补全完整的手机号码' : '请先补全完整的邮箱地址');
      return;
    }
    if (!target) {
      setError('请返回重新核对绑定信息后再获取验证码');
      return;
    }

    setError('');
    setSendingCode(true);
    if (advanceToOtp) {
      setBusy(true);
    }

    let resolvedCaptchaToken = turnstileToken;
    if (captcha.enabled) {
      resolvedCaptchaToken = (await turnstileRef.current?.ensureToken()) || '';
      if (!resolvedCaptchaToken) {
        setError('请先完成人机安全验证后再获取验证码');
        setSendingCode(false);
        if (advanceToOtp) setBusy(false);
        return;
      }
    }

    try {
      const reqPromise = fetch('/api/auth/forgot-password/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: userId,
          temp_token: tempToken,
          method: selectedMethod,
          target,
          ...(captcha.enabled ? { turnstile_token: resolvedCaptchaToken } : {}),
        }),
      });
      const res = advanceToOtp ? await waitMinTransition(reqPromise, 900) : await reqPromise;
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码发送失败');
      }
      if (selectedMethod === 'phone') {
        setSmsOtpTrigger((n) => n + 1);
      }
      setVerifiedTarget(target);
      setCountdown(60);
      if (advanceToOtp) {
        setCode('');
        setDirection('forward');
        setExiting(true);
        await delayMs(180);
        setContactChallengeStep('otp');
        setExiting(false);
        setBusy(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败，请重试');
      if (advanceToOtp) {
        setBusy(false);
      }
    } finally {
      setSendingCode(false);
      if (captcha.enabled) {
        turnstileRef.current?.reset();
      }
    }
  };

  const handleVerify = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedMethod !== 'totp' && contactChallengeStep === 'complete') {
      void handleSendCode(challengeTarget, true);
      return;
    }
    abortWebOtp();
    const cleaned = code.trim();
    if (!cleaned || cleaned.length !== 6) {
      setError('请输入 6 位验证码');
      codeRef.current?.focus();
      return;
    }
    setError('');
    setLoading(true);
    setBusy(true);

    try {
      const res = await waitMinTransition(
        fetch('/api/auth/forgot-password/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user_id: userId,
            temp_token: tempToken,
            method: selectedMethod,
            code: cleaned,
          }),
        }),
        2000,
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码错误，请重试');
      }

      setResetToken(data.reset_token);
      setDirection('forward');
      setExiting(true);
      await delayMs(180);
      setStep(3);
      setExiting(false);
      setBusy(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '核验失败，请重试');
      setBusy(false);
      requestAnimationFrame(() => codeRef.current?.focus());
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    const nextErrors: { password?: string; confirm?: string } = {};
    const passwordError = validatePasswordPolicy(newPassword);
    if (passwordError) {
      nextErrors.password = passwordError;
    }
    if (newPassword !== confirmPassword) {
      nextErrors.confirm = '两次输入的密码不一致';
    }
    if (nextErrors.password || nextErrors.confirm) {
      setPwErrors(nextErrors);
      if (nextErrors.password) {
        newPasswordRef.current?.focus();
      } else {
        confirmPasswordRef.current?.focus();
      }
      return;
    }

    setError('');
    setPwErrors({});
    setLoading(true);
    setBusy(true);

    try {
      const res = await waitMinTransition(
        fetch('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: resetToken,
            new_password: newPassword,
          }),
        }),
        2000,
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '重置密码失败，请重试');
      }

      setDirection('forward');
      setExiting(true);
      await delayMs(180);
      setStep(4);
      setExiting(false);
      setBusy(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '重置失败，请重试';
      if (msg.includes('密码')) {
        setPwErrors((prev) => ({ ...prev, password: msg }));
        requestAnimationFrame(() => newPasswordRef.current?.focus());
      } else {
        setError(msg);
      }
      setBusy(false);
    } finally {
      setLoading(false);
    }
  };

  const formatResetCodeInput = (raw: string) =>
    raw.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);

  const handleAdminCodeReset = async (e: FormEvent) => {
    e.preventDefault();
    const cleanedIdentifier = adminIdentifier.trim();
    const cleanedCode = adminCode.trim();
    const nextErrors: {
      identifier?: string;
      code?: string;
      password?: string;
      confirm?: string;
    } = {};

    if (!cleanedIdentifier) {
      nextErrors.identifier = '请输入用户名、已绑定邮箱或手机号';
    }
    if (!cleanedCode) {
      nextErrors.code = '请输入管理员提供的密码重置码';
    }
    const adminPasswordError = validatePasswordPolicy(adminNewPassword);
    if (adminPasswordError) {
      nextErrors.password = adminPasswordError;
    }
    if (adminNewPassword !== adminConfirmPassword) {
      nextErrors.confirm = '两次输入的密码不一致';
    }
    if (Object.keys(nextErrors).length > 0) {
      setAdminErrors(nextErrors);
      if (nextErrors.identifier) adminIdentifierRef.current?.focus();
      else if (nextErrors.code) adminCodeRef.current?.focus();
      else if (nextErrors.password) adminPasswordRef.current?.focus();
      else adminConfirmRef.current?.focus();
      return;
    }

    setError('');
    setAdminErrors({});
    setLoading(true);
    setBusy(true);

    try {
      const res = await waitMinTransition(
        fetch('/api/auth/reset-password/code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identifier: cleanedIdentifier,
            code: cleanedCode,
            new_password: adminNewPassword,
          }),
        }),
        2000,
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '重置密码失败，请确认重置码是否正确或已过期');
      }

      setDirection('forward');
      setExiting(true);
      await delayMs(180);
      setStep(4);
      setExiting(false);
      setBusy(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '重置失败，请重试';
      if (msg.includes('密码')) {
        setAdminErrors((prev) => ({ ...prev, password: msg }));
        requestAnimationFrame(() => adminPasswordRef.current?.focus());
      } else {
        setError(msg);
        requestAnimationFrame(() => adminCodeRef.current?.focus());
      }
      setBusy(false);
    } finally {
      setLoading(false);
    }
  };

  const stepAnimClass = exiting
    ? direction === 'forward'
      ? 'anim-step-exit-forward'
      : 'anim-step-exit-backward'
    : direction === 'forward'
      ? 'anim-step-forward'
      : 'anim-step-backward';

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col">
      <div key={`${step}-${mode}`} className={cn('flex flex-1 flex-col', stepAnimClass)}>
        {step === 0 && mode === 'self' && autoInitializing && <div className="flex-1" />}

        {step === 0 && mode === 'self' && !autoInitializing && (
          <form onSubmit={handleInit} noValidate className="flex flex-1 flex-col justify-between">
            <div>
              <M3TextField
                ref={identifierRef}
                label="用户名、邮箱或手机号"
                name="username"
                type="text"
                autoComplete="username"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                value={identifier}
                error={error || undefined}
                onChange={(e) => {
                  setIdentifier(e.target.value);
                  if (error) setError('');
                }}
                autoFocus
              />

              <div className="mt-2.5 flex items-center">
                <button
                  type="button"
                  onClick={() => void animateMode('admin_code')}
                  className="g-inline-link text-[14px]"
                >
                  使用管理员重置码
                </button>
              </div>
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-end gap-5 pt-8">
              <AuthTransitionLink
                href={loginBackHref}
                direction="backward"
                className="rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                返回登录
              </AuthTransitionLink>
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={loading}
                className="h-10 min-w-[88px] px-6"
              >
                下一步
              </Button>
            </div>
          </form>
        )}

        {step === 0 && mode === 'admin_code' && (
          <form onSubmit={handleAdminCodeReset} noValidate className="flex flex-1 flex-col justify-between">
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

              <M3TextField
                ref={adminIdentifierRef}
                label="确认账号"
                name="username"
                type="text"
                autoComplete="username"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                value={adminIdentifier}
                error={adminErrors.identifier}
                onChange={(e) => {
                  setAdminIdentifier(e.target.value);
                  if (adminErrors.identifier) {
                    setAdminErrors((prev) => ({ ...prev, identifier: undefined }));
                  }
                }}
                autoFocus
              />
              <M3TextField
                ref={adminCodeRef}
                label="密码重置码"
                name="reset_code"
                type="text"
                autoComplete="one-time-code"
                spellCheck={false}
                autoCapitalize="characters"
                enterKeyHint="next"
                placeholder="XXXX-XXXX-XXXX-XXXX"
                value={adminCode}
                error={adminErrors.code}
                onChange={(e) => {
                  setAdminCode(formatResetCodeInput(e.target.value));
                  if (adminErrors.code) {
                    setAdminErrors((prev) => ({ ...prev, code: undefined }));
                  }
                }}
                className="tnum font-mono uppercase tracking-[0.06em]"
              />
              <div className="flex flex-col gap-2">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <M3TextField
                    ref={adminPasswordRef}
                    label="新密码"
                    name="new-password"
                    type="password"
                    autoComplete="new-password"
                    enterKeyHint="next"
                    placeholder="至少 8 个字符"
                    value={adminNewPassword}
                    error={adminErrors.password}
                    onChange={(e) => {
                      setAdminNewPassword(e.target.value);
                      if (adminErrors.password) {
                        setAdminErrors((prev) => ({ ...prev, password: undefined }));
                      }
                    }}
                  />
                  <M3TextField
                    ref={adminConfirmRef}
                    label="确认新密码"
                    name="confirm-password"
                    type="password"
                    autoComplete="new-password"
                    enterKeyHint="done"
                    value={adminConfirmPassword}
                    error={adminErrors.confirm}
                    onChange={(e) => {
                      setAdminConfirmPassword(e.target.value);
                      if (adminErrors.confirm) {
                        setAdminErrors((prev) => ({ ...prev, confirm: undefined }));
                      }
                    }}
                  />
                </div>
                <PasswordStrength
                  password={adminNewPassword}
                  hidePolicyHint={Boolean(adminErrors.password)}
                />
              </div>
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-8">
              <button
                type="button"
                onClick={() => void animateMode('self')}
                className="-ml-3.5 cursor-pointer rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                改用自助找回
              </button>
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
        )}

        {step === 1 && (
          <div className="flex flex-1 flex-col justify-between">
            <div>
              <p className="mb-2 text-[16px] font-normal leading-[1.5] text-[var(--ink-1)]">
                选择您想要使用的验证方式：
              </p>

              <div className="divide-y divide-[var(--border-hairline)] border-b border-[var(--border-hairline)]">
                {methods.map((method) => {
                  const meta =
                    method === 'phone'
                      ? {
                          icon: 'lucide:smartphone',
                          title: '短信验证码',
                          desc: maskedPhone || '向已绑定手机号发送验证码',
                        }
                      : method === 'email'
                        ? {
                            icon: 'lucide:mail',
                            title: '邮箱验证码',
                            desc: maskedEmail || '向已绑定邮箱发送验证码',
                          }
                        : {
                            icon: 'lucide:qr-code',
                            title: '从身份验证器应用获取验证码',
                            desc: '输入 6 位离线动态验证码',
                          };

                  return (
                    <button
                      key={method}
                      type="button"
                      onClick={() => {
                        setSelectedMethod(method);
                        setCode('');
                        setVerifiedTarget('');
                        setContactChallengeStep(method === 'totp' ? 'otp' : 'complete');
                        void animateStep(2, 'forward', 1200);
                      }}
                      className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75"
                    >
                      <Icon
                        icon={meta.icon}
                        width={20}
                        height={20}
                        className="mt-0.5 shrink-0 text-[var(--accent)]"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">
                          {meta.title}
                        </div>
                        <div className="mt-1 truncate text-[13px] leading-[1.45] text-[var(--ink-2)]">
                          {meta.desc}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-auto flex items-center pt-8">
              <button
                type="button"
                onClick={() => void animateStep(0, 'backward', 1000)}
                className="-ml-3.5 cursor-pointer rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                上一步
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <form onSubmit={handleVerify} noValidate className="flex flex-1 flex-col justify-between">
            <div className="flex flex-col gap-5">
              {selectedMethod !== 'totp' && contactChallengeStep === 'complete' ? (
                <MaskedContactChallenge
                  key={`${selectedMethod}-${userId}`}
                  mode={selectedMethod === 'phone' ? 'phone' : 'email'}
                  emailMask={emailMask}
                  maskedEmail={maskedEmail}
                  phoneMask={phoneMask}
                  maskedPhone={maskedPhone}
                  initialFullIdentifier={identifier}
                  error={error || undefined}
                  onClearError={() => setError('')}
                  onStateChange={handleChallengeStateChange}
                />
              ) : (
                <>
                  <div className="flex items-start gap-2.5">
                    <div className="min-w-0 flex-1">
                      <M3TextField
                        ref={codeRef}
                        label={selectedMethod === 'totp' ? '动态验证码' : '6 位验证码'}
                        name="otp"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]{6}"
                        maxLength={6}
                        enterKeyHint="done"
                        value={code}
                        error={error || undefined}
                        onChange={(e) => {
                          setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                          if (error) setError('');
                        }}
                        autoFocus
                      />
                    </div>
                    {selectedMethod !== 'totp' && (
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={countdown > 0 || sendingCode}
                        onClick={() => void handleSendCode(verifiedTarget, false)}
                        className="tnum h-14 min-w-[100px] shrink-0 rounded-[4px]"
                      >
                        {sendingCode ? '发送中…' : countdown > 0 ? `${countdown}s` : '重新获取'}
                      </Button>
                    )}
                  </div>
                  {selectedMethod !== 'totp' && (
                    <div>
                      <button
                        type="button"
                        onClick={() => {
                          setError('');
                          setDirection('backward');
                          setExiting(true);
                          window.setTimeout(() => {
                            setContactChallengeStep('complete');
                            setExiting(false);
                          }, 180);
                        }}
                        className="g-inline-link text-[13px]"
                      >
                        返回重新核对{selectedMethod === 'phone' ? '手机号' : '邮箱'}
                      </button>
                    </div>
                  )}
                </>
              )}

              {selectedMethod !== 'totp' && captcha.enabled && (
                <TurnstileWidget
                  ref={turnstileRef}
                  siteKey={captcha.siteKey}
                  action="send_code"
                  appearance={captcha.appearance}
                  onTokenChange={setTurnstileToken}
                />
              )}
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-8">
              <button
                type="button"
                onClick={() => {
                  setCode('');
                  setVerifiedTarget('');
                  void animateStep(1, 'backward', 1000);
                }}
                className="-ml-3.5 cursor-pointer rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                尝试其他方式
              </button>
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={
                  loading ||
                  sendingCode ||
                  (selectedMethod !== 'totp' && contactChallengeStep === 'complete' && !challengeReady)
                }
                className="h-10 min-w-[104px] px-6"
              >
                {selectedMethod !== 'totp' && contactChallengeStep === 'complete' ? '获取验证码' : '下一步'}
              </Button>
            </div>
          </form>
        )}

        {step === 3 && (
          <form onSubmit={handleResetPassword} noValidate className="flex flex-1 flex-col justify-between">
            <div className="flex flex-col gap-3">
              {error && (
                <div
                  role="alert"
                  className="mb-1 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
                >
                  <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <M3TextField
                  ref={newPasswordRef}
                  label="新密码"
                  name="new-password"
                  type="password"
                  autoComplete="new-password"
                  enterKeyHint="next"
                  placeholder="至少 8 个字符"
                  value={newPassword}
                  error={pwErrors.password}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    if (pwErrors.password) {
                      setPwErrors((prev) => ({ ...prev, password: undefined }));
                    }
                  }}
                  autoFocus
                />
                <M3TextField
                  ref={confirmPasswordRef}
                  label="确认新密码"
                  name="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  enterKeyHint="done"
                  value={confirmPassword}
                  error={pwErrors.confirm}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (pwErrors.confirm) {
                      setPwErrors((prev) => ({ ...prev, confirm: undefined }));
                    }
                  }}
                />
              </div>
              <PasswordStrength
                password={newPassword}
                hidePolicyHint={Boolean(pwErrors.password)}
              />
            </div>

            <div className="mt-auto flex justify-end pt-8">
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
        )}

        {step === 4 && (
          <div className="flex flex-1 flex-col justify-between py-1">
            <div className="flex items-start gap-3.5 rounded-[var(--rad-lg)] bg-[var(--ok-soft)]/70 p-4 text-[var(--ok)]">
              <Icon icon="lucide:check-circle-2" width={22} height={22} className="mt-0.5 shrink-0" />
              <div className="text-[14px] leading-[1.6] text-[var(--ink-1)]">
                您的账号密码已成功重置，旧会话已按安全策略刷新。请使用新密码重新登录。
              </div>
            </div>

            <div className="mt-auto flex justify-end pt-8">
              <AuthTransitionLink
                href={loginBackHref}
                direction="backward"
                className="inline-flex h-10 min-w-[88px] items-center justify-center rounded-full bg-[var(--ink-btn)] px-6 text-[14px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)] hover:shadow-[0_1px_2px_rgb(0_0_0/0.28),0_1px_3px_1px_rgb(0_0_0/0.14)]"
              >
                前往登录
              </AuthTransitionLink>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function ForgotPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ForgotPasswordContent />
    </Suspense>
  );
}
