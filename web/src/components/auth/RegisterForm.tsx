'use client';

import { useState, useEffect, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import PasswordStrength from '@/components/ui/PasswordStrength';
import RegisterAvatarPicker, { type RegisterAvatarMode } from '@/components/auth/RegisterAvatarPicker';
import { useAuth } from '@/hooks/useAuth';

export default function RegisterForm() {
  const router = useRouter();
  const { refreshUser } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetch('/api/auth/me', { credentials: 'include' })
      .then((res) => {
        if (res.ok && active) {
          refreshUser().then(() => {
            if (active) {
              router.replace('/profile');
            }
          });
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [router, refreshUser]);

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
    if (password.length < 8) {
      errors.password = '密码至少 8 个字符';
    }
    if (password !== confirmPassword) {
      errors.confirmPassword = '两次输入的密码不一致';
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    if (!validate()) return;

    setLoading(true);
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          username,
          email,
          password,
          confirm_password: confirmPassword,
          ...(avatarMode === 'custom' && avatarDataUrl ? { avatar_data: avatarDataUrl } : {}),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || '注册失败');
      }

      await refreshUser();
      router.replace('/profile');
    } catch (err) {
      setError(err instanceof Error ? err.message : '注册失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="w-full">
      <h1 className="text-[28px] font-semibold leading-[1.22] tracking-[-0.01em] text-[var(--ink-1)]">
        创建账号
      </h1>
      <p className="mt-1.5 mb-6 text-[14.5px] text-[var(--ink-2)]">
        注册新账号以开始使用统一身份服务
      </p>

      {error && (
        <div
          role="alert"
          className="mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] font-medium text-[var(--err)]"
        >
          <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <RegisterAvatarPicker
          previewName={username}
          mode={avatarMode}
          customDataUrl={avatarDataUrl}
          onChange={({ mode, customDataUrl }) => {
            setAvatarMode(mode);
            setAvatarDataUrl(customDataUrl);
          }}
          disabled={loading}
        />

        <div className="flex flex-col gap-1">
          <Input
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
            }}
            onBlur={handleUsernameBlur}
            error={fieldErrors.username}
            required
            autoFocus
          />
          {!fieldErrors.username && (
            <p className="pl-1 text-[12px] text-[var(--ink-3)]">
              只能包含英文字母、数字和下划线，不区分大小写
            </p>
          )}
          {username && username.length >= 3 && USERNAME_REGEX.test(username) && !fieldErrors.username && (
            <div className="pl-1 text-[12.5px]">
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

        <Input
          label="邮箱 (选填)"
          name="email"
          type="email"
          autoComplete="email"
          spellCheck={false}
          enterKeyHint="next"
          placeholder="请输入邮箱地址"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={fieldErrors.email}
        />

        <div className="flex flex-col gap-2">
          <Input
            label="密码"
            name="new-password"
            type="password"
            autoComplete="new-password"
            enterKeyHint="next"
            placeholder="至少 8 个字符"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={fieldErrors.password}
            required
          />
          <PasswordStrength password={password} />
        </div>

        <Input
          label="确认密码"
          name="confirm-password"
          type="password"
          autoComplete="new-password"
          enterKeyHint="done"
          placeholder="请再次输入密码"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          error={fieldErrors.confirmPassword}
          required
        />

        <Button
          type="submit"
          variant="primary"
          fullWidth
          size="lg"
          loading={loading}
          disabled={loading || checkingUsername || usernameAvailable === false}
          className="mt-1"
        >
          注册
        </Button>
      </form>

      <div className="mt-7 text-center text-[13.5px] text-[var(--ink-2)]">
        已有账号？{' '}
        <Link href="/login" className="font-medium text-[var(--accent)] hover:underline">
          立即登录
        </Link>
      </div>
    </div>
  );
}
