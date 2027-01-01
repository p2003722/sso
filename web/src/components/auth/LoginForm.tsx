'use client';

import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import M3TextField from '@/components/ui/M3TextField';
import Button from '@/components/ui/Button';
import RelayLoginStep, { createRelaySession, type RelayState } from './RelayLoginStep';
import WeChatSeamlessGuide from './WeChatSeamlessGuide';
import MaskedContactChallenge from './MaskedContactChallenge';
import TurnstileWidget, { type TurnstileWidgetHandle } from './TurnstileWidget';
import { useCaptchaConfig } from '@/lib/captcha-config';
import type { EmailMaskParts, PhoneMaskParts } from '@/lib/masked-contact';
import { filterActiveSocialProviders } from '@/lib/social-providers';
import { AUTH_FLOW_KEYS, saveAuthTempFlow } from '@/lib/auth-flow-storage';
import { useAuthCard, waitMinTransition, delayMs, AuthTransitionLink } from '@/contexts/AuthCardContext';
import { useBranding } from '@/contexts/BrandingContext';
import { cn } from '@/lib/utils';
import {
  validateRedirect,
  navigateAfterAuth,
  formatWebAuthnError,
  base64UrlToBuffer,
  bufferToBase64Url,
  sanitizeAuthErrorParam,
  buildAuthQuerySuffix,
  devError,
} from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { useWebOTP } from '@/hooks/useWebOTP';
import { buildPasskeyPromptUrl, shouldPromptPasskeyEnroll } from '@/lib/passkey-prompt';

type LoginStep = 'identifier' | 'passkey' | 'password' | 'methods' | 'email_code' | 'sms_code' | 'relay';
type StepDirection = 'forward' | 'backward';

interface IdentifiedAccount {
  identifier: string;
  display_label: string;
  display_name: string;
  avatar_url: string;
  has_passkey: boolean;
  has_password: boolean;
  has_email: boolean;
  has_phone: boolean;
  masked_email: string;
  masked_phone: string;
  email_mask?: EmailMaskParts | null;
  phone_mask?: PhoneMaskParts | null;
}

const subscribeNoop = () => () => {};
const getWebAuthnSupported = () =>
  typeof window !== 'undefined' &&
  'PublicKeyCredential' in window &&
  Boolean(navigator.credentials?.get);
const getServerWebAuthnSupported = () => false;

const buildForgotPasswordHref = (
  account?: string,
  rawRedirect?: string,
  addAccount?: boolean,
) => {
  const query = buildAuthQuerySuffix({
    redirect: rawRedirect,
    addAccount,
    extra: { account: account?.trim() || undefined },
  });
  return query ? `/forgot-password?${query}` : '/forgot-password';
};

const buildSocialLoginHref = (rawRedirect?: string, addAccount?: boolean) => {
  const query = buildAuthQuerySuffix({
    redirect: rawRedirect,
    addAccount,
  });
  return query ? `/social-login?${query}` : '/social-login';
};

/**
 * Google Identifier-First 两步分步登录表单：
 * - 第一屏仅输入账号（用户名 / 邮箱 / 手机号），调用 POST /api/auth/identify 探测存在性与 Passkey 状态
 * - 切步时联动 AuthCardContext 展示顶部 4px 双段渐变蓝流光进度条 + 白幕（保底 2000ms），并以双阶段退场/飞入切换
 * - 完整保留 Passkey Conditional UI、微信无感、跨端接力、第三方登录、2FA 与短信 WebOTP
 */
