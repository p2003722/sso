'use client';

import { useState, useEffect, useRef, useCallback, useSyncExternalStore, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import SocialLoginButtons from './SocialLoginButtons';
import RelayLoginModal from './RelayLoginModal';
import WeChatSeamlessGuide from './WeChatSeamlessGuide';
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

type LoginTab = 'password' | 'email_code' | 'sms_code' | 'webauthn';

const subscribeNoop = () => () => {};
const getWebAuthnSupported = () =>
  typeof window !== 'undefined' &&
  'PublicKeyCredential' in window &&
  Boolean(navigator.credentials?.get);
const getServerWebAuthnSupported = () => false;

export default function LoginForm({ embedded = false }: { embedded?: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { refreshUser } = useAuth();
  const [activeTab, setActiveTab] = useState<LoginTab>('password');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [forceShowPasswordLogin, setForceShowPasswordLogin] = useState(false);

  const seamlessParam = searchParams.get('seamless');
  const modeParam = searchParams.get('mode');
  const isSeamlessMode =
    seamlessParam === 'wechat' ||
    seamlessParam === 'true' ||
    seamlessParam === '1' ||
    modeParam === 'wechat_seamless';

  const [activeProviders, setActiveProviders] = useState<string[]>([]);
  const [relayModalOpen, setRelayModalOpen] = useState(false);
  const [smsOtpTrigger, setSmsOtpTrigger] = useState(0);
  const passkeyAbortRef = useRef<AbortController | null>(null);
  const webAuthnSupported = useSyncExternalStore(
    subscribeNoop,
    getWebAuthnSupported,
    getServerWebAuthnSupported,
  );

  useEffect(() => {
    let active = true;
    const redirect = validateRedirect(searchParams.get('redirect') || searchParams.get('return_to'));
    fetch('/api/auth/me', { credentials: 'include' })
      .then((res) => {
        if (!active) return;
        if (res.ok) {
          refreshUser().then(() => {
            if (active) {
              navigateAfterAuth(router, redirect, { fromLogin: false });
            }
          });
        }
      })
      .catch(() => {});

    fetch('/api/social/providers', { credentials: 'include' })
      .then((res) => res.json())
      .then((data) => {
        if (active) {
          setActiveProviders(data.providers || []);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [router, searchParams, refreshUser]);

  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [countdown, setCountdown] = useState(0);

  const getRedirectUrl = useCallback(() => {
    return validateRedirect(searchParams.get('redirect') || searchParams.get('return_to'));
  }, [searchParams]);

  const { abort: abortWebOtp } = useWebOTP({
    active: activeTab === 'sms_code' && (!isSeamlessMode || forceShowPasswordLogin),
    triggerKey: smsOtpTrigger,
    onCode: (otpCode) => setCode(otpCode),
  });

  const submitPasskeyAssertion = useCallback(
    async (assertion: PublicKeyCredential, rpId?: string) => {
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

      const confirmRes = await fetch('/api/auth/passkey/login/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(assertionResponse),
        credentials: 'include',
      });

      const data = await confirmRes.json();
      if (!confirmRes.ok) {
        if (confirmRes.status === 404 && rpId && typeof window !== 'undefined' && 'PublicKeyCredential' in window) {
          const pkCtor = window.PublicKeyCredential as unknown as {
            signalUnknownCredential?: (opts: { rpId: string; credentialId: string }) => Promise<void>;
          };
          pkCtor
            .signalUnknownCredential?.({ rpId, credentialId: assertion.id })
            .catch(() => {});
        }
        if (confirmRes.status === 409 && data.error === 'account_pending_deletion') {
          const redirect = searchParams.get('redirect') || '';
          const redirectQuery = redirect ? `&redirect=${encodeURIComponent(redirect)}` : '';
          router.push(
            `/recover-account?user_id=${encodeURIComponent(data.user_id || '')}&username=${encodeURIComponent(data.username || '')}&temp_token=${encodeURIComponent(data.temp_token || '')}${redirectQuery}`,
          );
          return;
        }
        throw new Error(data.error || '验证免密登录凭证失败');
      }

      if (!data.app_auth_flow) {
        await refreshUser();
      }
      navigateAfterAuth(router, getRedirectUrl(), { fromLogin: true });
    },
    [getRedirectUrl, refreshUser, router, searchParams],
  );

  const submitPasskeyAssertionRef = useRef(submitPasskeyAssertion);
  useEffect(() => {
    submitPasskeyAssertionRef.current = submitPasskeyAssertion;
  }, [submitPasskeyAssertion]);

  // 在密码登录页挂载后立即静默启用 Passkey Conditional UI（自动填充下拉提示）
  useEffect(() => {
    if (!webAuthnSupported) return;
    if (activeTab !== 'password') return;
    if (isSeamlessMode && !forceShowPasswordLogin) return;

    const ac = new AbortController();
    passkeyAbortRef.current = ac;

    (async () => {
      try {
        const pkCtor = window.PublicKeyCredential as unknown as {
          getClientCapabilities?: () => Promise<{ conditionalGet?: boolean }>;
          isConditionalMediationAvailable?: () => Promise<boolean>;
        };
        let supported = false;
        if (typeof pkCtor.getClientCapabilities === 'function') {
          const caps = await pkCtor.getClientCapabilities();
          supported = caps?.conditionalGet === true;
        } else if (typeof pkCtor.isConditionalMediationAvailable === 'function') {
          supported = await pkCtor.isConditionalMediationAvailable();
        }
        if (!supported || ac.signal.aborted) return;

        const initRes = await fetch('/api/auth/passkey/login/init', {
          method: 'POST',
          credentials: 'include',
          signal: ac.signal,
        });
        if (!initRes.ok || ac.signal.aborted) return;
        const options = await initRes.json();
        if (ac.signal.aborted || !options?.publicKey) return;

        const rpId = typeof options.publicKey.rpId === 'string' ? options.publicKey.rpId : undefined;
        options.publicKey.challenge = base64UrlToBuffer(options.publicKey.challenge);
        if (options.publicKey.allowCredentials) {
          for (const cred of options.publicKey.allowCredentials) {
            cred.id = base64UrlToBuffer(cred.id);
          }
        }

        const assertion = (await navigator.credentials.get({
          publicKey: options.publicKey,
          mediation: 'conditional',
          signal: ac.signal,
        })) as PublicKeyCredential | null;

        if (!assertion || ac.signal.aborted) return;
        setError('');
        setLoading(true);
        try {
          await submitPasskeyAssertionRef.current(assertion, rpId);
        } catch (err: unknown) {
          devError('条件通行密钥登录失败:', err);
          setError(formatWebAuthnError(err));
        } finally {
          setLoading(false);
        }
      } catch {
        // 静默忽略中止、取消或不支持 Conditional UI 的异常，不干扰常规输入
      }
    })();

    return () => {
      ac.abort();
      if (passkeyAbortRef.current === ac) {
        passkeyAbortRef.current = null;
      }
    };
  }, [activeTab, isSeamlessMode, forceShowPasswordLogin, webAuthnSupported]);

  const handlePasskeyLogin = async () => {
    // 显式触发前先中止后台 Conditional UI 请求，防止 OperationError 并发冲突
    passkeyAbortRef.current?.abort();
    passkeyAbortRef.current = null;

    setError('');
    setLoading(true);
    try {
      const initRes = await fetch('/api/auth/passkey/login/init', {
        method: 'POST',
        credentials: 'include',
      });
      if (!initRes.ok) {
        const errData = await initRes.json();
        throw new Error(errData.error || '获取免密登录参数失败');
      }
      const options = await initRes.json();
      const rpId = typeof options.publicKey?.rpId === 'string' ? options.publicKey.rpId : undefined;

      options.publicKey.challenge = base64UrlToBuffer(options.publicKey.challenge);
      if (options.publicKey.allowCredentials) {
        for (const cred of options.publicKey.allowCredentials) {
          cred.id = base64UrlToBuffer(cred.id);
        }
      }

      const assertion = (await navigator.credentials.get({
        publicKey: options.publicKey,
      })) as PublicKeyCredential;

      if (!assertion) {
        throw new Error('未获取到登录凭证');
      }

      await submitPasskeyAssertion(assertion, rpId);
    } catch (err: unknown) {
      devError('免密登录失败:', err);
      setError(formatWebAuthnError(err));
    } finally {
      setLoading(false);
    }
  };

  const sendCode = async () => {
    try {
      const target = activeTab === 'email_code' ? email : phone;
      const type = activeTab === 'email_code' ? 'email_login' : 'sms_login';

      const res = await fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ target, type }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码发送失败，请重试');
      }

      if (activeTab === 'sms_code') {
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
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    abortWebOtp();
    setError('');
    setLoading(true);

    try {
      let endpoint = '/api/auth/login';
      const body: Record<string, string> = {};

      if (activeTab === 'password') {
        body.email = email;
        body.password = password;
      } else if (activeTab === 'email_code') {
        endpoint = '/api/auth/login/code';
        body.target = email;
        body.code = code;
        body.type = 'email_login';
      } else {
        endpoint = '/api/auth/login/code';
        body.target = phone;
        body.code = code;
        body.type = 'sms_login';
      }
      const redirectParam = searchParams.get('redirect') || searchParams.get('return_to') || '';
      if (redirectParam) {
        body.redirect = redirectParam;
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });

      const data = await res.json();

      if (!res.ok) {
        if (res.status === 409 && data.error === 'account_pending_deletion') {
          const redirect = searchParams.get('redirect') || '';
          const redirectQuery = redirect ? `&redirect=${encodeURIComponent(redirect)}` : '';
          router.push(
            `/recover-account?user_id=${encodeURIComponent(data.user_id || '')}&username=${encodeURIComponent(email || phone || '')}&temp_token=${encodeURIComponent(data.temp_token || '')}${redirectQuery}`,
          );
          return;
        }
        throw new Error(data.error || data.message || '登录失败');
      }

      if (data.requires_2fa) {
        router.push(`/2fa?user_id=${data.user_id}&temp_token=${data.temp_token}&redirect=${encodeURIComponent(getRedirectUrl())}`);
        return;
      }

      if (data.requires_2fa_setup) {
        router.push(`/2fa/setup?user_id=${data.user_id}&temp_token=${data.temp_token}&redirect=${encodeURIComponent(getRedirectUrl())}`);
        return;
      }

      if (!data.app_auth_flow) {
        await refreshUser();
      }
      navigateAfterAuth(router, getRedirectUrl(), { fromLogin: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="w-full min-w-0">
      {isSeamlessMode && !forceShowPasswordLogin ? (
        <WeChatSeamlessGuide
          redirectUrl={getRedirectUrl()}
          onSwitchToPasswordLogin={() => setForceShowPasswordLogin(true)}
        />
      ) : (
        <>
          {isSeamlessMode && (
            <div className="mb-4">
              <button
                type="button"
                onClick={() => setForceShowPasswordLogin(false)}
                className="inline-flex cursor-pointer items-center gap-1 text-[13px] font-medium text-[var(--accent)] hover:underline"
              >
                <Icon icon="lucide:arrow-left" width={14} height={14} />
                <span>返回微信无感登录</span>
              </button>
            </div>
          )}

          {activeTab !== 'password' && (
            <div className="mb-4">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('password');
                  setError('');
                  setCode('');
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full py-1 text-[13px] font-medium text-[var(--accent)] hover:underline"
              >
                <Icon icon="lucide:arrow-left" width={14} height={14} />
                <span>返回密码登录</span>
              </button>
              <p className="mt-1 text-[13px] text-[var(--ink-3)]">
                {activeTab === 'email_code'
                  ? '输入已绑定邮箱接收登录验证码'
                  : activeTab === 'sms_code'
                    ? '输入已绑定手机号接收短信验证码'
                    : '使用设备指纹、面容或安全密钥免密验证'}
              </p>
            </div>
          )}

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
            {activeTab === 'password' && (
              <>
                <Input
                  label="用户名 / 邮箱 / 手机号"
                  name="username"
                  type="text"
                  autoComplete="username webauthn"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  enterKeyHint="next"
                  placeholder="请输入用户名、邮箱地址或手机号"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="h-12 rounded-[10px]"
                  required
                />
                <Input
                  label="密码"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  enterKeyHint="done"
                  placeholder="请输入密码"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="h-12 rounded-[10px]"
                  required
                />
                <div className="-mt-1.5 flex items-center">
                  <Link
                    href="/forgot-password"
                    className="text-[13px] font-medium text-[var(--accent)] hover:underline"
                  >
                    忘记密码？
                  </Link>
                </div>
              </>
            )}

            {activeTab === 'email_code' && (
              <>
                <Input
                  label="邮箱"
                  name="email"
                  type="email"
                  autoComplete="email"
                  spellCheck={false}
                  enterKeyHint="next"
                  placeholder="请输入邮箱地址"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="h-12 rounded-[10px]"
                  required
                  autoFocus
                />
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <Input
                      label="验证码"
                      name="otp"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9]*"
                      maxLength={6}
                      enterKeyHint="done"
                      placeholder="请输入验证码"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      className="h-12 rounded-[10px]"
                      required
                    />
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={sendCode}
                    disabled={countdown > 0 || !email}
                    className="tnum h-12 shrink-0 rounded-[10px]"
                  >
                    {countdown > 0 ? `${countdown}s` : '获取验证码'}
                  </Button>
                </div>
              </>
            )}

            {activeTab === 'sms_code' && (
              <>
                <Input
                  label="手机号"
                  name="tel"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  enterKeyHint="next"
                  placeholder="请输入手机号"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="h-12 rounded-[10px]"
                  required
                  autoFocus
                />
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <Input
                      label="验证码"
                      name="otp"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9]*"
                      maxLength={6}
                      enterKeyHint="done"
                      placeholder="请输入验证码"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      className="h-12 rounded-[10px]"
                      required
                    />
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={sendCode}
                    disabled={countdown > 0 || !phone}
                    className="tnum h-12 shrink-0 rounded-[10px]"
                  >
                    {countdown > 0 ? `${countdown}s` : '获取验证码'}
                  </Button>
                </div>
              </>
            )}

            {activeTab === 'webauthn' && (
              <div className="my-2 flex flex-col items-center justify-center rounded-[var(--rad-lg)] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-6 py-8 text-center">
                <button
                  type="button"
                  onClick={handlePasskeyLogin}
                  disabled={loading}
                  aria-label="发起通行密钥验证"
                  className="mb-4 flex h-16 w-16 cursor-pointer items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--bg-sunken)] text-[var(--accent)] transition-colors duration-150 hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] disabled:pointer-events-none disabled:opacity-50"
                >
                  <Icon icon="lucide:key-round" width={28} height={28} />
                </button>
                <p className="text-[13.5px] font-medium text-[var(--ink-2)]">
                  正在准备通行密钥验证…
                </p>
                <button
                  type="button"
                  onClick={handlePasskeyLogin}
                  className="mt-2 cursor-pointer text-[13px] font-semibold text-[var(--accent)] underline underline-offset-4"
                >
                  点击此处重试
                </button>
              </div>
            )}

            {activeTab !== 'webauthn' && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                {!embedded ? (
                  <Link
                    href="/register"
                    className="-ml-3 rounded-full px-3 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
                  >
                    创建账号
                  </Link>
                ) : (
                  <span />
                )}

                <div className="flex flex-wrap items-center gap-2.5">
                  {activeTab === 'password' && webAuthnSupported && (
                    <button
                      type="button"
                      disabled={loading}
                      onClick={handlePasskeyLogin}
                      className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 text-[13.5px] font-medium text-[var(--ink-1)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Icon icon="lucide:fingerprint" width={16} height={16} />
                      <span>通行密钥</span>
                    </button>
                  )}

                  <Button
                    type="submit"
                    variant="primary"
                    size="md"
                    loading={loading}
                    className="h-10 px-7"
                  >
                    登录
                  </Button>
                </div>
              </div>
            )}
          </form>

          {/* 次级验证方式规整到底部细线区，文字左缘与表单严格共线 */}
          <div className="mt-6 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-t border-[var(--border-hairline)] pt-4 text-[12.5px] text-[var(--ink-3)]">
            <span className="mr-0.5">其他方式</span>
            {activeTab !== 'email_code' && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('email_code');
                  setError('');
                  setCode('');
                }}
                className="cursor-pointer text-[var(--ink-2)] transition-colors hover:text-[var(--accent)]"
              >
                邮箱验证码
              </button>
            )}
            {activeTab !== 'email_code' && activeTab !== 'sms_code' && (
              <span aria-hidden="true">·</span>
            )}
            {activeTab !== 'sms_code' && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('sms_code');
                  setError('');
                  setCode('');
                }}
                className="cursor-pointer text-[var(--ink-2)] transition-colors hover:text-[var(--accent)]"
              >
                短信验证码
              </button>
            )}
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => setRelayModalOpen(true)}
              className="cursor-pointer text-[var(--ink-2)] transition-colors hover:text-[var(--accent)]"
            >
              跨端接力
            </button>
          </div>

          {activeProviders.length > 0 && (
            <>
              <div className="my-5 flex items-center gap-3 text-[12px] text-[var(--ink-3)]">
                <div className="h-px flex-1 bg-[var(--border-hairline)]" />
                <span>或使用以下方式登录</span>
                <div className="h-px flex-1 bg-[var(--border-hairline)]" />
              </div>
              <SocialLoginButtons activeProviders={activeProviders} />
            </>
          )}

          <RelayLoginModal
            open={relayModalOpen}
            onClose={() => setRelayModalOpen(false)}
            activeProviders={activeProviders}
            redirectUrl={getRedirectUrl()}
          />
        </>
      )}
    </div>
  );
}
