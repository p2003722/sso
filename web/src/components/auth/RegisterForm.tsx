'use client';

import { useState, useEffect, useRef, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import M3TextField from '@/components/ui/M3TextField';
import Button from '@/components/ui/Button';
import PasswordStrength from '@/components/ui/PasswordStrength';
import RegisterAvatarPicker, { type RegisterAvatarMode } from '@/components/auth/RegisterAvatarPicker';
import TurnstileWidget, { type TurnstileWidgetHandle } from '@/components/auth/TurnstileWidget';
import { useCaptchaConfig } from '@/lib/captcha-config';
import { validatePasswordPolicy } from '@/lib/password';
import { getSafeRedirectParam, navigateAfterAuth, validateRedirect } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { useAuthCard, waitMinTransition, AuthTransitionLink } from '@/contexts/AuthCardContext';

export default function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { refreshUser } = useAuth();
  const { setBusy } = useAuthCard();
  const captcha = useCaptchaConfig();
  const turnstileRef = useRef<TurnstileWidgetHandle>(null);
  const submitLockRef = useRef(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const isAddAccount = searchParams.get('add_account') === '1' || searchParams.get('add_account') === 'true';
  const rawRedirect = getSafeRedirectParam(searchParams);
  const redirectUrl = validateRedirect(rawRedirect || null);

  useEffect(() => {
    if (isAddAccount) return;
    let active = true;
    fetch('/api/auth/me', { credentials: 'include' })
      .then((res) => {
        if (res.ok && active) {
          refreshUser().then(() => {
            if (active) {
              navigateAfterAuth(router, rawRedirect || '/home', { fromLogin: false });
            }
          });
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [router, refreshUser, isAddAccount, rawRedirect]);

  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [avatarMode, setAvatarMode] = useState<RegisterAvatarMode>('default');
  const [avatarDataUrl, setAvatarDataUrl] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(null);
  const [usernameUnavailableReason, setUsernameUnavailableReason] = useState('');
  const [checkingUsername, setCheckingUsername] = useState(false);

  const usernameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);

  const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,30}$/;

  const handleUsernameBlur = async () => {
    if (!username) {
      setUsernameAvailable(null);
      setUsernameUnavailableReason('');
      return;
    }

    if (username.length < 3 || username.length > 30) {
      setFieldErrors((prev) => ({ ...prev, username: '用户名长度需在 3-30 个字符之间' }));
      setUsernameAvailable(null);
      return;
    }

    if (!USERNAME_REGEX.test(username)) {
      setFieldErrors((prev) => ({ ...prev, username: '用户名只能包含英文字母、数字和下划线' }));
      setUsernameAvailable(null);
      return;
    }

    setFieldErrors((prev) => {
      const next = { ...prev };
      delete next.username;
      return next;
    });

    setCheckingUsername(true);
    try {
      const res = await fetch(`/api/auth/check-username?username=${encodeURIComponent(username)}`, {
        credentials: 'include',
      });
      if (res.ok) {
        const data = await res.json();
        setUsernameAvailable(data.available);
        setUsernameUnavailableReason(data.message || '用户名已被占用');
      } else {
        setUsernameAvailable(null);
      }
    } catch {
      setUsernameAvailable(null);
    } finally {
      setCheckingUsername(false);
    }
  };

  const validate = (): boolean => {
    const errors: Record<string, string> = {};

    if (!username) {
      errors.username = '请输入用户名';
    } else if (username.length < 3 || username.length > 30) {
      errors.username = '用户名长度需在 3-30 个字符之间';
    } else if (!USERNAME_REGEX.test(username)) {
      errors.username = '用户名只能包含英文字母、数字和下划线';
    } else if (usernameAvailable === false) {
      errors.username = usernameUnavailableReason || '用户名已被占用';
    }
    if (email && !email.includes('@')) {
      errors.email = '请输入有效的邮箱地址';
    }
    const passwordError = validatePasswordPolicy(password);
    if (passwordError) {
      errors.password = passwordError;
    }
    if (password !== confirmPassword) {
      errors.confirmPassword = '两次输入的密码不一致';
    }

    setFieldErrors(errors);
    if (errors.username) {
      usernameRef.current?.focus();
    } else if (errors.email) {
      emailRef.current?.focus();
    } else if (errors.password) {
      passwordRef.current?.focus();
    } else if (errors.confirmPassword) {
      confirmPasswordRef.current?.focus();
    }
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || loading) return;
    setError('');

    if (!validate()) return;

    // 同步互斥锁 + 提前置 loading，堵死 Turnstile 最长 4s 解析窗口内的并发重复提交
    submitLockRef.current = true;
    setLoading(true);
    setBusy(true);

    let resolvedCaptchaToken = turnstileToken;
    if (captcha.enabled) {
      resolvedCaptchaToken = (await turnstileRef.current?.ensureToken()) || '';
      if (!resolvedCaptchaToken) {
        setError('请先完成人机安全验证后再提交注册');
        submitLockRef.current = false;
        setLoading(false);
        setBusy(false);
        return;
      }
    }

    try {
      const res = await waitMinTransition(
        fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            username,
            email,
            password,
            confirm_password: confirmPassword,
            ...(captcha.enabled ? { turnstile_token: resolvedCaptchaToken } : {}),
            ...(avatarMode === 'custom' && avatarDataUrl ? { avatar_data: avatarDataUrl } : {}),
          }),
        }),
        2000,
      );

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || '注册失败');
      }

      await refreshUser();
      if (isAddAccount || rawRedirect) {
        navigateAfterAuth(router, redirectUrl, { fromLogin: true });
      } else {
        router.replace('/home');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '注册失败，请重试';
      if (msg.includes('密码')) {
        setFieldErrors((prev) => ({ ...prev, password: msg }));
        requestAnimationFrame(() => passwordRef.current?.focus());
      } else if (msg.includes('邮箱')) {
        setFieldErrors((prev) => ({ ...prev, email: msg }));
        requestAnimationFrame(() => emailRef.current?.focus());
      } else if (msg.includes('用户名')) {
        setFieldErrors((prev) => ({ ...prev, username: msg }));
        requestAnimationFrame(() => usernameRef.current?.focus());
      } else {
        setError(msg);
      }
      setBusy(false);
    } finally {
      setLoading(false);
      if (captcha.enabled) {
        turnstileRef.current?.reset();
      }
    }
  };

  return (
    <div className="flex w-full flex-1 flex-col">
      <form onSubmit={handleSubmit} noValidate className="flex flex-1 flex-col justify-between">
        <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <M3TextField
            ref={usernameRef}
            label="用户名"
            name="username"
            type="text"
            autoComplete="username"
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            enterKeyHint="next"
            placeholder="3-30 位字母、数字或下划线"
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
              setUsernameAvailable(null);
              if (error) setError('');
              if (fieldErrors.username) {
                setFieldErrors((prev) => {
                  const next = { ...prev };
                  delete next.username;
                  return next;
                });
              }
            }}
            onBlur={handleUsernameBlur}
            error={fieldErrors.username}
            autoFocus
          />
          {username && username.length >= 3 && USERNAME_REGEX.test(username) && !fieldErrors.username && (
            <div className="mt-0.5 pl-0 text-[12px]">
              {checkingUsername ? (
                <span className="text-[var(--ink-3)]">正在校验用户名可用性…</span>
              ) : usernameAvailable === true ? (
                <span className="inline-flex items-center gap-1 font-medium text-[var(--ok)]">
                  <Icon icon="lucide:circle-check" width={14} height={14} />
                  <span>用户名可用</span>
                </span>
              ) : usernameAvailable === false ? (
                <span className="inline-flex items-center gap-1 font-medium text-[var(--err)]">
                  <Icon icon="lucide:circle-x" width={14} height={14} />
                  <span>{usernameUnavailableReason || '用户名已被占用'}</span>
                </span>
              ) : null}
            </div>
          )}
        </div>

        <M3TextField
          ref={emailRef}
          label="邮箱（选填）"
          name="email"
          type="email"
          autoComplete="email"
          spellCheck={false}
          enterKeyHint="next"
          placeholder="请输入邮箱地址"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (error) setError('');
            if (fieldErrors.email) {
              setFieldErrors((prev) => {
                const next = { ...prev };
                delete next.email;
                return next;
              });
            }
          }}
          error={fieldErrors.email}
        />

        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <M3TextField
              ref={passwordRef}
              label="密码"
              name="new-password"
              type="password"
              autoComplete="new-password"
              enterKeyHint="next"
              placeholder="至少 8 个字符"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError('');
                if (fieldErrors.password) {
                  setFieldErrors((prev) => {
                    const next = { ...prev };
                    delete next.password;
                    return next;
                  });
                }
              }}
              error={fieldErrors.password}
            />
            <M3TextField
              ref={confirmPasswordRef}
              label="确认密码"
              name="confirm-password"
              type="password"
              autoComplete="new-password"
              enterKeyHint="done"
              placeholder="请再次输入密码"
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (error) setError('');
                if (fieldErrors.confirmPassword) {
                  setFieldErrors((prev) => {
                    const next = { ...prev };
                    delete next.confirmPassword;
                    return next;
                  });
                }
              }}
              error={fieldErrors.confirmPassword}
            />
          </div>
          <PasswordStrength password={password} hidePolicyHint={Boolean(fieldErrors.password)} />
        </div>

        <RegisterAvatarPicker
          compact
          previewName={username}
          mode={avatarMode}
          customDataUrl={avatarDataUrl}
          onChange={({ mode, customDataUrl }) => {
            setAvatarMode(mode);
            setAvatarDataUrl(customDataUrl);
          }}
          disabled={loading}
        />

        {captcha.enabled && (
          <TurnstileWidget
            ref={turnstileRef}
            siteKey={captcha.siteKey}
            action="register"
            appearance={captcha.appearance}
            onTokenChange={setTurnstileToken}
          />
        )}

        {error && (
          <p role="alert" className="mt-1 flex items-center gap-1.5 text-[12px] text-[var(--err)]">
            <Icon icon="lucide:alert-circle" width={14} height={14} className="shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}
        </div>

        {/* Google 统一底栏：右下紧凑并排 */}
        <div className="mt-auto flex flex-wrap items-center justify-end gap-5 pt-8">
          <AuthTransitionLink
            href={(() => {
              const qs = new URLSearchParams();
              if (isAddAccount) qs.set('add_account', '1');
              if (rawRedirect) qs.set('redirect', rawRedirect);
              return qs.toString() ? `/login?${qs.toString()}` : '/login';
            })()}
            direction="backward"
            className="rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
          >
            已有账号？登录
          </AuthTransitionLink>

          <Button
            type="submit"
            variant="primary"
            size="md"
            disabled={loading || checkingUsername || usernameAvailable === false}
            className="h-10 min-w-[88px] px-6"
          >
            注册
          </Button>
        </div>
      </form>
    </div>
  );
}
