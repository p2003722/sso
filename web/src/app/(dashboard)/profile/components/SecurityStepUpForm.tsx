'use client';

import { useState, useEffect, type FormEvent } from 'react';
import { Icon } from '@iconify/react';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Select from '@/components/ui/Select';
import Spinner from '@/components/ui/Spinner';
import {
  formatWebAuthnError,
  base64UrlToBuffer,
  bufferToBase64Url,
  devError,
} from '@/lib/utils';

export interface SecurityStepUpOptions {
  hasPassword: boolean;
  hasTOTPSecret: boolean;
  emailVerified: boolean;
  phoneVerified: boolean;
  email: string;
  phone: string;
  passkeysCount: number;
}

/**
 * 判断当前账户是否存在需要前置身份核验的凭证；
 * 纯第三方登录且未设置密码/2FA/通行密钥的新账号可跳过预核验步。
 */
export function needsSecurityStepUp({
  hasPassword,
  hasTOTPSecret,
  emailVerified,
  phoneVerified,
  email,
  phone,
  passkeysCount,
}: SecurityStepUpOptions): boolean {
  const has2FA =
    hasTOTPSecret ||
    Boolean(phoneVerified && phone) ||
    Boolean(emailVerified && email);
  return hasPassword || has2FA || passkeysCount > 0;
}

/**
 * 统一封装通行密钥二次身份核验流程，返回短效 verify_token。
 */
export async function runPasskeySecurityVerify(): Promise<string> {
  try {
    const initRes = await fetch('/api/user/passkey/verify/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    if (!initRes.ok) {
      const errData = await initRes.json();
      throw new Error(errData.error || '获取验证参数失败');
    }
    const options = await initRes.json();

    options.publicKey.challenge = base64UrlToBuffer(options.publicKey.challenge);
    if (options.publicKey.allowCredentials) {
      for (const cred of options.publicKey.allowCredentials) {
        cred.id = base64UrlToBuffer(cred.id);
      }
    }

    const assertion = (await navigator.credentials.get({
      publicKey: options.publicKey,
    })) as PublicKeyCredential | null;

    if (!assertion) {
      throw new Error('未获取到验证签名');
    }

    const response = assertion.response as AuthenticatorAssertionResponse;
    const assertionResponse = {
      id: assertion.id,
      rawId: bufferToBase64Url(assertion.rawId),
      type: assertion.type,
      response: {
        clientDataJSON: bufferToBase64Url(response.clientDataJSON),
        authenticatorData: bufferToBase64Url(response.authenticatorData),
        signature: bufferToBase64Url(response.signature),
        userHandle: response.userHandle ? bufferToBase64Url(response.userHandle) : '',
      },
    };

    const confirmRes = await fetch('/api/user/passkey/verify/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(assertionResponse),
      credentials: 'include',
    });

    if (!confirmRes.ok) {
      const errData = await confirmRes.json();
      throw new Error(errData.error || '通行密钥签名验证失败');
    }

    const confirmData = await confirmRes.json();
    return confirmData.verify_token;
  } catch (err: unknown) {
    devError('通行密钥验证失败:', err);
    throw new Error(formatWebAuthnError(err));
  }
}

/**
 * 判断后端错误是否属于安全验证凭证过期或环境变更，以便界面退回第 1 步重新核验。
 */
export function isSecurityVerifyExpiredError(message: string): boolean {
  return (
    message.includes('安全验证') ||
    message.includes('已过期') ||
    message.includes('重新验证')
  );
}

function maskEmail(emailStr: string): string {
  const parts = emailStr.split('@');
  if (parts.length !== 2) return emailStr;
  const [name, domain] = parts;
  if (name.length <= 2) return `${name[0]}***@${domain}`;
  return `${name.substring(0, 2)}***@${domain}`;
}

function maskPhone(phoneStr: string): string {
  if (phoneStr.length < 7) return phoneStr;
  return `${phoneStr.substring(0, 3)}****${phoneStr.substring(phoneStr.length - 4)}`;
}

interface SecurityStepUpFormProps {
  description: string;
  hasPassword: boolean;
  hasTOTPSecret: boolean;
  emailVerified: boolean;
  phoneVerified: boolean;
  email: string;
  phone: string;
  passkeysCount: number;
  initialMethod?: string;
  initialError?: string;
  confirmLabel?: string;
  onVerified: (verifyToken: string) => void;
  onCancel: () => void;
  showToast: (message: string, type: 'success' | 'error') => void;
}

/**
 * 统一敏感操作第 1 步「验证您的身份」表单：
 * - 支持通行密钥快速核验或密码 + 两步验证
 * - 通过后签发 5 分钟绑定设备的短效 verify_token，交由外层切换至纯净业务步骤
 */
