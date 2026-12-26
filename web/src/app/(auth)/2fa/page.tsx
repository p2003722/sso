'use client';

import { useState, useEffect, useRef, Suspense, type FormEvent } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import M3TextField from '@/components/ui/M3TextField';
import Button from '@/components/ui/Button';
import {
  useAuthCard,
  waitMinTransition,
  delayMs,
  AuthTransitionLink,
} from '@/contexts/AuthCardContext';
import {
  validateRedirect,
  navigateAfterAuth,
  formatWebAuthnError,
  base64UrlToBuffer,
  bufferToBase64Url,
  devError,
  cn,
} from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { useWebOTP } from '@/hooks/useWebOTP';

type VerifyMethod = 'totp' | 'phone' | 'email';

function TwoFactorForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { refreshUser } = useAuth();
  const { setBusy, setHeaderOverride } = useAuthCard();

  const userId = searchParams.get('user_id') || '';
  const tempToken = searchParams.get('temp_token') || '';
  const redirectUrl = validateRedirect(searchParams.get('redirect'));

  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(() => (!userId || !tempToken ? '缺少认证参数，请返回登录' : ''));
  const [isBackupMode, setIsBackupMode] = useState(false);
  const [showMethods, setShowMethods] = useState(false);
  const [direction, setDirection] = useState<'forward' | 'backward'>('forward');
  const [exiting, setExiting] = useState(false);

  const [availableMethods, setAvailableMethods] = useState<string[]>([]);
  const [selectedMethod, setSelectedMethod] = useState<VerifyMethod>('totp');
  const [maskedPhone, setMaskedPhone] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [hasPasskey, setHasPasskey] = useState(false);
  const [smsOtpTrigger, setSmsOtpTrigger] = useState(0);

  const codeRef = useRef<HTMLInputElement>(null);

  const { abort: abortWebOtp } = useWebOTP({
    active: selectedMethod === 'phone' && !isBackupMode && !showMethods,
    triggerKey: smsOtpTrigger,
    onCode: (otpCode) => setCode(otpCode.replace(/\D/g, '').slice(0, 6)),
  });

  useEffect(() => {
    if (!userId || !tempToken) {
      return;
    }

    fetch(
      `/api/auth/2fa/methods?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}`,
    )
      .then((res) => {
        if (!res.ok) throw new Error('获取两步验证方式失败');
        return res.json();
      })
      .then((data) => {
        const methods = (data.methods || []) as string[];
        setAvailableMethods(methods);
        setMaskedPhone(data.masked_phone || '');
        setMaskedEmail(data.masked_email || '');
        setHasPasskey(Boolean(data.has_passkey));
        if (methods.length > 0) {
          setSelectedMethod(methods[0] as VerifyMethod);
        }
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : '获取两步验证配置失败，请刷新页面');
      });
  }, [userId, tempToken]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    if (countdown > 0) {
      timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [countdown]);

  useEffect(() => {
    if (showMethods) {
      setHeaderOverride({
        title: '两步验证',
        subtitle: '选择一种方式确认是您本人在操作',
        accountChip: null,
      });
    } else if (isBackupMode) {
      setHeaderOverride({
        title: '两步验证',
        subtitle: '请输入您的 8 位备份恢复码',
        accountChip: null,
      });
    } else {
      setHeaderOverride({
        title: '两步验证',
        subtitle:
          selectedMethod === 'totp'
            ? '请输入身份验证器应用中的 6 位动态验证码'
            : selectedMethod === 'phone'
              ? `验证码将发送至已绑定手机号 ${maskedPhone}`
              : `验证码将发送至已绑定邮箱 ${maskedEmail}`,
        accountChip: null,
      });
    }
  }, [isBackupMode, maskedEmail, maskedPhone, selectedMethod, setHeaderOverride, showMethods]);

  const animateView = async (fn: () => void, dir: 'forward' | 'backward' = 'forward') => {
    setError('');
    setBusy(true);
    await delayMs(900);
    setBusy(false);
    setDirection(dir);
    setExiting(true);
    await delayMs(180);
    fn();
    setExiting(false);
  };

  const handlePasskey2FA = async () => {
    setError('');
    setLoading(true);
    setBusy(true);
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

      const confirmRes = await waitMinTransition(
        fetch(
          `/api/auth/2fa/passkey/confirm?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(assertionResponse),
          },
        ),
        1200,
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
      setBusy(false);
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
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证码发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  const codeLengthLimit = isBackupMode ? 8 : 6;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    abortWebOtp();
    const cleaned = code.trim();
    if (cleaned.length !== codeLengthLimit) {
      setError(isBackupMode ? '请输入完整的 8 位备份恢复码' : '请输入 6 位验证码');
      codeRef.current?.focus();
      return;
    }

    setError('');
    setLoading(true);
    setBusy(true);

    try {
      const res = await waitMinTransition(
        fetch('/api/auth/2fa/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            user_id: userId,
            code: cleaned,
            temp_token: tempToken,
            method: isBackupMode ? 'totp' : selectedMethod,
          }),
        }),
        2000,
      );

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || '验证失败');

      await refreshUser();
      navigateAfterAuth(router, redirectUrl, { fromLogin: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
      setBusy(false);
      requestAnimationFrame(() => codeRef.current?.focus());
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
      <div
        key={showMethods ? 'methods' : `${selectedMethod}-${isBackupMode ? 'backup' : 'code'}`}
        className={cn('flex flex-1 flex-col', stepAnimClass)}
      >
        {showMethods ? (
          <div className="flex flex-1 flex-col justify-between">
            <div className="m3-seg-list">
              {hasPasskey && (
                <button
                  type="button"
                  onClick={() => void handlePasskey2FA()}
                  className="m3-seg-item flex w-full cursor-pointer items-center justify-between gap-3 bg-[var(--bg-sunken)]/55 px-4 py-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Icon icon="lucide:fingerprint" width={18} height={18} className="shrink-0 text-[var(--accent)]" />
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-[var(--ink-1)]">通行密钥快速验证</div>
                      <div className="text-[12px] text-[var(--ink-3)]">通过设备指纹、面容或安全密钥完成验证</div>
                    </div>
                  </div>
                  <Icon icon="lucide:chevron-right" width={16} height={16} className="shrink-0 text-[var(--ink-3)]" />
                </button>
              )}

              {availableMethods.includes('totp') && (
                <button
                  type="button"
                  onClick={() =>
                    void animateView(() => {
                      setIsBackupMode(false);
                      setSelectedMethod('totp');
                      setCode('');
                      setShowMethods(false);
                    })
                  }
                  className="m3-seg-item flex w-full cursor-pointer items-center justify-between gap-3 bg-[var(--bg-sunken)]/55 px-4 py-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Icon icon="lucide:shield-check" width={18} height={18} className="shrink-0 text-[var(--accent)]" />
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-[var(--ink-1)]">身份验证器 App</div>
                      <div className="text-[12px] text-[var(--ink-3)]">输入 6 位动态验证码</div>
                    </div>
                  </div>
                  <Icon icon="lucide:chevron-right" width={16} height={16} className="shrink-0 text-[var(--ink-3)]" />
                </button>
              )}

              {availableMethods.includes('phone') && (
                <button
                  type="button"
                  onClick={() =>
                    void animateView(() => {
                      setIsBackupMode(false);
                      setSelectedMethod('phone');
                      setCode('');
                      setShowMethods(false);
                    })
                  }
                  className="m3-seg-item flex w-full cursor-pointer items-center justify-between gap-3 bg-[var(--bg-sunken)]/55 px-4 py-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Icon icon="lucide:smartphone" width={18} height={18} className="shrink-0 text-[var(--accent)]" />
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-[var(--ink-1)]">短信验证码</div>
                      <div className="truncate text-[12px] text-[var(--ink-3)]">{maskedPhone}</div>
                    </div>
                  </div>
                  <Icon icon="lucide:chevron-right" width={16} height={16} className="shrink-0 text-[var(--ink-3)]" />
                </button>
              )}

              {availableMethods.includes('email') && (
                <button
                  type="button"
                  onClick={() =>
                    void animateView(() => {
                      setIsBackupMode(false);
                      setSelectedMethod('email');
                      setCode('');
                      setShowMethods(false);
                    })
                  }
                  className="m3-seg-item flex w-full cursor-pointer items-center justify-between gap-3 bg-[var(--bg-sunken)]/55 px-4 py-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Icon icon="lucide:mail" width={18} height={18} className="shrink-0 text-[var(--accent)]" />
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-[var(--ink-1)]">邮箱验证码</div>
                      <div className="truncate text-[12px] text-[var(--ink-3)]">{maskedEmail}</div>
                    </div>
                  </div>
                  <Icon icon="lucide:chevron-right" width={16} height={16} className="shrink-0 text-[var(--ink-3)]" />
                </button>
              )}

              <button
                type="button"
                onClick={() =>
                  void animateView(() => {
                    setIsBackupMode(true);
                    setCode('');
                    setShowMethods(false);
                  })
                }
                className="m3-seg-item flex w-full cursor-pointer items-center justify-between gap-3 bg-[var(--bg-sunken)]/55 px-4 py-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Icon icon="lucide:key-round" width={18} height={18} className="shrink-0 text-[var(--accent)]" />
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[var(--ink-1)]">使用备份恢复码</div>
                    <div className="text-[12px] text-[var(--ink-3)]">输入保存的 8 位一次性恢复码</div>
                  </div>
                </div>
                <Icon icon="lucide:chevron-right" width={16} height={16} className="shrink-0 text-[var(--ink-3)]" />
              </button>
            </div>

            <div className="mt-auto flex items-center pt-8">
              <button
                type="button"
                onClick={() => void animateView(() => setShowMethods(false), 'backward')}
                className="-ml-3.5 cursor-pointer rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                返回
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="flex flex-1 flex-col justify-between">
            <div>
              <div className="flex items-start gap-2.5">
                <div className="min-w-0 flex-1">
                  <M3TextField
                    ref={codeRef}
                    label={
                      isBackupMode
                        ? '备份恢复码'
                        : selectedMethod === 'totp'
                          ? '6 位动态验证码'
                          : '6 位验证码'
                    }
                    name={isBackupMode ? 'backup_code' : 'otp'}
                    type="text"
                    inputMode={isBackupMode ? 'text' : 'numeric'}
                    autoComplete="one-time-code"
                    spellCheck={false}
                    maxLength={codeLengthLimit}
                    enterKeyHint="done"
                    value={code}
                    error={error || undefined}
                    onChange={(e) => {
                      const val = e.target.value.trim();
                      setCode(isBackupMode ? val.slice(0, 8) : val.replace(/\D/g, '').slice(0, 6));
                      if (error) setError('');
                    }}
                    className="tnum font-mono tracking-[0.14em]"
                    autoFocus
                  />
                </div>
                {selectedMethod !== 'totp' && !isBackupMode && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={handleSendCode}
                    disabled={countdown > 0 || sendingCode}
                    className="tnum h-14 min-w-[108px] shrink-0 rounded-[4px]"
                  >
                    {sendingCode ? '发送中…' : countdown > 0 ? `${countdown}s` : '获取验证码'}
                  </Button>
                )}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
                <button
                  type="button"
                  onClick={() =>
                    void animateView(() => {
                      setIsBackupMode((v) => !v);
                      setCode('');
                    })
                  }
                  className="cursor-pointer text-[13.5px] font-medium text-[var(--accent)] hover:underline"
                >
                  {isBackupMode ? '改用动态验证码' : '使用备份恢复码'}
                </button>

                <AuthTransitionLink
                  href="/login"
                  direction="backward"
                  className="text-[13.5px] text-[var(--ink-2)] hover:text-[var(--ink-1)]"
                >
                  返回登录
                </AuthTransitionLink>
              </div>
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-8">
              <button
                type="button"
                onClick={() => void animateView(() => setShowMethods(true), 'forward')}
                className="-ml-3.5 cursor-pointer rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                尝试其他方式
              </button>

              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={loading}
                className="h-10 min-w-[88px] px-6"
              >
                验证
              </Button>
            </div>
          </form>
        )}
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
