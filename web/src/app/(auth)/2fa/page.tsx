'use client';

import { useState, useEffect, Suspense, type FormEvent } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import SegmentedControl from '@/components/ui/SegmentedControl';
import {
  validateRedirect,
  navigateAfterAuth,
  formatWebAuthnError,
  base64UrlToBuffer,
  bufferToBase64Url,
  devError,
} from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { useWebOTP } from '@/hooks/useWebOTP';

function TwoFactorForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { refreshUser } = useAuth();
  const userId = searchParams.get('user_id') || '';
  const tempToken = searchParams.get('temp_token') || '';
  const redirectUrl = validateRedirect(searchParams.get('redirect'));

  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(() => (!userId || !tempToken ? '缺少认证参数，请返回登录' : ''));
  const [isBackupMode, setIsBackupMode] = useState(false);

  const [availableMethods, setAvailableMethods] = useState<string[]>([]);
  const [selectedMethod, setSelectedMethod] = useState<'totp' | 'phone' | 'email'>('totp');
  const [maskedPhone, setMaskedPhone] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [hasPasskey, setHasPasskey] = useState(false);
  const [smsOtpTrigger, setSmsOtpTrigger] = useState(0);

  const { abort: abortWebOtp } = useWebOTP({
    active: selectedMethod === 'phone' && !isBackupMode,
    triggerKey: smsOtpTrigger,
    onCode: (otpCode) => setCode(otpCode.replace(/\D/g, '').slice(0, 6)),
  });

  useEffect(() => {
    if (!userId || !tempToken) {
      return;
    }

    fetch(`/api/auth/2fa/methods?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}`)
      .then((res) => {
        if (!res.ok) throw new Error('获取两步验证方式失败');
        return res.json();
      })
      .then((data) => {
        const methods = data.methods || [];
        setAvailableMethods(methods);
        setMaskedPhone(data.masked_phone || '');
        setMaskedEmail(data.masked_email || '');
        setHasPasskey(data.has_passkey || false);
        if (methods.length > 0) {
          setSelectedMethod(methods[0]);
        }
      })
      .catch((err) => {
        setError(err.message || '获取两步验证配置失败，请刷新页面');
      });
  }, [userId, tempToken]);

  const handlePasskey2FA = async () => {
    setError('');
    setLoading(true);
    try {
      const initRes = await fetch('/api/auth/2fa/passkey/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId, temp_token: tempToken }),
      });
      if (!initRes.ok) {
        const errData = await initRes.json();
        throw new Error(errData.error || '获取通行密钥两步验证参数失败');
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
      })) as PublicKeyCredential;

      if (!assertion) throw new Error('未获取到两步验证凭证');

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

      const confirmRes = await fetch(
        `/api/auth/2fa/passkey/confirm?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(assertionResponse),
        },
      );

      const data = await confirmRes.json();
      if (!confirmRes.ok) {
        throw new Error(data.error || '验证通行密钥两步验证凭证失败');
      }

      await refreshUser();
      navigateAfterAuth(router, redirectUrl, { fromLogin: true });
    } catch (err: unknown) {
      devError('通行密钥两步验证失败:', err);
      setError(formatWebAuthnError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSendCode = async () => {
    setError('');
    setSendingCode(true);
    try {
      const res = await fetch('/api/auth/2fa/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: userId,
          temp_token: tempToken,
          method: selectedMethod,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '验证码发送失败，请重试');
      if (selectedMethod === 'phone') {
        setSmsOtpTrigger((n) => n + 1);
      }
      setCountdown(60);
      const timer = setInterval(() => {
        setCountdown((prev) => {
          if (prev <= 1) {
            clearInterval(timer);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证码发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    abortWebOtp();
    setError('');
    setLoading(true);

    try {
      const res = await fetch('/api/auth/2fa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          user_id: userId,
          code,
          temp_token: tempToken,
          method: isBackupMode ? 'totp' : selectedMethod,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || '验证失败');

      await refreshUser();
      navigateAfterAuth(router, redirectUrl, { fromLogin: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  const codeLengthLimit = isBackupMode ? 8 : 6;

  return (
    <div className="w-full">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
        <Icon icon="lucide:lock" width={22} height={22} />
      </div>

      <h1 className="text-center text-[26px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
        两步验证
      </h1>

      {!isBackupMode && availableMethods.length > 1 && (
        <div className="mt-5">
          <SegmentedControl
            options={[
              ...(availableMethods.includes('totp') ? [{ key: 'totp' as const, label: '验证器 App' }] : []),
              ...(availableMethods.includes('phone') ? [{ key: 'phone' as const, label: '短信验证' }] : []),
              ...(availableMethods.includes('email') ? [{ key: 'email' as const, label: '邮箱验证' }] : []),
            ]}
            value={selectedMethod}
            onChange={(v) => {
              setSelectedMethod(v);
              setCode('');
              setError('');
            }}
            size="sm"
          />
        </div>
      )}

      <p className="mt-2 mb-5 text-center text-[14px] text-[var(--ink-2)]">
        {isBackupMode
          ? '请输入您的 8 位备份恢复码'
          : selectedMethod === 'totp'
            ? '请输入您的身份验证器应用中的 6 位验证码'
            : selectedMethod === 'phone'
              ? `验证码将发送至绑定的手机号: ${maskedPhone}`
              : `验证码将发送至绑定的邮箱: ${maskedEmail}`}
      </p>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
        >
          {error}
        </div>
      )}

      {hasPasskey && (
        <Button
          type="button"
          variant="primary-outline"
          fullWidth
          onClick={handlePasskey2FA}
          loading={loading}
          className="mb-4"
        >
          <Icon icon="lucide:key-round" width={15} height={15} />
          <span>使用通行密钥快速验证</span>
        </Button>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {selectedMethod !== 'totp' && !isBackupMode ? (
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Input
                label="验证码"
                name="otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                enterKeyHint="done"
                placeholder="6 位验证码"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                required
                autoFocus
                className="tnum text-center font-mono text-[20px] tracking-[0.25em]"
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={handleSendCode}
              disabled={countdown > 0 || sendingCode}
              className="tnum shrink-0"
            >
              {sendingCode ? '发送中…' : countdown > 0 ? `${countdown}s` : '获取验证码'}
            </Button>
          </div>
        ) : (
          <Input
            label={isBackupMode ? '备份恢复码' : '动态验证码'}
            name={isBackupMode ? 'backup_code' : 'otp'}
            type="text"
            inputMode={isBackupMode ? 'text' : 'numeric'}
            autoComplete="one-time-code"
            spellCheck={false}
            pattern={isBackupMode ? undefined : '[0-9]{6}'}
            maxLength={isBackupMode ? 8 : 6}
            enterKeyHint="done"
            placeholder={isBackupMode ? '备份码为 8 位字符' : '000000'}
            value={code}
            onChange={(e) => {
              const val = e.target.value.trim();
              setCode(isBackupMode ? val.slice(0, 8) : val.replace(/\D/g, '').slice(0, 6));
            }}
            required
            autoFocus
            className="tnum text-center font-mono text-[22px] tracking-[0.25em]"
          />
        )}

        <Button
          type="submit"
          variant="primary"
          fullWidth
          size="lg"
          loading={loading}
          disabled={code.length !== codeLengthLimit}
          className="mt-1"
        >
          验证
        </Button>
      </form>

      <div className="mt-6 flex items-center justify-between text-[13px]">
        <button
          type="button"
          onClick={() => {
            setIsBackupMode(!isBackupMode);
            setCode('');
            setError('');
          }}
          className="cursor-pointer font-medium text-[var(--accent)] hover:underline"
        >
          {isBackupMode ? '使用动态验证码' : '使用备份恢复码'}
        </button>

        <Link href="/login" className="text-[var(--ink-3)] hover:text-[var(--ink-1)]">
          返回登录
        </Link>
      </div>
    </div>
  );
}

export default function TwoFactorPage() {
  return (
    <Suspense>
      <TwoFactorForm />
    </Suspense>
  );
}
