'use client';

import { useState, useEffect, useRef, useCallback, Suspense, type FormEvent } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import M3TextField from '@/components/ui/M3TextField';
import Button from '@/components/ui/Button';
import MaskedContactChallenge from '@/components/auth/MaskedContactChallenge';
import type { EmailMaskParts, PhoneMaskParts } from '@/lib/masked-contact';
import {
  useAuthCard,
  waitMinTransition,
  delayMs,
} from '@/contexts/AuthCardContext';
import {
  validateRedirect,
  navigateAfterAuth,
  formatWebAuthnError,
  base64UrlToBuffer,
  bufferToBase64Url,
  buildLoginBackHref,
  devError,
  cn,
} from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { useWebOTP } from '@/hooks/useWebOTP';
import {
  AUTH_FLOW_KEYS,
  clearAuthTempFlow,
  loadAuthTempFlow,
  saveAuthTempFlow,
  stripSensitiveQueryParams,
} from '@/lib/auth-flow-storage';
import { buildPasskeyPromptUrl, shouldPromptPasskeyEnroll } from '@/lib/passkey-prompt';

type VerifyMethod = 'totp' | 'phone' | 'email';

interface AccountSummary {
  label: string;
  displayName: string;
  avatarUrl: string;
}

function TwoFactorForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { refreshUser } = useAuth();
  const { setBusy, claimNavigationBusy, setHeaderOverride, navigateWithTransition } = useAuthCard();

  const [flowState] = useState(() => {
    const urlToken = searchParams.get('temp_token') || '';
    const urlUserId = searchParams.get('user_id') || '';
    const urlRedirect = searchParams.get('redirect') || '';
    const urlAddAccount =
      searchParams.get('add_account') === '1' || searchParams.get('add_account') === 'true';

    if (urlToken) {
      saveAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR, {
        user_id: urlUserId,
        temp_token: urlToken,
        redirect: urlRedirect,
        add_account: urlAddAccount ? '1' : undefined,
      });
      return {
        userId: urlUserId,
        tempToken: urlToken,
        rawRedirect: urlRedirect,
        isAddAccount: urlAddAccount,
      };
    }

    const stored = loadAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR);
    return {
      userId: urlUserId || stored?.user_id || '',
      tempToken: stored?.temp_token || '',
      rawRedirect: urlRedirect || stored?.redirect || '',
      isAddAccount: urlAddAccount || stored?.add_account === '1',
    };
  });

  const { userId, tempToken, rawRedirect, isAddAccount } = flowState;
  const loginBackHref = buildLoginBackHref({ redirect: rawRedirect, addAccount: isAddAccount });
  const redirectUrl = validateRedirect(rawRedirect);

  useEffect(() => {
    stripSensitiveQueryParams(['temp_token', 'user_id']);
  }, []);

  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(() => (!userId || !tempToken ? '缺少认证参数，请返回登录' : ''));
  const [isBackupMode, setIsBackupMode] = useState(false);
  // 默认进入 Google 式「选择您想要使用的登录方式：」清单页
  const [showMethods, setShowMethods] = useState(true);
  const [methodsLoaded, setMethodsLoaded] = useState(false);
  const [direction, setDirection] = useState<'forward' | 'backward'>('forward');
  const [exiting, setExiting] = useState(false);

  const [availableMethods, setAvailableMethods] = useState<string[]>([]);
  const [selectedMethod, setSelectedMethod] = useState<VerifyMethod>('email');
  const [maskedPhone, setMaskedPhone] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [phoneMask, setPhoneMask] = useState<PhoneMaskParts | null>(null);
  const [emailMask, setEmailMask] = useState<EmailMaskParts | null>(null);
  const [contactChallengeStep, setContactChallengeStep] = useState<'complete' | 'otp'>('complete');
  const [challengeTarget, setChallengeTarget] = useState('');
  const [challengeReady, setChallengeReady] = useState(false);
  const [verifiedTarget, setVerifiedTarget] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [hasPasskey, setHasPasskey] = useState(false);
  const [hasBackupCodes, setHasBackupCodes] = useState(false);
  const [accountInfo, setAccountInfo] = useState<AccountSummary>({
    label: '',
    displayName: '',
    avatarUrl: '',
  });
  const [smsOtpTrigger, setSmsOtpTrigger] = useState(0);

  const codeRef = useRef<HTMLInputElement>(null);

  const { abort: abortWebOtp } = useWebOTP({
    active: selectedMethod === 'phone' && !isBackupMode && !showMethods && contactChallengeStep === 'otp',
    triggerKey: smsOtpTrigger,
    onCode: (otpCode) => setCode(otpCode.replace(/\D/g, '').slice(0, 6)),
  });

  useEffect(() => {
    if (!userId || !tempToken) {
      return;
    }

    // 首帧声明接管从登录页延续过来的进度条，避免加载方式列表前闪断
    claimNavigationBusy();
    let active = true;

    fetch(
      `/api/auth/2fa/methods?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}`,
      { credentials: 'include' },
    )
      .then((res) => {
        if (!res.ok) throw new Error('获取两步验证方式失败');
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        const methods = (data.methods || []) as string[];
        setAvailableMethods(methods);
        setMaskedPhone(data.masked_phone || '');
        setMaskedEmail(data.masked_email || '');
        setPhoneMask(data.phone_mask || null);
        setEmailMask(data.email_mask || null);
        setHasPasskey(Boolean(data.has_passkey));
        setHasBackupCodes(Boolean(data.has_backup_codes));
        setAccountInfo({
          label: typeof data.account_label === 'string' ? data.account_label : '',
          displayName: typeof data.display_name === 'string' ? data.display_name : '',
          avatarUrl: typeof data.avatar_url === 'string' ? data.avatar_url : '',
        });
        if (methods.length > 0) {
          setSelectedMethod(methods[0] as VerifyMethod);
        }
        setMethodsLoaded(true);
        setBusy(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : '获取两步验证配置失败，请刷新页面');
        setMethodsLoaded(true);
        setBusy(false);
      });

    return () => {
      active = false;
    };
  }, [claimNavigationBusy, setBusy, tempToken, userId]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    if (countdown > 0) {
      timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [countdown]);

  useEffect(() => {
    if (!methodsLoaded && !error) return;

    const accountChip = accountInfo.label
      ? {
          label: accountInfo.label,
          name: accountInfo.displayName || accountInfo.label,
          avatarUrl: accountInfo.avatarUrl,
          onClick: () => {
            clearAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR);
            void navigateWithTransition(loginBackHref, 'backward', 900);
          },
        }
      : null;

    if (showMethods) {
      setHeaderOverride({
        title: '两步验证',
        subtitle: '为了保护您的账号安全，SSO 希望确认是您本人在尝试登录',
        accountChip,
      });
    } else if (isBackupMode) {
      setHeaderOverride({
        title: '两步验证',
        subtitle: '请输入预先保存的 8 位一次性备份恢复码',
        accountChip,
      });
    } else if (selectedMethod !== 'totp' && contactChallengeStep === 'complete') {
      setHeaderOverride({
        title: '两步验证',
        subtitle:
          selectedMethod === 'phone'
            ? '请补全已绑定的手机号码以获取短信验证码'
            : '请补全已绑定的邮箱地址以获取邮件验证码',
        accountChip,
      });
    } else {
      setHeaderOverride({
        title: '两步验证',
        subtitle:
          selectedMethod === 'totp'
            ? '请输入身份验证器应用中的 6 位动态验证码'
            : selectedMethod === 'phone'
              ? `验证码已发送至已绑定手机号 ${maskedPhone}`
              : `验证码已发送至已绑定邮箱 ${maskedEmail}`,
        accountChip,
      });
    }
  }, [
    accountInfo.avatarUrl,
    accountInfo.displayName,
    accountInfo.label,
    contactChallengeStep,
    error,
    isBackupMode,
    loginBackHref,
    maskedEmail,
    maskedPhone,
    methodsLoaded,
    navigateWithTransition,
    selectedMethod,
    setHeaderOverride,
    showMethods,
  ]);

  const animateView = async (fn: () => void, dir: 'forward' | 'backward' = 'forward') => {
    setError('');
    setBusy(true);
    await delayMs(900);
    setDirection(dir);
    setExiting(true);
    await delayMs(180);
    fn();
    setExiting(false);
    setBusy(false);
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
          `/api/auth/2fa/passkey/confirm?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}${rawRedirect ? `&redirect=${encodeURIComponent(rawRedirect)}` : ''}`,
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

      clearAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR);
      if (!data.app_auth_flow) {
        await refreshUser();
      }
      navigateAfterAuth(router, redirectUrl, { fromLogin: true });
    } catch (err: unknown) {
      devError('通行密钥两步验证失败:', err);
      setError(formatWebAuthnError(err));
      setBusy(false);
    } finally {
      setLoading(false);
    }
  };

  const handleChallengeStateChange = useCallback((fullTarget: string, isComplete: boolean) => {
    setChallengeTarget(fullTarget);
    setChallengeReady(isComplete);
  }, []);

  const handleSendCode = async (targetOverride?: string, advanceToOtp = false) => {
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
    try {
      const reqPromise = fetch('/api/auth/2fa/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: userId,
          temp_token: tempToken,
          method: selectedMethod,
          target,
        }),
      });
      const res = advanceToOtp ? await waitMinTransition(reqPromise, 900) : await reqPromise;
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '验证码发送失败，请重试');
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
      setError(err instanceof Error ? err.message : '验证码发送失败，请重试');
      if (advanceToOtp) {
        setBusy(false);
      }
    } finally {
      setSendingCode(false);
    }
  };

  const codeLengthLimit = isBackupMode ? 8 : 6;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isBackupMode && selectedMethod !== 'totp' && contactChallengeStep === 'complete') {
      void handleSendCode(challengeTarget, true);
      return;
    }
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
            ...(rawRedirect ? { redirect: rawRedirect } : {}),
          }),
        }),
        2000,
      );

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || '验证失败');

      clearAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR);
      if (!data.app_auth_flow) {
        const authedUser = await refreshUser();
        if (shouldPromptPasskeyEnroll(authedUser)) {
          router.replace(buildPasskeyPromptUrl(redirectUrl));
          return;
        }
      }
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

  if (!methodsLoaded && !error) {
    return <div className="flex-1" />;
  }

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col">
      <div
        key={
          showMethods
            ? 'methods'
            : `${selectedMethod}-${isBackupMode ? 'backup' : contactChallengeStep}`
        }
        className={cn('flex flex-1 flex-col', stepAnimClass)}
      >
        {showMethods ? (
          <div className="flex flex-1 flex-col">
            <p className="mb-2 text-[16px] font-normal leading-[1.5] text-[var(--ink-1)]">
              选择您想要使用的登录方式：
            </p>

            {error && (
              <p
                role="alert"
                className="mb-3 flex items-center gap-1.5 text-[12.5px] text-[var(--err)]"
              >
                <Icon
                  icon="lucide:alert-circle"
                  width={14}
                  height={14}
                  className="shrink-0"
                  aria-hidden="true"
                />
                <span>{error}</span>
              </p>
            )}

            <div className="divide-y divide-[var(--border-hairline)] border-b border-[var(--border-hairline)]">
              {hasPasskey && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handlePasskey2FA()}
                  className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75 disabled:pointer-events-none disabled:opacity-50"
                >
                  <Icon
                    icon="lucide:key-round"
                    width={20}
                    height={20}
                    className="mt-0.5 shrink-0 text-[var(--accent)]"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">
                      使用您的通行密钥
                    </div>
                    <div className="mt-1 text-[13px] leading-[1.45] text-[var(--ink-2)]">
                      通过设备指纹、面容或安全密钥完成验证
                    </div>
                  </div>
                </button>
              )}

              {availableMethods.includes('totp') && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() =>
                    void animateView(() => {
                      setIsBackupMode(false);
                      setSelectedMethod('totp');
                      setContactChallengeStep('otp');
                      setCode('');
                      setShowMethods(false);
                    })
                  }
                  className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75 disabled:pointer-events-none disabled:opacity-50"
                >
                  <Icon
                    icon="lucide:qr-code"
                    width={20}
                    height={20}
                    className="mt-0.5 shrink-0 text-[var(--accent)]"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">
                      从身份验证器应用获取验证码
                    </div>
                    <div className="mt-1 text-[13px] leading-[1.45] text-[var(--ink-2)]">
                      输入身份验证器应用显示的 6 位动态验证码
                    </div>
                  </div>
                </button>
              )}

              {availableMethods.includes('phone') && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() =>
                    void animateView(() => {
                      setIsBackupMode(false);
                      setSelectedMethod('phone');
                      setContactChallengeStep('complete');
                      setVerifiedTarget('');
                      setCode('');
                      setShowMethods(false);
                    })
                  }
                  className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75 disabled:pointer-events-none disabled:opacity-50"
                >
                  <Icon
                    icon="lucide:message-square"
                    width={20}
                    height={20}
                    className="mt-0.5 shrink-0 text-[var(--accent)]"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">
                      通过 {maskedPhone} 接收验证码
                    </div>
                    <div className="mt-1 text-[13px] leading-[1.45] text-[var(--ink-2)]">
                      用于进行两步验证的手机号码
                    </div>
                  </div>
                </button>
              )}

              {availableMethods.includes('email') && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() =>
                    void animateView(() => {
                      setIsBackupMode(false);
                      setSelectedMethod('email');
                      setContactChallengeStep('complete');
                      setVerifiedTarget('');
                      setCode('');
                      setShowMethods(false);
                    })
                  }
                  className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75 disabled:pointer-events-none disabled:opacity-50"
                >
                  <Icon
                    icon="lucide:mail"
                    width={20}
                    height={20}
                    className="mt-0.5 shrink-0 text-[var(--accent)]"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">
                      通过 {maskedEmail} 接收验证码
                    </div>
                    <div className="mt-1 text-[13px] leading-[1.45] text-[var(--ink-2)]">
                      用于进行两步验证的电子邮箱
                    </div>
                  </div>
                </button>
              )}

              {hasBackupCodes && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() =>
                    void animateView(() => {
                      setIsBackupMode(true);
                      setContactChallengeStep('otp');
                      setCode('');
                      setShowMethods(false);
                    })
                  }
                  className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75 disabled:pointer-events-none disabled:opacity-50"
                >
                  <Icon
                    icon="lucide:lock"
                    width={20}
                    height={20}
                    className="mt-0.5 shrink-0 text-[var(--accent)]"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">
                      使用一次性备份恢复码
                    </div>
                    <div className="mt-1 text-[13px] leading-[1.45] text-[var(--ink-2)]">
                      输入预先保存的 8 位一次性恢复码
                    </div>
                  </div>
                </button>
              )}

              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  clearAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR);
                  void navigateWithTransition(loginBackHref, 'backward', 900);
                }}
                className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75 disabled:pointer-events-none disabled:opacity-50"
              >
                <Icon
                  icon="lucide:circle-help"
                  width={20}
                  height={20}
                  className="mt-0.5 shrink-0 text-[var(--accent)]"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">
                    返回登录或切换其他账号
                  </div>
                </div>
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="flex flex-1 flex-col justify-between">
            <div>
              {hasPasskey && (
                <div className="mb-5 flex items-start gap-3 rounded-[12px] bg-[var(--accent-soft)] px-4 py-3.5 text-[14px] leading-[1.45] text-[var(--ink-1)]">
                  <span
                    aria-hidden="true"
                    className="mt-0.5 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-sans text-[11.5px] font-bold leading-none text-[var(--on-ink-btn)]"
                  >
                    i
                  </span>
                  <span>不妨选择“试试其他方式”，改用通行密钥更轻松更安全地完成验证</span>
                </div>
              )}

              {!isBackupMode && selectedMethod !== 'totp' && contactChallengeStep === 'complete' ? (
                <MaskedContactChallenge
                  key={`${selectedMethod}-${userId}`}
                  mode={selectedMethod === 'phone' ? 'phone' : 'email'}
                  emailMask={emailMask}
                  maskedEmail={maskedEmail}
                  phoneMask={phoneMask}
                  maskedPhone={maskedPhone}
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
                        onClick={() => void handleSendCode(verifiedTarget, false)}
                        disabled={countdown > 0 || sendingCode}
                        className="tnum h-14 min-w-[100px] shrink-0 rounded-[4px]"
                      >
                        {sendingCode ? '发送中…' : countdown > 0 ? `${countdown}s` : '重新获取'}
                      </Button>
                    )}
                  </div>

                  {!isBackupMode && selectedMethod !== 'totp' && (
                    <div className="mt-3">
                      <button
                        type="button"
                        onClick={() =>
                          void animateView(() => setContactChallengeStep('complete'), 'backward')
                        }
                        className="g-inline-link text-[13px]"
                      >
                        返回重新核对{selectedMethod === 'phone' ? '手机号' : '邮箱'}
                      </button>
                    </div>
                  )}
                </>
              )}

              {hasBackupCodes && (selectedMethod === 'totp' || isBackupMode) && (
                <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
                  <button
                    type="button"
                    onClick={() =>
                      void animateView(() => {
                        setIsBackupMode((v) => !v);
                        setCode('');
                      })
                    }
                    className="g-inline-link text-[14px]"
                  >
                    {isBackupMode ? '改用动态验证码' : '使用备份恢复码'}
                  </button>
                </div>
              )}
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-end gap-3 pt-8">
              <button
                type="button"
                onClick={() => void animateView(() => setShowMethods(true), 'backward')}
                className="inline-flex h-10 cursor-pointer items-center rounded-full px-4 text-[14px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                试试其他方式
              </button>

              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={
                  loading ||
                  sendingCode ||
                  (!isBackupMode &&
                    selectedMethod !== 'totp' &&
                    contactChallengeStep === 'complete' &&
                    !challengeReady)
                }
                className="h-10 min-w-[104px] px-6"
              >
                {!isBackupMode &&
                selectedMethod !== 'totp' &&
                contactChallengeStep === 'complete'
                  ? '获取验证码'
                  : '下一步'}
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
    <Suspense fallback={null}>
      <TwoFactorForm />
    </Suspense>
  );
}