export default function SecurityStepUpForm({
  description,
  hasPassword,
  hasTOTPSecret,
  emailVerified,
  phoneVerified,
  email,
  phone,
  passkeysCount,
  initialMethod,
  initialError = '',
  confirmLabel = '验证并继续',
  onVerified,
  onCancel,
  showToast,
}: SecurityStepUpFormProps) {
  const methodOptions = [
    hasTOTPSecret ? { value: 'totp', label: '验证器 App' } : null,
    phoneVerified && phone ? { value: 'phone', label: `手机短信 (${maskPhone(phone)})` } : null,
    emailVerified && email ? { value: 'email', label: `电子邮箱 (${maskEmail(email)})` } : null,
  ].filter(Boolean) as { value: string; label: string }[];

  const has2FA = methodOptions.length > 0;
  const resolvedDefaultMethod =
    initialMethod && methodOptions.some((item) => item.value === initialMethod)
      ? initialMethod
      : (methodOptions[0]?.value ?? '');

  const [password, setPassword] = useState('');
  const [method, setMethod] = useState(resolvedDefaultMethod);
  const [code, setCode] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [error, setError] = useState(initialError);

  // 同步外部传入的新错误提示（例如第 2 步令牌过期退回第 1 步）
  const [prevInitialError, setPrevInitialError] = useState(initialError);
  if (initialError !== prevInitialError) {
    setPrevInitialError(initialError);
    if (initialError) {
      setError(initialError);
    }
  }

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((prev) => prev - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const busy = submitting || passkeyLoading;

  const handleSendCode = async () => {
    if (!method) return;
    setSendingCode(true);
    setError('');
    try {
      const res = await fetch('/api/auth/2fa/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ method }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码发送失败');
      }
      showToast('验证码已发送！', 'success');
      setCountdown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送验证码失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handlePasskeyVerify = async () => {
    setError('');
    setPasskeyLoading(true);
    try {
      const token = await runPasskeySecurityVerify();
      onVerified(token);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '通行密钥验证失败');
    } finally {
      setPasskeyLoading(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (hasPassword && !password) {
      setError('请输入当前账户密码');
      return;
    }
    if (has2FA) {
      if (!method) {
        setError('请选择两步验证方式');
        return;
      }
      if (!code.trim()) {
        setError('请输入验证码');
        return;
      }
    }

    setError('');
    setSubmitting(true);
    try {
      const res = await fetch('/api/user/security/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          password,
          method,
          code: code.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '身份验证失败，请检查输入');
      }
      if (!data.verify_token) {
        throw new Error('未获取到安全验证凭证，请重试');
      }
      onVerified(data.verify_token);
    } catch (err) {
      setError(err instanceof Error ? err.message : '身份验证失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit =
    !busy &&
    (!hasPassword || Boolean(password)) &&
    (!has2FA || (Boolean(method) && Boolean(code.trim())));

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">
        {description}
      </p>

      {error && (
        <div
          role="alert"
          className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3 py-2 text-[13px] text-[var(--err)]"
        >
          {error}
        </div>
      )}

      {passkeysCount > 0 && (
        <div className="flex flex-col gap-3">
          <Button
            type="button"
            variant="primary-outline"
            fullWidth
            shape="rounded"
            icon={<Icon icon="lucide:key-round" width={15} height={15} />}
            onClick={handlePasskeyVerify}
            loading={passkeyLoading}
            disabled={busy}
          >
            使用通行密钥快速验证
          </Button>

          {(hasPassword || has2FA) && (
            <div className="flex items-center gap-3 text-[12px] text-[var(--ink-3)]">
              <span className="h-px flex-1 bg-[var(--border-hairline)]" />
              <span>或使用密码与两步验证</span>
              <span className="h-px flex-1 bg-[var(--border-hairline)]" />
            </div>
          )}
        </div>
      )}

      {hasPassword && (
        <Input
          name="current-password"
          type="password"
          autoComplete="current-password"
          label="当前账户密码"
          placeholder="请输入账户密码以确认身份"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
          required
          autoFocus
        />
      )}

      {has2FA && (
        <>
          <div className="flex flex-col gap-1.5">
            <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
              选择两步验证方式
            </label>
            <Select
              options={methodOptions}
              value={method}
              onChange={(value) => {
                setMethod(value);
                setCode('');
                setError('');
              }}
              disabled={busy}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
              {method === 'totp' ? '动态验证码' : '6 位验证码'}
            </label>
            <div className="flex items-center gap-2.5">
              <div className="min-w-0 flex-1">
                <Input
                  type="text"
                  placeholder={method === 'totp' ? '请输入验证器 App 的 6 位动态验证码' : '请输入收到的 6 位验证码'}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  maxLength={8}
                  disabled={busy}
                  required
                  autoFocus={!hasPassword}
                />
              </div>
              {(method === 'phone' || method === 'email') && (
                <Button
                  type="button"
                  variant="secondary"
                  shape="rounded"
                  disabled={countdown > 0 || sendingCode || busy}
                  onClick={handleSendCode}
                  className="tnum h-11 min-w-[104px] shrink-0 whitespace-nowrap rounded-[8px]"
                >
                  {sendingCode ? <Spinner size="sm" /> : countdown > 0 ? `${countdown}s` : '获取验证码'}
                </Button>
              )}
            </div>
          </div>
        </>
      )}

      {(hasPassword || has2FA) ? (
        <div className="mt-2 flex items-center justify-end gap-2.5">
          <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
            取消
          </Button>
          <Button type="submit" variant="primary" loading={submitting} disabled={!canSubmit}>
            {confirmLabel}
          </Button>
        </div>
      ) : (
        <div className="mt-2 flex items-center justify-end">
          <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
            取消
          </Button>
        </div>
      )}
    </form>
  );
}