export default function LoginForm({ embedded = false }: { embedded?: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, refreshUser } = useAuth();
  const { needs_setup } = useBranding();
  const { setBusy, setHeaderOverride, navigateWithTransition } = useAuthCard();
  const captcha = useCaptchaConfig();
  const loginTurnstileRef = useRef<TurnstileWidgetHandle>(null);
  const codeTurnstileRef = useRef<TurnstileWidgetHandle>(null);
  const [loginCaptchaRequired, setLoginCaptchaRequired] = useState(false);
  const [loginTurnstileToken, setLoginTurnstileToken] = useState('');
  const [codeTurnstileToken, setCodeTurnstileToken] = useState('');

  const [step, setStep] = useState<LoginStep>('identifier');
  const [direction, setDirection] = useState<StepDirection>('forward');
  const [exiting, setExiting] = useState(false);
  const [prevVerifyStep, setPrevVerifyStep] = useState<'passkey' | 'password' | 'email_code' | 'sms_code'>('password');
  const [relayReturnStep, setRelayReturnStep] = useState<'identifier' | 'methods'>('identifier');
  const [identified, setIdentified] = useState<IdentifiedAccount | null>(null);

  const [identifierInput, setIdentifierInput] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState('');
  const [countdown, setCountdown] = useState(0);

  const [loading, setLoading] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [error, setError] = useState(() => sanitizeAuthErrorParam(searchParams.get('error')));
  const [codeFieldErrors, setCodeFieldErrors] = useState<{ otp?: string }>({});
  const [contactChallengeStep, setContactChallengeStep] = useState<'complete' | 'otp'>('complete');
  const [challengeTarget, setChallengeTarget] = useState('');
  const [challengeReady, setChallengeReady] = useState(false);
  const [verifiedContactTarget, setVerifiedContactTarget] = useState('');
  const [contactChallengeError, setContactChallengeError] = useState('');
  const [passkeyStatus, setPasskeyStatus] = useState<'idle' | 'verifying' | 'failed'>('idle');
  const [forceShowPasswordLogin, setForceShowPasswordLogin] = useState(false);

  const identifierRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const otpRef = useRef<HTMLInputElement>(null);

  const seamlessParam = searchParams.get('seamless');
  const modeParam = searchParams.get('mode');
  const rawRedirectParam = searchParams.get('redirect') || searchParams.get('return_to') || '';
  const isAddAccount = searchParams.get('add_account') === '1' || searchParams.get('add_account') === 'true';
  const isSeamlessMode =
    seamlessParam === 'wechat' ||
    seamlessParam === 'true' ||
    seamlessParam === '1' ||
    modeParam === 'wechat_seamless';

  const [activeProviders, setActiveProviders] = useState<string[]>([]);
  const [initialRelayData, setInitialRelayData] = useState<RelayState | null>(null);
  const [initialRelayProvider, setInitialRelayProvider] = useState('any');
  const [smsOtpTrigger, setSmsOtpTrigger] = useState(0);
  const passkeyAbortRef = useRef<AbortController | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const sendingCodeRef = useRef(false);
  const stepTransitionRef = useRef(false);

  const clearCountdownTimer = useCallback(() => {
    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearCountdownTimer();
    };
  }, [clearCountdownTimer]);

  const webAuthnSupported = useSyncExternalStore(
    subscribeNoop,
    getWebAuthnSupported,
    getServerWebAuthnSupported,
  );

  const getRedirectUrl = useCallback(() => {
    return validateRedirect(searchParams.get('redirect') || searchParams.get('return_to'));
  }, [searchParams]);

  const { abort: abortWebOtp } = useWebOTP({
    active:
      step === 'sms_code' &&
      contactChallengeStep === 'otp' &&
      (!isSeamlessMode || forceShowPasswordLogin),
    triggerKey: smsOtpTrigger,
    onCode: (otpCode) => setCode(otpCode),
  });

  // 初始化登录态检查与第三方渠道列表（add_account=1 模式下允许已登录用户继续添加其他账号）
  useEffect(() => {
    let active = true;
    const redirect = validateRedirect(searchParams.get('redirect') || searchParams.get('return_to'));
    if (!isAddAccount) {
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
    }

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
  }, [router, searchParams, refreshUser, isAddAccount]);

  const handleSwitchAccount = useCallback(async () => {
    passkeyAbortRef.current?.abort();
    passkeyAbortRef.current = null;
    setError('');
    setCodeFieldErrors({});
    setContactChallengeStep('complete');
    setChallengeTarget('');
    setChallengeReady(false);
    setVerifiedContactTarget('');
    setContactChallengeError('');
    setPassword('');
    setShowPassword(false);
    setCode('');
    setPasskeyStatus('idle');
    setInitialRelayData(null);
    setLoginCaptchaRequired(false);
    setLoginTurnstileToken('');
    setCodeTurnstileToken('');
    setBusy(true);
    await delayMs(1600);
    // 保持 busy=true，在白幕下顺滑退场，切屏同一帧再触发进度条 250ms 淡出
    setDirection('backward');
    setExiting(true);
    await delayMs(180);
    setStep('identifier');
    setExiting(false);
    setBusy(false);
  }, [setBusy]);

  // 同步认证卡片左栏标题、副文案与账号切换药丸
  useEffect(() => {
    if (embedded) return;
    if (isSeamlessMode && !forceShowPasswordLogin) {
      setHeaderOverride(null);
      return;
    }

    if (step === 'relay') {
      const chip =
        relayReturnStep === 'methods' && identified
          ? {
              label: identified.display_label || identified.identifier,
              avatarUrl: identified.avatar_url,
              name: identified.display_name || identified.display_label || identified.identifier,
              onClick: () => void handleSwitchAccount(),
            }
          : null;
      setHeaderOverride({
        title: '跨端接力登录',
        subtitle: '使用手机或另一台已登录设备扫码、打开链接并确认，当前页面将自动登录',
        accountChip: chip,
      });
      return;
    }

    if (step === 'identifier' || !identified) {
      if (isAddAccount) {
        setHeaderOverride({
          title: '添加账号',
          subtitle: '登录另一个 SSO 账号，可随时在右上角切换',
        });
      } else {
        setHeaderOverride(null);
      }
      return;
    }

    const chip = {
      label: identified.display_label || identified.identifier,
      avatarUrl: identified.avatar_url,
      name: identified.display_name || identified.display_label || identified.identifier,
      onClick: () => void handleSwitchAccount(),
    };

    if (step === 'passkey') {
      setHeaderOverride({
        title: identified.display_name || '验证身份',
        subtitle: '为了确保您的账号安全，系统希望确认是您本人在操作',
        accountChip: chip,
      });
    } else if (step === 'methods') {
      setHeaderOverride({
        title: '验证身份',
        subtitle: '选择一种方式确认是您本人在操作',
        accountChip: chip,
      });
    } else if (step === 'email_code' || step === 'sms_code') {
      if (contactChallengeStep === 'complete') {
        setHeaderOverride({
          title: '验证身份',
          subtitle:
            step === 'email_code'
              ? '请补全已绑定的邮箱地址以获取验证码'
              : '请补全已绑定的手机号码以获取短信验证码',
          accountChip: chip,
        });
      } else {
        setHeaderOverride({
          title: '输入验证码',
          subtitle: `验证码已发送至 ${
            step === 'email_code'
              ? identified.masked_email || '已绑定邮箱'
              : identified.masked_phone || '已绑定手机号'
          }`,
          accountChip: chip,
        });
      }
    } else {
      setHeaderOverride({
        title: identified.display_name || '欢迎',
        subtitle: undefined,
        accountChip: chip,
      });
    }
  }, [
    contactChallengeStep,
    embedded,
    forceShowPasswordLogin,
    handleSwitchAccount,
    identified,
    isAddAccount,
    isSeamlessMode,
    relayReturnStep,
    setHeaderOverride,
    step,
  ]);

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
          if (data.temp_token) {
            saveAuthTempFlow(AUTH_FLOW_KEYS.RECOVER_ACCOUNT, {
              user_id: data.user_id || '',
              username: data.username || '',
              temp_token: data.temp_token,
              redirect: rawRedirectParam,
              add_account: isAddAccount ? '1' : undefined,
            });
          }
          const query = buildAuthQuerySuffix({
            redirect: rawRedirectParam,
            addAccount: isAddAccount,
            extra: {
              user_id: data.user_id || '',
              username: data.username || '',
            },
          });
          router.push(`/recover-account?${query}`);
          return;
        }
        throw new Error(data.error || '验证免密登录凭证失败');
      }

      if (!data.app_auth_flow) {
        await refreshUser();
      }
      navigateAfterAuth(router, getRedirectUrl(), { fromLogin: true });
    },
    [getRedirectUrl, isAddAccount, rawRedirectParam, refreshUser, router],
  );

  const submitPasskeyAssertionRef = useRef(submitPasskeyAssertion);
  useEffect(() => {
    submitPasskeyAssertionRef.current = submitPasskeyAssertion;
  }, [submitPasskeyAssertion]);

  // 在第一屏挂载后静默启用 Passkey Conditional UI（自动填充下拉提示）
  useEffect(() => {
    if (!webAuthnSupported) return;
    if (step !== 'identifier') return;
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
        setBusy(true);
        try {
          await submitPasskeyAssertionRef.current(assertion, rpId);
        } catch (err: unknown) {
          devError('条件通行密钥登录失败:', err);
          setError(formatWebAuthnError(err));
          setBusy(false);
        } finally {
          setLoading(false);
        }
      } catch {
        // 静默忽略中止、取消或不支持 Conditional UI 的异常
      }
    })();

    return () => {
      ac.abort();
      if (passkeyAbortRef.current === ac) {
        passkeyAbortRef.current = null;
      }
    };
  }, [step, isSeamlessMode, forceShowPasswordLogin, webAuthnSupported, setBusy]);

  const handlePasskeyLogin = useCallback(
    async (opts?: { fromAuto?: boolean }) => {
      // 显式触发前先中止后台 Conditional UI 请求，防止 OperationError 并发冲突
      passkeyAbortRef.current?.abort();
      passkeyAbortRef.current = null;

      setError('');
      setPasskeyStatus('verifying');
      setLoading(true);
      if (!opts?.fromAuto) {
        setBusy(true);
      }
      try {
        const targetIdentifier = (
          identified?.identifier ||
          identifierInput.trim() ||
          ''
        ).trim();
        const initRes = await fetch('/api/auth/passkey/login/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: targetIdentifier ? JSON.stringify({ identifier: targetIdentifier }) : undefined,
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
        setPasskeyStatus('failed');
        setError(formatWebAuthnError(err));
        setBusy(false);
      } finally {
        setLoading(false);
      }
    },
    [identified, identifierInput, setBusy, submitPasskeyAssertion],
  );

  // 带顶部双层进度条与无闪断双阶段退场/飞入的切步函数（带并发互斥锁）
  const transitionToStep = useCallback(
    async (nextStep: LoginStep, nextDirection: StepDirection, ms = 1600) => {
      if (stepTransitionRef.current) return;
      stepTransitionRef.current = true;
      try {
        clearCountdownTimer();
        setCountdown(0);
        setError('');
        setCodeFieldErrors({});
        setShowPassword(false);
        setBusy(true);
        await delayMs(ms);
        setDirection(nextDirection);
        setExiting(true);
        await delayMs(180);
        setStep(nextStep);
        setExiting(false);
        setBusy(false);
        if (nextStep === 'passkey') {
          void handlePasskeyLogin({ fromAuto: true });
        }
      } finally {
        stepTransitionRef.current = false;
      }
    },
    [clearCountdownTimer, handlePasskeyLogin, setBusy],
  );

  // 点击跨端接力：先触发卡片顶部流光进度条并并发预创建会话，再水平飞入内嵌卡片步骤
  const openRelayStep = useCallback(
    async (fromStep: 'identifier' | 'methods') => {
      passkeyAbortRef.current?.abort();
      passkeyAbortRef.current = null;
      setRelayReturnStep(fromStep);
      setError('');
      setCodeFieldErrors({});
      setShowPassword(false);
      setBusy(true);

      const hasWechat =
        activeProviders.includes('wechat_mp') || activeProviders.includes('wechat');
      const defProvider = hasWechat ? 'wechat' : 'any';

      const created = await waitMinTransition(
        createRelaySession(defProvider).catch(() => null),
        1400,
      );

      setInitialRelayProvider(defProvider);
      setInitialRelayData(created);
      setDirection('forward');
      setExiting(true);
      await delayMs(180);
      setStep('relay');
      setExiting(false);
      setBusy(false);
    },
    [activeProviders, setBusy],
  );

  // Step 1 提交：探测账号存在性与验证方式
  const handleIdentifySubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = identifierInput.trim();
    if (!trimmed) {
      setError('请输入用户名、邮箱或手机号');
      identifierRef.current?.focus();
      return;
    }

    setError('');
    setLoading(true);
    setBusy(true);
    try {
      const res = await waitMinTransition(
        fetch('/api/auth/identify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ identifier: trimmed }),
        }),
        1800,
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '查询账号失败，请重试');
      }
      if (!data.exists) {
        setError('找不到您的 SSO 账号');
        setBusy(false);
        requestAnimationFrame(() => identifierRef.current?.focus());
        return;
      }

      const acc = data as IdentifiedAccount & { captcha_required?: boolean };
      setIdentified(acc);
      setLoginCaptchaRequired(Boolean(acc.captcha_required));
      setPassword('');
      setCode('');

      // 保持 busy=true 在白幕下退场，避免旧屏先闪亮回 100% 再飞走
      setDirection('forward');
      setExiting(true);
      await delayMs(180);
      if (acc.has_passkey && webAuthnSupported) {
        setPrevVerifyStep('passkey');
        setStep('passkey');
        setExiting(false);
        setBusy(false);
        void handlePasskeyLogin({ fromAuto: true });
      } else if (acc.has_password !== false) {
        setPrevVerifyStep('password');
        setStep('password');
        setExiting(false);
        setBusy(false);
      } else {
        setPrevVerifyStep('password');
        setStep('methods');
        setExiting(false);
        setBusy(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '查询账号失败，请重试');
      setBusy(false);
      requestAnimationFrame(() => identifierRef.current?.focus());
    } finally {
      setLoading(false);
    }
  };

  const handleChallengeStateChange = useCallback((fullTarget: string, isComplete: boolean) => {
    setChallengeTarget(fullTarget);
    setChallengeReady(isComplete);
  }, []);

  const switchChallengeSubStep = useCallback(async (nextSub: 'complete' | 'otp') => {
    setError('');
    setCodeFieldErrors({});
    setContactChallengeError('');
    setDirection(nextSub === 'otp' ? 'forward' : 'backward');
    setExiting(true);
    await delayMs(180);
    setContactChallengeStep(nextSub);
    setExiting(false);
  }, []);

  const sendCode = async (targetOverride?: string, advanceToOtp = false) => {
    if (sendingCodeRef.current) return;
    setError('');
    setCodeFieldErrors({});
    setContactChallengeError('');

    const target = (targetOverride ?? (advanceToOtp ? challengeTarget : verifiedContactTarget)).trim();
    if (advanceToOtp && (!challengeReady || !target)) {
      setContactChallengeError(
        step === 'email_code' ? '请先补全完整的邮箱地址' : '请先补全完整的手机号码',
      );
      return;
    }
    if (!target) {
      setError('请返回重新核对绑定信息后再获取验证码');
      return;
    }

    const type = step === 'email_code' ? 'email_login' : 'sms_login';
    const identifier = identified?.identifier || identified?.display_label || identifierInput.trim();

    sendingCodeRef.current = true;
    setSendingCode(true);
    try {
      let resolvedCaptchaToken = codeTurnstileToken;
      if (captcha.enabled) {
        resolvedCaptchaToken = (await codeTurnstileRef.current?.ensureToken()) || '';
        if (!resolvedCaptchaToken) {
          const msg = '请先完成人机安全验证后再获取验证码';
          if (advanceToOtp) {
            setContactChallengeError(msg);
          } else {
            setError(msg);
          }
          return;
        }
      }

      if (advanceToOtp) {
        setLoading(true);
        setBusy(true);
      }

      const reqPromise = fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          target,
          type,
          identifier,
          ...(captcha.enabled ? { turnstile_token: resolvedCaptchaToken } : {}),
        }),
      });
      const res = advanceToOtp ? await waitMinTransition(reqPromise, 900) : await reqPromise;

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码发送失败，请重试');
      }

      if (step === 'sms_code') {
        setSmsOtpTrigger((n) => n + 1);
      }

      setVerifiedContactTarget(target);
      clearCountdownTimer();
      setCountdown(60);
      countdownTimerRef.current = window.setInterval(() => {
        setCountdown((prev) => {
          if (prev <= 1) {
            clearCountdownTimer();
            return 0;
          }
          return prev - 1;
        });
      }, 1000);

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
      const msg = err instanceof Error ? err.message : '验证码发送失败，请重试';
      if (advanceToOtp) {
        setBusy(false);
        setContactChallengeError(msg);
      } else {
        setError(msg);
      }
    } finally {
      sendingCodeRef.current = false;
      setSendingCode(false);
      if (advanceToOtp) {
        setLoading(false);
      }
      if (captcha.enabled) {
        codeTurnstileRef.current?.reset();
      }
    }
  };

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (loading) return;
    abortWebOtp();
    setError('');
    setCodeFieldErrors({});
    setContactChallengeError('');

    if (step === 'password') {
      if (!password) {
        setError('请输入密码');
        passwordRef.current?.focus();
        return;
      }
    } else if (step === 'email_code' || step === 'sms_code') {
      if (contactChallengeStep === 'complete') {
        void sendCode(challengeTarget, true);
        return;
      }
      if (!code.trim()) {
        setCodeFieldErrors({ otp: '请输入验证码' });
        otpRef.current?.focus();
        return;
      }
    }

    const needLoginCaptcha =
      step === 'password' && captcha.enabled && (captcha.mode === 'always' || loginCaptchaRequired);
    setLoading(true);
    setBusy(true);
    let resolvedLoginCaptchaToken = loginTurnstileToken;
    if (needLoginCaptcha) {
      resolvedLoginCaptchaToken = (await loginTurnstileRef.current?.ensureToken()) || '';
      if (!resolvedLoginCaptchaToken) {
        setError('请先完成人机安全验证后再继续登录');
        setLoading(false);
        setBusy(false);
        return;
      }
    }

    try {
      let endpoint = '/api/auth/login';
      const body: Record<string, string> = {};

      if (step === 'password') {
        body.email = identified?.display_label || identifierInput.trim();
        body.password = password;
        if (needLoginCaptcha) {
          body.turnstile_token = resolvedLoginCaptchaToken;
        }
      } else if (step === 'email_code') {
        endpoint = '/api/auth/login/code';
        body.target = verifiedContactTarget;
        body.code = code;
        body.type = 'email_login';
        body.identifier = identified?.identifier || identified?.display_label || identifierInput.trim();
      } else {
        endpoint = '/api/auth/login/code';
        body.target = verifiedContactTarget;
        body.code = code;
        body.type = 'sms_login';
        body.identifier = identified?.identifier || identified?.display_label || identifierInput.trim();
      }
      const redirectParam = searchParams.get('redirect') || searchParams.get('return_to') || '';
      if (redirectParam) {
        body.redirect = redirectParam;
      }

      const res = await waitMinTransition(
        fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(body),
        }),
        1800,
      );

      const data = await res.json();

      if (!res.ok) {
        if (data?.captcha_required) {
          setLoginCaptchaRequired(true);
        }
        if (res.status === 409 && data.error === 'account_pending_deletion') {
          if (data.temp_token) {
            saveAuthTempFlow(AUTH_FLOW_KEYS.RECOVER_ACCOUNT, {
              user_id: data.user_id || '',
              username: body.email || body.target || '',
              temp_token: data.temp_token,
              redirect: rawRedirectParam,
              add_account: isAddAccount ? '1' : undefined,
            });
          }
          const query = buildAuthQuerySuffix({
            redirect: rawRedirectParam,
            addAccount: isAddAccount,
            extra: {
              user_id: data.user_id || '',
              username: body.email || body.target || '',
            },
          });
          router.push(`/recover-account?${query}`);
          return;
        }
        throw new Error(data.error || data.message || '登录失败');
      }

      if (data.requires_2fa) {
        if (data.temp_token) {
          saveAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR, {
            user_id: data.user_id,
            temp_token: data.temp_token,
            redirect: getRedirectUrl(),
            add_account: isAddAccount ? '1' : undefined,
          });
        }
        const query = buildAuthQuerySuffix({
          redirect: getRedirectUrl(),
          addAccount: isAddAccount,
          extra: {
            user_id: data.user_id,
          },
        });
        router.push(`/2fa?${query}`);
        return;
      }

      if (data.requires_2fa_setup) {
        if (data.temp_token) {
          saveAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR_SETUP, {
            user_id: data.user_id,
            temp_token: data.temp_token,
            redirect: getRedirectUrl(),
            add_account: isAddAccount ? '1' : undefined,
          });
        }
        const query = buildAuthQuerySuffix({
          redirect: getRedirectUrl(),
          addAccount: isAddAccount,
          extra: {
            user_id: data.user_id,
          },
        });
        router.push(`/2fa/setup?${query}`);
        return;
      }

      if (!data.app_auth_flow) {
        const authedUser = await refreshUser();
        if (shouldPromptPasskeyEnroll(authedUser)) {
          router.replace(buildPasskeyPromptUrl(getRedirectUrl()));
          return;
        }
      }
      navigateAfterAuth(router, getRedirectUrl(), { fromLogin: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '登录失败，请重试';
      setBusy(false);
      if (step === 'password') {
        setError(msg);
        requestAnimationFrame(() => passwordRef.current?.focus());
      } else if (step === 'email_code' || step === 'sms_code') {
        setCodeFieldErrors({ otp: msg });
        requestAnimationFrame(() => otpRef.current?.focus());
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
      if (needLoginCaptcha) {
        loginTurnstileRef.current?.reset();
      }
    }
  };

  const openMethodsPicker = () => {
    passkeyAbortRef.current?.abort();
    passkeyAbortRef.current = null;
    if (step !== 'identifier' && step !== 'methods' && step !== 'relay') {
      setPrevVerifyStep(step);
    }
    void transitionToStep('methods', 'forward', 1400);
  };

  const hasSocialProviders = filterActiveSocialProviders(activeProviders).length > 0;

  const stepAnimClass = exiting
    ? direction === 'forward'
      ? 'anim-step-exit-forward'
      : 'anim-step-exit-backward'
    : direction === 'forward'
      ? 'anim-step-forward'
      : 'anim-step-backward';

  if (isSeamlessMode && !forceShowPasswordLogin) {
    return (
      <WeChatSeamlessGuide
        redirectUrl={getRedirectUrl()}
        onSwitchToPasswordLogin={() => setForceShowPasswordLogin(true)}
      />
    );
  }

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col">
      {needs_setup && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5 rounded-[var(--rad-sm)] border border-[var(--accent)]/25 bg-[var(--accent)]/8 px-3.5 py-2.5 text-[12.5px] text-[var(--ink-1)]">
          <div className="flex items-center gap-2">
            <Icon icon="lucide:sparkles" width={15} height={15} className="shrink-0 text-[var(--accent)]" />
            <span>系统尚未初始化，请先创建超级管理员账号。</span>
          </div>
          <a
            href="/setup"
            className="inline-flex h-7 items-center rounded-full bg-[var(--accent)] px-3 text-[12px] font-medium text-white transition hover:opacity-90"
          >
            前往向导
          </a>
        </div>
      )}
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

      <div key={step} className={cn('flex flex-1 flex-col', stepAnimClass)}>
        {error && step !== 'identifier' && step !== 'password' && step !== 'relay' && (
          <div
            role="alert"
            className="mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
          >
            <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {/* Step 1：仅输入账号（1:1 对齐 Google M3 Outlined 与右下紧凑并排按钮） */}
        {step === 'identifier' && (
          <form onSubmit={handleIdentifySubmit} noValidate className="flex flex-1 flex-col justify-between">
            <div>
              <M3TextField
                ref={identifierRef}
                label="用户名、邮箱或手机号"
                name="username"
                type="text"
                autoComplete="username webauthn"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                value={identifierInput}
                error={error || undefined}
                onChange={(e) => {
                  setIdentifierInput(e.target.value);
                  if (error) setError('');
                }}
                autoFocus
              />

              <div className="mt-2.5 flex items-center">
                <AuthTransitionLink
                  href={buildForgotPasswordHref(identifierInput, rawRedirectParam, isAddAccount)}
                  direction="forward"
                  className="g-inline-link text-[14px]"
                >
                  忘记密码？
                </AuthTransitionLink>
              </div>

              <p className="mt-9 text-[14px] leading-[1.45] text-[var(--ink-2)]">
                {webAuthnSupported ? (
                  <>
                    如非个人设备，请使用无痕模式。也可通过{' '}
                    <button
                      type="button"
                      onClick={() => void handlePasskeyLogin()}
                      className="cursor-pointer font-medium text-[var(--accent)] underline-offset-2 hover:underline"
                    >
                      通行密钥
                    </button>
                    {hasSocialProviders ? '、' : ' 或 '}
                    <button
                      type="button"
                      onClick={() => void openRelayStep('identifier')}
                      className="cursor-pointer font-medium text-[var(--accent)] underline-offset-2 hover:underline"
                    >
                      跨端接力
                    </button>
                    {hasSocialProviders && (
                      <>
                        {' 或 '}
                        <AuthTransitionLink
                          href={buildSocialLoginHref(rawRedirectParam, isAddAccount)}
                          direction="forward"
                          className="font-medium text-[var(--accent)] underline-offset-2 hover:underline"
                        >
                          第三方账号
                        </AuthTransitionLink>
                      </>
                    )}
                    {' 登录'}
                  </>
                ) : (
                  <>
                    如非个人设备，请使用无痕模式。也可通过{' '}
                    <button
                      type="button"
                      onClick={() => void openRelayStep('identifier')}
                      className="cursor-pointer font-medium text-[var(--accent)] underline-offset-2 hover:underline"
                    >
                      跨端接力
                    </button>
                    {hasSocialProviders && (
                      <>
                        {' 或 '}
                        <AuthTransitionLink
                          href={buildSocialLoginHref(rawRedirectParam, isAddAccount)}
                          direction="forward"
                          className="font-medium text-[var(--accent)] underline-offset-2 hover:underline"
                        >
                          第三方账号
                        </AuthTransitionLink>
                      </>
                    )}
                    {hasSocialProviders ? ' 登录' : ' 快速登录'}
                  </>
                )}
              </p>
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-between gap-4 pt-8">
              {isAddAccount && user && !embedded ? (
                <button
                  type="button"
                  onClick={() => navigateAfterAuth(router, getRedirectUrl() || '/home', { fromLogin: false })}
                  className="-ml-3.5 inline-flex h-10 cursor-pointer items-center rounded-full px-4 text-[14px] font-medium text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
                >
                  返回当前账号
                </button>
              ) : (
                <span />
              )}

              <div className="flex flex-wrap items-center justify-end gap-5">
                {!embedded && (
                  <AuthTransitionLink
                    href={(() => {
                      const qs = new URLSearchParams();
                      if (isAddAccount) qs.set('add_account', '1');
                      const rawRedirect = searchParams.get('redirect') || searchParams.get('return_to') || '';
                      if (rawRedirect) qs.set('redirect', rawRedirect);
                      return qs.toString() ? `/register?${qs.toString()}` : '/register';
                    })()}
                    direction="forward"
                    className="rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
                  >
                    创建账号
                  </AuthTransitionLink>
                )}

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
            </div>
          </form>
        )}

        {/* Step 2A：通行密钥自动验证 */}
        {step === 'passkey' && (
          <div className="flex flex-1 flex-col justify-between gap-8 py-1">
            <div>
              <h2 className="text-[18px] font-medium leading-[1.35] text-[var(--ink-1)]">
                {passkeyStatus === 'failed' ? '通行密钥验证未完成' : '正在验证您的身份…'}
              </h2>
              <p className="mt-2 text-[14px] leading-[1.6] text-[var(--ink-2)]">
                {passkeyStatus === 'failed'
                  ? '您可以点击下方重试以重新唤起设备通行密钥，或选择其他验证方式。'
                  : '请使用您的通行密钥（指纹、面容或安全密钥）完成登录'}
              </p>
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-end gap-3 pt-8">
              <button
                type="button"
                onClick={openMethodsPicker}
                className="inline-flex h-10 cursor-pointer items-center rounded-full px-4 text-[14px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                试试其他方式
              </button>
              {passkeyStatus === 'failed' && (
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  disabled={loading}
                  onClick={() => void handlePasskeyLogin()}
                  className="h-10 min-w-[88px] px-6"
                >
                  重试
                </Button>
              )}
            </div>
          </div>
        )}

        {/* Step 2B：密码验证屏（1:1 复刻 Google 2026：通行密钥提示条 + 引导句 + 显示密码复选框 + 右下角并排按钮） */}
        {step === 'password' && (
          <form onSubmit={handleAuthSubmit} noValidate className="flex flex-1 flex-col justify-between">
            <div>
              {webAuthnSupported && identified?.has_passkey && (
                <div className="mb-5 flex items-start gap-3 rounded-[12px] bg-[var(--accent-soft)] px-4 py-3.5 text-[14px] leading-[1.45] text-[var(--ink-1)]">
                  <span
                    aria-hidden="true"
                    className="mt-0.5 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-sans text-[11.5px] font-bold leading-none text-[var(--on-ink-btn)]"
                  >
                    i
                  </span>
                  <span>不妨选择“试试其他方式”，改用通行密钥更轻松更安全地登录</span>
                </div>
              )}

              <p className="mb-5 text-[14px] leading-[1.5] text-[var(--ink-1)]">
                如需继续操作，请先验证您的身份
              </p>

              <M3TextField
                ref={passwordRef}
                label="输入您的密码"
                name="password"
                type={showPassword ? 'text' : 'password'}
                disablePasswordToggle
                autoComplete="current-password"
                enterKeyHint="done"
                value={password}
                error={error || undefined}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError('');
                }}
                autoFocus
              />

              <label className="mt-3 inline-flex cursor-pointer select-none items-center gap-3 text-[14px] text-[var(--ink-1)]">
                <span className="relative inline-flex h-[18px] w-[18px] items-center justify-center">
                  <input
                    type="checkbox"
                    checked={showPassword}
                    onChange={(e) => setShowPassword(e.target.checked)}
                    className="peer sr-only"
                  />
                  <span className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-[2px] border-2 border-[var(--ink-2)] bg-transparent transition-colors peer-checked:border-[var(--accent)] peer-checked:bg-[var(--accent)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent)]/35">
                    {showPassword && (
                      <Icon icon="lucide:check" width={13} height={13} className="text-[var(--on-ink-btn)]" />
                    )}
                  </span>
                </span>
                <span>显示密码</span>
              </label>

              {captcha.enabled && (captcha.mode === 'always' || loginCaptchaRequired) && (
                <TurnstileWidget
                  ref={loginTurnstileRef}
                  siteKey={captcha.siteKey}
                  action="login"
                  appearance={captcha.appearance}
                  onTokenChange={setLoginTurnstileToken}
                  className="mt-4"
                />
              )}
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-end gap-3 pt-8">
              <button
                type="button"
                onClick={openMethodsPicker}
                className="inline-flex h-10 cursor-pointer items-center rounded-full px-4 text-[14px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                试试其他方式
              </button>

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

        {/* Step 2C：选择其他验证方式（Google 纯白细线分割清单） */}
        {step === 'methods' && (
          <div className="flex flex-1 flex-col justify-between">
            <div>
              <p className="mb-2 text-[16px] font-normal leading-[1.5] text-[var(--ink-1)]">
                选择您想要使用的登录方式：
              </p>

              <div className="divide-y divide-[var(--border-hairline)] border-b border-[var(--border-hairline)]">
                {webAuthnSupported && identified?.has_passkey && (
                  <button
                    type="button"
                    onClick={() => {
                      setPrevVerifyStep('passkey');
                      void transitionToStep('passkey', 'forward', 1800);
                    }}
                    className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75"
                  >
                    <Icon icon="lucide:fingerprint" width={20} height={20} className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">使用您的通行密钥</div>
                      <div className="mt-1 text-[13px] leading-[1.45] text-[var(--ink-2)]">通过设备指纹、面容或安全密钥验证</div>
                    </div>
                  </button>
                )}

                {identified?.has_password !== false && (
                  <button
                    type="button"
                    onClick={() => {
                      setPrevVerifyStep('password');
                      void transitionToStep('password', 'forward', 1800);
                    }}
                    className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75"
                  >
                    <Icon icon="lucide:key-round" width={20} height={20} className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">输入密码</div>
                      <div className="mt-1 text-[13px] leading-[1.45] text-[var(--ink-2)]">使用已设置的账号登录密码</div>
                    </div>
                  </button>
                )}

                {identified?.has_email && (
                  <button
                    type="button"
                    onClick={() => {
                      setCode('');
                      setContactChallengeStep('complete');
                      setVerifiedContactTarget('');
                      setContactChallengeError('');
                      setPrevVerifyStep('email_code');
                      void transitionToStep('email_code', 'forward', 1800);
                    }}
                    className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75"
                  >
                    <Icon icon="lucide:mail" width={20} height={20} className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">邮箱验证码</div>
                      <div className="mt-1 truncate text-[13px] leading-[1.45] text-[var(--ink-2)]">
                        {identified?.masked_email || '使用已绑定邮箱接收验证码'}
                      </div>
                    </div>
                  </button>
                )}

                {identified?.has_phone && (
                  <button
                    type="button"
                    onClick={() => {
                      setCode('');
                      setContactChallengeStep('complete');
                      setVerifiedContactTarget('');
                      setContactChallengeError('');
                      setPrevVerifyStep('sms_code');
                      void transitionToStep('sms_code', 'forward', 1800);
                    }}
                    className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75"
                  >
                    <Icon icon="lucide:smartphone" width={20} height={20} className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">短信验证码</div>
                      <div className="mt-1 truncate text-[13px] leading-[1.45] text-[var(--ink-2)]">
                        {identified?.masked_phone || '使用已绑定手机号接收验证码'}
                      </div>
                    </div>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void openRelayStep('methods')}
                  className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75"
                >
                  <Icon icon="lucide:qr-code" width={20} height={20} className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">使用另一台已登录设备确认</div>
                    <div className="mt-1 text-[13px] leading-[1.45] text-[var(--ink-2)]">通过跨端链接或二维码在其他设备上批准登录</div>
                  </div>
                </button>

                {hasSocialProviders && (
                  <button
                    type="button"
                    onClick={() =>
                      void navigateWithTransition(
                        buildSocialLoginHref(rawRedirectParam, isAddAccount),
                        'forward',
                      )
                    }
                    className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75"
                  >
                    <Icon icon="lucide:blocks" width={20} height={20} className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">使用第三方平台账号</div>
                      <div className="mt-1 text-[13px] leading-[1.45] text-[var(--ink-2)]">通过微信、GitHub、Google 等已关联账号登录</div>
                    </div>
                  </button>
                )}

                {identified?.has_password !== false && (
                  <button
                    type="button"
                    onClick={() =>
                      void navigateWithTransition(
                        buildForgotPasswordHref(
                          identified?.display_label || identified?.identifier || identifierInput,
                          rawRedirectParam,
                          isAddAccount,
                        ),
                        'forward',
                      )
                    }
                    className="flex w-full cursor-pointer items-start gap-4 rounded-[4px] px-2 py-4 text-left transition-colors hover:bg-[var(--bg-canvas)]/75 focus-visible:bg-[var(--bg-canvas)]/75"
                  >
                    <Icon icon="lucide:circle-help" width={20} height={20} className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="text-[15px] font-medium leading-[1.4] text-[var(--ink-1)]">忘记密码？</div>
                      <div className="mt-1 text-[13px] leading-[1.45] text-[var(--ink-2)]">通过验证找回或重新设置登录密码</div>
                    </div>
                  </button>
                )}
              </div>
            </div>

            <div className="mt-auto flex items-center justify-end pt-8">
              <button
                type="button"
                onClick={() => {
                  const backTarget: LoginStep =
                    prevVerifyStep === 'password' && identified?.has_password === false
                      ? 'identifier'
                      : prevVerifyStep;
                  void transitionToStep(backTarget, 'backward', 1200);
                }}
                className="inline-flex h-10 cursor-pointer items-center rounded-full px-4 text-[14px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                返回
              </button>
            </div>
          </div>
        )}

        {/* Step 2D：邮箱 / 短信验证码登录屏（子步 1 补全锁定前后缀 → 子步 2 输入 6 位验证码） */}
        {(step === 'email_code' || step === 'sms_code') && (
          <form onSubmit={handleAuthSubmit} noValidate className="flex flex-1 flex-col justify-between">
            <div className="flex flex-col gap-5">
              {webAuthnSupported && identified?.has_passkey && contactChallengeStep === 'complete' && (
                <div className="flex items-start gap-3 rounded-[12px] bg-[var(--accent-soft)] px-4 py-3.5 text-[14px] leading-[1.45] text-[var(--ink-1)]">
                  <span
                    aria-hidden="true"
                    className="mt-0.5 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-sans text-[11.5px] font-bold leading-none text-[var(--on-ink-btn)]"
                  >
                    i
                  </span>
                  <span>不妨选择“试试其他方式”，改用通行密钥更轻松更安全地登录</span>
                </div>
              )}

              {contactChallengeStep === 'complete' ? (
                <MaskedContactChallenge
                  key={`${step}-${identified?.display_label || ''}`}
                  mode={step === 'email_code' ? 'email' : 'phone'}
                  emailMask={identified?.email_mask}
                  maskedEmail={identified?.masked_email}
                  phoneMask={identified?.phone_mask}
                  maskedPhone={identified?.masked_phone}
                  initialFullIdentifier={identified?.identifier || identifierInput}
                  error={contactChallengeError || undefined}
                  onClearError={() => setContactChallengeError('')}
                  onStateChange={handleChallengeStateChange}
                />
              ) : (
                <>
                  <div className="flex items-start gap-2.5">
                    <div className="min-w-0 flex-1">
                      <M3TextField
                        ref={otpRef}
                        label="6 位验证码"
                        name="otp"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]*"
                        maxLength={6}
                        enterKeyHint="done"
                        value={code}
                        error={codeFieldErrors.otp || undefined}
                        onChange={(e) => {
                          setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                          if (codeFieldErrors.otp) {
                            setCodeFieldErrors((prev) => ({ ...prev, otp: undefined }));
                          }
                          if (error) setError('');
                        }}
                        autoFocus
                      />
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => void sendCode(verifiedContactTarget, false)}
                      disabled={countdown > 0 || sendingCode}
                      className="tnum h-14 min-w-[100px] shrink-0 rounded-[4px]"
                    >
                      {sendingCode ? '发送中…' : countdown > 0 ? `${countdown}s` : '重新获取'}
                    </Button>
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => void switchChallengeSubStep('complete')}
                      className="g-inline-link text-[13px]"
                    >
                      返回重新核对{step === 'email_code' ? '邮箱' : '手机号'}
                    </button>
                  </div>
                </>
              )}

              {captcha.enabled && (
                <TurnstileWidget
                  ref={codeTurnstileRef}
                  siteKey={captcha.siteKey}
                  action="send_code"
                  appearance={captcha.appearance}
                  onTokenChange={setCodeTurnstileToken}
                />
              )}
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-end gap-3 pt-8">
              <button
                type="button"
                onClick={openMethodsPicker}
                className="inline-flex h-10 cursor-pointer items-center rounded-full px-4 text-[14px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                试试其他方式
              </button>

              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={loading || (contactChallengeStep === 'complete' && !challengeReady)}
                className="h-10 min-w-[104px] px-6"
              >
                {contactChallengeStep === 'complete' ? '获取验证码' : '下一步'}
              </Button>
            </div>
          </form>
        )}

        {/* Step 2E：内嵌跨端接力登录（无弹窗遮罩，直接在大白卡右栏展示） */}
        {step === 'relay' && (
          <RelayLoginStep
            activeProviders={activeProviders}
            redirectUrl={getRedirectUrl()}
            addAccount={isAddAccount}
            initialRelay={initialRelayData}
            initialProvider={initialRelayProvider}
            backLabel={relayReturnStep === 'methods' ? '试试其他方式' : '返回账号登录'}
            onBack={() => {
              const target = relayReturnStep;
              setInitialRelayData(null);
              void transitionToStep(target, 'backward', 1000);
            }}
            onBusyChange={setBusy}
          />
        )}
      </div>
    </div>
  );
}
