'use client';

import { useState, useEffect, useRef, useCallback, Suspense, type FormEvent } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { Icon } from '@iconify/react';
import M3TextField from '@/components/ui/M3TextField';
import Button from '@/components/ui/Button';
import PasswordStrength from '@/components/ui/PasswordStrength';
import Skeleton from '@/components/ui/Skeleton';
import RegisterAvatarPicker, { type RegisterAvatarMode } from '@/components/auth/RegisterAvatarPicker';
import MaskedContactChallenge from '@/components/auth/MaskedContactChallenge';
import TurnstileWidget, { type TurnstileWidgetHandle } from '@/components/auth/TurnstileWidget';
import { useCaptchaConfig } from '@/lib/captcha-config';
import type { EmailMaskParts, PhoneMaskParts } from '@/lib/masked-contact';
import { validatePasswordPolicy } from '@/lib/password';
import { useAuth } from '@/hooks/useAuth';
import {
  AUTH_FLOW_KEYS,
  clearAuthTempFlow,
  loadAuthTempFlow,
  saveAuthTempFlow,
  stripSensitiveQueryParams,
} from '@/lib/auth-flow-storage';
import {
  useAuthCard,
  waitMinTransition,
  AuthTransitionLink,
} from '@/contexts/AuthCardContext';
import {
  buildLoginBackHref,
  validateRedirect,
  navigateAfterAuth,
  formatWebAuthnError,
  base64UrlToBuffer,
  bufferToBase64Url,
  devError,
  cn,
} from '@/lib/utils';
import type { WeChatMiniProgramWindow } from '@/types';

interface TempInfo {
  provider: string;
  email: string;
  name: string;
  avatar: string;
}

function getProviderName(providerKey: string) {
  const providers: Record<string, string> = {
    github: 'GitHub',
    google: 'Google',
    wechat: '微信',
    wechat_mp: '微信公众号',
    wechat_miniapp: '微信小程序',
    qq: 'QQ',
    weibo: '微博',
    gitee: 'Gitee',
    gitcode: 'GitCode',
    apple: 'Apple',
    gitlab: 'GitLab',
    discord: 'Discord',
    feishu: '飞书',
    microsoft: '微软',
    facebook: 'Facebook',
    twitter: 'Twitter X',
  };
  return providers[providerKey] || providerKey;
}

function SocialBindContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { refreshUser } = useAuth();
  const { setBusy, setHeaderOverride } = useAuthCard();
  const captcha = useCaptchaConfig();
  const turnstileRef = useRef<TurnstileWidgetHandle>(null);
  const [turnstileToken, setTurnstileToken] = useState('');

  const [flowState] = useState(() => {
    const urlToken = searchParams.get('temp_token') || '';
    const urlRedirect = searchParams.get('redirect') || '';
    const urlAddAccount =
      searchParams.get('add_account') === '1' || searchParams.get('add_account') === 'true';

    if (urlToken) {
      saveAuthTempFlow(AUTH_FLOW_KEYS.SOCIAL_BIND, {
        temp_token: urlToken,
        redirect: urlRedirect,
        add_account: urlAddAccount ? '1' : undefined,
      });
      return {
        tempToken: urlToken,
        rawRedirect: urlRedirect,
        isAddAccount: urlAddAccount,
      };
    }

    const stored = loadAuthTempFlow(AUTH_FLOW_KEYS.SOCIAL_BIND);
    return {
      tempToken: stored?.temp_token || '',
      rawRedirect: urlRedirect || stored?.redirect || '',
      isAddAccount: urlAddAccount || stored?.add_account === '1',
    };
  });

  const { tempToken, rawRedirect, isAddAccount } = flowState;
  const [providerParam] = useState(() => searchParams.get('provider') || '');
  const redirect = validateRedirect(rawRedirect);
  const loginBackHref = buildLoginBackHref({ redirect: rawRedirect, addAccount: isAddAccount });
  const isFromMiniApp = searchParams.get('from') === 'miniapp';
  const successTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isWeChatEnv =
      isFromMiniApp || /MicroMessenger|miniProgram/i.test(window.navigator.userAgent);
    if (!isWeChatEnv) return;
    const script = document.createElement('script');
    script.src = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js';
    script.async = true;
    document.body.appendChild(script);
    return () => {
      if (document.body.contains(script)) {
        document.body.removeChild(script);
      }
    };
  }, [isFromMiniApp]);

  useEffect(() => {
    stripSensitiveQueryParams(['temp_token', 'user_id']);
    return () => {
      if (successTimerRef.current !== null) {
        window.clearTimeout(successTimerRef.current);
      }
    };
  }, []);

  const [tempInfo, setTempInfo] = useState<TempInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(() => Boolean(tempToken));
  const [activeTab, setActiveTab] = useState<'bind' | 'register'>('bind');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(() => (!tempToken ? '缺少授权临时凭证' : ''));
  const [success, setSuccess] = useState('');

  const [bindTab, setBindTab] = useState<'password' | 'email_code' | 'sms_code' | 'webauthn'>('password');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [bindCode, setBindCode] = useState('');
  const [bindErrors, setBindErrors] = useState<{
    identifier?: string;
    password?: string;
    code?: string;
  }>({});

  const [requires2FA, setRequires2FA] = useState(false);
  const [twoFactorUserId, setTwoFactorUserId] = useState('');
  const [twoFactorTempToken, setTwoFactorTempToken] = useState('');
  const [twoFactorMethods, setTwoFactorMethods] = useState<string[]>([]);
  const [selectedMethod, setSelectedMethod] = useState('');
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [maskedPhone, setMaskedPhone] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [twoFactorPhoneMask, setTwoFactorPhoneMask] = useState<PhoneMaskParts | null>(null);
  const [twoFactorEmailMask, setTwoFactorEmailMask] = useState<EmailMaskParts | null>(null);
  const [twoFactorChallengeStep, setTwoFactorChallengeStep] = useState<'complete' | 'otp'>('complete');
  const [twoFactorChallengeTarget, setTwoFactorChallengeTarget] = useState('');
  const [twoFactorChallengeReady, setTwoFactorChallengeReady] = useState(false);
  const [twoFactorVerifiedTarget, setTwoFactorVerifiedTarget] = useState('');
  const [emailCountdown, setEmailCountdown] = useState(0);
  const [smsCountdown, setSmsCountdown] = useState(0);
  const [twoFactorCountdown, setTwoFactorCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regErrors, setRegErrors] = useState<{
    username?: string;
    displayName?: string;
    password?: string;
    confirm?: string;
  }>({});
  const [avatarMode, setAvatarMode] = useState<RegisterAvatarMode>('default');
  const [customAvatarDataUrl, setCustomAvatarDataUrl] = useState('');
  const [checkingUsername, setCheckingUsername] = useState(false);
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(null);

  const bindIdRef = useRef<HTMLInputElement>(null);
  const bindPwdRef = useRef<HTMLInputElement>(null);
  const bindCodeRef = useRef<HTMLInputElement>(null);
  const twoFactorCodeRef = useRef<HTMLInputElement>(null);
  const regUserRef = useRef<HTMLInputElement>(null);
  const regNameRef = useRef<HTMLInputElement>(null);
  const regPwdRef = useRef<HTMLInputElement>(null);
  const regConfirmRef = useRef<HTMLInputElement>(null);

  const handleSuccessComplete = async (msg: string) => {
    clearAuthTempFlow(AUTH_FLOW_KEYS.SOCIAL_BIND);
    const wx = typeof window !== 'undefined' ? (window as WeChatMiniProgramWindow).wx : undefined;
    if ((wx && wx.miniProgram) || isFromMiniApp) {
      setSuccess(msg + ' 正在返回微信小程序…');
      successTimerRef.current = window.setTimeout(() => {
        if (typeof window !== 'undefined') {
          const wxObj = (window as WeChatMiniProgramWindow).wx;
          if (wxObj && wxObj.miniProgram) {
            wxObj.miniProgram.navigateBack({ delta: 1 });
          }
        }
      }, 500);
    } else {
      await refreshUser();
      setSuccess(msg + ' 即将跳转…');
      successTimerRef.current = window.setTimeout(() => {
        navigateAfterAuth(router, redirect, { fromLogin: true });
      }, 1200);
    }
  };

  useEffect(() => {
    if (emailCountdown <= 0) return;
    const timer = window.setTimeout(() => setEmailCountdown((c) => c - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [emailCountdown]);

  useEffect(() => {
    if (smsCountdown <= 0) return;
    const timer = window.setTimeout(() => setSmsCountdown((c) => c - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [smsCountdown]);

  useEffect(() => {
    if (twoFactorCountdown <= 0) return;
    const timer = window.setTimeout(() => setTwoFactorCountdown((c) => c - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [twoFactorCountdown]);

  useEffect(() => {
    if (!tempToken) return;

    const fetchTempInfo = async () => {
      try {
        const res = await fetch(`/api/social/temp-info?temp_token=${encodeURIComponent(tempToken)}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '无法获取第三方账号信息');
        setTempInfo(data);
        if (data.email) setRegEmail((prev) => prev || data.email);
        if (data.name) setDisplayName((prev) => prev || data.name);
        if (data.avatar) setAvatarMode('social');
      } catch (err) {
        setError(err instanceof Error ? err.message : '获取会话失效，请重新登录');
      } finally {
        setLoadingInfo(false);
      }
    };

    void fetchTempInfo();
  }, [tempToken]);

  // 同步左栏标题、副标题与第三方账号药丸
  useEffect(() => {
    const providerLabel = getProviderName(providerParam);
    const chipLabel = tempInfo?.email || tempInfo?.name || providerLabel;
    setHeaderOverride({
      title: requires2FA ? '两步验证' : '关联账号',
      subtitle: requires2FA
        ? '您的已有账号开启了两步验证，请输入验证码完成绑定'
        : `已通过 ${providerLabel} 验证，请选择绑定现有账号或创建新账号`,
      accountChip: tempInfo
        ? {
            label: chipLabel,
            avatarUrl: tempInfo.avatar,
            name: tempInfo.name || providerLabel,
          }
        : null,
    });
  }, [providerParam, requires2FA, setHeaderOverride, tempInfo]);

  const handleUsernameBlur = async () => {
    if (!username || username.length < 3) {
      setUsernameAvailable(null);
      return;
    }
    setCheckingUsername(true);
    try {
      const res = await fetch(`/api/auth/check-username?username=${encodeURIComponent(username)}`);
      if (res.ok) {
        const data = await res.json();
        setUsernameAvailable(data.available);
      } else {
        setUsernameAvailable(null);
      }
    } catch {
      setUsernameAvailable(null);
    } finally {
      setCheckingUsername(false);
    }
  };

  const handle2FAChallengeStateChange = useCallback((fullTarget: string, isComplete: boolean) => {
    setTwoFactorChallengeTarget(fullTarget);
    setTwoFactorChallengeReady(isComplete);
  }, []);

  const handleSend2FACode = async (targetOverride?: string, advanceToOtp = false) => {
    const target = (
      targetOverride ?? (advanceToOtp ? twoFactorChallengeTarget : twoFactorVerifiedTarget)
    ).trim();
    if (advanceToOtp && (!twoFactorChallengeReady || !target)) {
      setError(selectedMethod === 'phone' ? '请先补全完整的手机号码' : '请先补全完整的邮箱地址');
      return;
    }
    if (!target) {
      setError('请返回重新核对绑定信息后再获取验证码');
      return;
    }

    setError('');
    setSendingCode(true);
    try {
      const res = await fetch('/api/auth/2fa/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          user_id: twoFactorUserId,
          temp_token: twoFactorTempToken,
          method: selectedMethod,
          target,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '验证码发送失败');
      setTwoFactorVerifiedTarget(target);
      setTwoFactorCountdown(60);
      if (advanceToOtp) {
        setTwoFactorCode('');
        setTwoFactorChallengeStep('otp');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handleSendBindCode = async () => {
    if (sendingCode) return;
    if (!identifier.trim()) {
      setBindErrors({ identifier: bindTab === 'email_code' ? '请输入邮箱地址' : '请输入手机号码' });
      bindIdRef.current?.focus();
      return;
    }

    setError('');
    setBindErrors({});
    setSendingCode(true);

    let resolvedCaptchaToken = turnstileToken;
    if (captcha.enabled) {
      resolvedCaptchaToken = (await turnstileRef.current?.ensureToken()) || '';
      if (!resolvedCaptchaToken) {
        setError('请先完成人机安全验证后再获取验证码');
        setSendingCode(false);
        return;
      }
    }

    try {
      const type = bindTab === 'email_code' ? 'email_login' : 'sms_login';
      const res = await fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: identifier.trim(),
          type,
          ...(captcha.enabled ? { turnstile_token: resolvedCaptchaToken } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '验证码发送失败');
      if (bindTab === 'email_code') {
        setEmailCountdown(60);
      } else {
        setSmsCountdown(60);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败，请重试');
    } finally {
      setSendingCode(false);
      if (captcha.enabled) {
        turnstileRef.current?.reset();
      }
    }
  };

  const handlePasskeyBind = async () => {
    setError('');
    setLoading(true);
    setBusy(true);
    try {
      const initRes = await fetch('/api/auth/passkey/login/init', { method: 'POST' });
      if (!initRes.ok) {
        const errData = await initRes.json();
        throw new Error(errData.error || '获取通行密钥验证参数失败');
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

      if (!assertion) throw new Error('未获取到通行密钥凭证');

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
        fetch(`/api/social/bind-exist/passkey/confirm?temp_token=${encodeURIComponent(tempToken)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(assertionResponse),
        }),
        1400,
      );

      const data = await confirmRes.json();
      if (!confirmRes.ok) throw new Error(data.error || '验证通行密钥失败');

      setBusy(false);
      await handleSuccessComplete('通行密钥验证成功，绑定已完成！');
    } catch (err: unknown) {
      devError('通行密钥绑定失败:', err);
      setError(formatWebAuthnError(err));
      setBusy(false);
    } finally {
      setLoading(false);
    }
  };

  const handleBindExist = async (e: FormEvent) => {
    e.preventDefault();
    if (!requires2FA) {
      const nextErrors: { identifier?: string; password?: string; code?: string } = {};
      if (!identifier.trim()) {
        nextErrors.identifier =
          bindTab === 'email_code'
            ? '请输入已绑定邮箱'
            : bindTab === 'sms_code'
              ? '请输入已绑定手机号'
              : '请输入用户名、邮箱或手机号';
      }
      if (bindTab === 'password' && !password) {
        nextErrors.password = '请输入已有账号密码';
      }
      if ((bindTab === 'email_code' || bindTab === 'sms_code') && bindCode.trim().length !== 6) {
        nextErrors.code = '请输入 6 位验证码';
      }
      if (Object.keys(nextErrors).length > 0) {
        setBindErrors(nextErrors);
        if (nextErrors.identifier) bindIdRef.current?.focus();
        else if (nextErrors.password) bindPwdRef.current?.focus();
        else bindCodeRef.current?.focus();
        return;
      }
    } else if (twoFactorCode.trim().length !== 6) {
      setError('请输入 6 位验证码');
      twoFactorCodeRef.current?.focus();
      return;
    }

    setError('');
    setBindErrors({});
    setLoading(true);
    setBusy(true);

    try {
      let bodyPayload: Record<string, string>;
      const clientId = searchParams.get('client_id') || '';
      if (requires2FA) {
        bodyPayload = {
          temp_token: tempToken,
          user_id: twoFactorUserId,
          two_factor_temp_token: twoFactorTempToken,
          method: selectedMethod,
          code: twoFactorCode.trim(),
          client_id: clientId,
        };
      } else if (bindTab === 'password') {
        bodyPayload = {
          temp_token: tempToken,
          identifier: identifier.trim(),
          password,
          client_id: clientId,
        };
      } else {
        bodyPayload = {
          temp_token: tempToken,
          identifier: identifier.trim(),
          code: bindCode.trim(),
          method: bindTab === 'email_code' ? 'email_login' : 'sms_login',
          client_id: clientId,
        };
      }

      const res = await waitMinTransition(
        fetch('/api/social/bind-exist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyPayload),
        }),
        2000,
      );

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '绑定失败');

      if (data.requires_2fa) {
        const methodsRes = await fetch(
          `/api/auth/2fa/methods?user_id=${encodeURIComponent(data.user_id)}&temp_token=${encodeURIComponent(data.temp_token)}`,
        );
        if (!methodsRes.ok) {
          throw new Error('获取两步验证方式失败，请重试');
        }
        const methodsData = await methodsRes.json();
        const avMethods = (methodsData.methods || []) as string[];
        if (avMethods.length === 0) {
          throw new Error('未找到可用的两步验证方式，请联系管理员');
        }
        setTwoFactorUserId(data.user_id);
        setTwoFactorTempToken(data.temp_token);
        setTwoFactorMethods(avMethods);
        setMaskedPhone(methodsData.masked_phone || '');
        setMaskedEmail(methodsData.masked_email || '');
        setTwoFactorPhoneMask(methodsData.phone_mask || null);
        setTwoFactorEmailMask(methodsData.email_mask || null);
        setSelectedMethod(avMethods[0]);
        setTwoFactorChallengeStep(avMethods[0] === 'totp' ? 'otp' : 'complete');
        setTwoFactorVerifiedTarget('');
        setRequires2FA(true);
        setBusy(false);
        setLoading(false);
        return;
      }

      setBusy(false);
      await handleSuccessComplete('账号绑定成功！');
    } catch (err) {
      setError(err instanceof Error ? err.message : '绑定已有账号失败，请重试');
      setBusy(false);
      setLoading(false);
    }
  };

  const handleBindNew = async (e: FormEvent) => {
    e.preventDefault();
    const nextErrors: {
      username?: string;
      displayName?: string;
      password?: string;
      confirm?: string;
    } = {};

    if (!username.trim()) nextErrors.username = '请输入用户名';
    else if (usernameAvailable === false) nextErrors.username = '用户名已被占用';
    if (!displayName.trim()) nextErrors.displayName = '请输入显示昵称';
    const passwordError = validatePasswordPolicy(regPassword);
    if (passwordError) nextErrors.password = passwordError;
    if (regPassword !== regConfirmPassword) nextErrors.confirm = '两次输入的密码不一致';

    if (Object.keys(nextErrors).length > 0) {
      setRegErrors(nextErrors);
      if (nextErrors.username) regUserRef.current?.focus();
      else if (nextErrors.displayName) regNameRef.current?.focus();
      else if (nextErrors.password) regPwdRef.current?.focus();
      else regConfirmRef.current?.focus();
      return;
    }

    setError('');
    setRegErrors({});
    setLoading(true);
    setBusy(true);

    try {
      const res = await waitMinTransition(
        fetch('/api/social/bind-new', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            temp_token: tempToken,
            username: username.trim(),
            display_name: displayName.trim(),
            password: regPassword,
            email: regEmail.trim(),
            client_id: searchParams.get('client_id') || '',
            avatar_mode: avatarMode,
            ...(avatarMode === 'custom' && customAvatarDataUrl ? { avatar_data: customAvatarDataUrl } : {}),
          }),
        }),
        2000,
      );

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建账户失败');

      setBusy(false);
      await handleSuccessComplete('新账户创建并关联成功！');
    } catch (err) {
      setError(err instanceof Error ? err.message : '注册并关联新账号失败，请重试');
      setBusy(false);
      setLoading(false);
    }
  };

  if (loadingInfo) {
    return (
      <div aria-busy="true" className="flex flex-1 flex-col gap-4 py-2">
        <span className="sr-only" role="status">
          正在加载第三方账号资料…
        </span>
        <div className="flex items-center gap-3.5 rounded-[16px] bg-[var(--bg-sunken)]/70 p-4">
          <Skeleton variant="circular" width="44px" height="44px" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton variant="text" width="48%" height="15px" />
            <Skeleton variant="text" width="66%" height="12px" />
          </div>
        </div>
        <Skeleton variant="rectangular" width="100%" height="52px" borderRadius="8px" />
        <Skeleton variant="rectangular" width="100%" height="52px" borderRadius="8px" />
        <div className="mt-2 flex justify-end gap-3">
          <Skeleton variant="rectangular" width="84px" height="40px" borderRadius="9999px" />
          <Skeleton variant="rectangular" width="108px" height="40px" borderRadius="9999px" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col">
      {error &&
        !(
          !requires2FA &&
          ((activeTab === 'bind' && Object.values(bindErrors).some(Boolean)) ||
            (activeTab === 'register' && Object.values(regErrors).some(Boolean)))
        ) && (
        <div
          role="alert"
          className="mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
        >
          <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="mb-4 flex flex-col gap-2.5">
          <div className="flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--ok)]/25 bg-[var(--ok-soft)] px-3.5 py-2.5 text-[13px] text-[var(--ok)]">
            <Icon icon="lucide:check-circle-2" width={16} height={16} className="shrink-0" />
            <span>{success}</span>
          </div>
          {isFromMiniApp && (
            <Button
              variant="primary"
              size="md"
              onClick={() => {
                if (typeof window !== 'undefined') {
                  const wx = (window as WeChatMiniProgramWindow).wx;
                  if (wx && wx.miniProgram) {
                    wx.miniProgram.navigateBack({ delta: 1 });
                  }
                }
              }}
              className="h-10 self-end px-6"
            >
              返回微信小程序
            </Button>
          )}
        </div>
      )}

      {!requires2FA ? (
        <TabsPrimitive.Root
          value={activeTab}
          onValueChange={(v) => {
            setError('');
            setBindErrors({});
            setRegErrors({});
            setActiveTab(v as 'bind' | 'register');
          }}
          className="flex flex-1 flex-col"
        >
          <TabsPrimitive.List className="mb-5 grid grid-cols-2 border-b border-[var(--border-hairline)]">
            <TabsPrimitive.Trigger
              value="bind"
              className="cursor-pointer border-b-2 border-transparent py-2.5 text-[14px] font-medium text-[var(--ink-3)] transition-colors hover:text-[var(--ink-1)] data-[state=active]:border-[var(--accent)] data-[state=active]:font-medium data-[state=active]:text-[var(--accent)]"
            >
              绑定已有账户
            </TabsPrimitive.Trigger>
            <TabsPrimitive.Trigger
              value="register"
              className="cursor-pointer border-b-2 border-transparent py-2.5 text-[14px] font-medium text-[var(--ink-3)] transition-colors hover:text-[var(--ink-1)] data-[state=active]:border-[var(--accent)] data-[state=active]:font-medium data-[state=active]:text-[var(--accent)]"
            >
              创建全新账户
            </TabsPrimitive.Trigger>
          </TabsPrimitive.List>

          <TabsPrimitive.Content value="bind" className="flex flex-1 flex-col outline-none">
            <div className="mb-4 flex flex-wrap gap-2">
              {(
                [
                  { key: 'password', label: '密码' },
                  { key: 'email_code', label: '邮箱验证码' },
                  { key: 'sms_code', label: '短信验证码' },
                  { key: 'webauthn', label: '通行密钥' },
                ] as const
              ).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setError('');
                    setBindErrors({});
                    setIdentifier('');
                    setPassword('');
                    setBindCode('');
                    setBindTab(item.key);
                  }}
                  className={cn(
                    'cursor-pointer rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors',
                    bindTab === item.key
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/70 text-[var(--accent)]'
                      : 'border-[var(--border-hairline)] bg-transparent text-[var(--ink-2)] hover:border-[var(--border-default)] hover:text-[var(--ink-1)]',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {bindTab !== 'webauthn' ? (
              <form onSubmit={handleBindExist} noValidate className="flex flex-1 flex-col justify-between">
                <div className="flex flex-col gap-5">
                  {bindTab === 'password' && (
                    <>
                      <M3TextField
                        ref={bindIdRef}
                        label="用户名、邮箱或手机号"
                        name="username"
                        type="text"
                        autoComplete="username"
                        spellCheck={false}
                        autoCapitalize="none"
                        autoCorrect="off"
                        enterKeyHint="next"
                        value={identifier}
                        error={bindErrors.identifier}
                        onChange={(e) => {
                          setIdentifier(e.target.value);
                          if (bindErrors.identifier) {
                            setBindErrors((prev) => ({ ...prev, identifier: undefined }));
                          }
                        }}
                        autoFocus
                      />
                      <M3TextField
                        ref={bindPwdRef}
                        label="账号密码"
                        name="password"
                        type="password"
                        autoComplete="current-password"
                        enterKeyHint="done"
                        value={password}
                        error={bindErrors.password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          if (bindErrors.password) {
                            setBindErrors((prev) => ({ ...prev, password: undefined }));
                          }
                        }}
                      />
                    </>
                  )}

                  {bindTab === 'email_code' && (
                    <>
                      <M3TextField
                        ref={bindIdRef}
                        label="绑定的邮箱"
                        name="email"
                        type="email"
                        autoComplete="email"
                        spellCheck={false}
                        enterKeyHint="next"
                        value={identifier}
                        error={bindErrors.identifier}
                        onChange={(e) => {
                          setIdentifier(e.target.value);
                          if (bindErrors.identifier) {
                            setBindErrors((prev) => ({ ...prev, identifier: undefined }));
                          }
                        }}
                        autoFocus
                      />
                                <div className="flex items-start gap-2.5">
                        <div className="min-w-0 flex-1">
                          <M3TextField
                            ref={bindCodeRef}
                            label="6 位验证码"
                            name="otp"
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            enterKeyHint="done"
                            value={bindCode}
                            error={bindErrors.code}
                            onChange={(e) => {
                              setBindCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                              if (bindErrors.code) {
                                setBindErrors((prev) => ({ ...prev, code: undefined }));
                              }
                            }}
                          />
                        </div>
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={emailCountdown > 0 || sendingCode}
                          onClick={handleSendBindCode}
                          className="tnum h-14 min-w-[108px] shrink-0 rounded-[4px]"
                        >
                          {sendingCode
                            ? '发送中…'
                            : emailCountdown > 0
                              ? `${emailCountdown}s`
                              : '获取验证码'}
                        </Button>
                      </div>
                    </>
                  )}

                  {bindTab === 'sms_code' && (
                    <>
                      <M3TextField
                        ref={bindIdRef}
                        label="绑定的手机号"
                        name="tel"
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        enterKeyHint="next"
                        value={identifier}
                        error={bindErrors.identifier}
                        onChange={(e) => {
                          setIdentifier(e.target.value);
                          if (bindErrors.identifier) {
                            setBindErrors((prev) => ({ ...prev, identifier: undefined }));
                          }
                        }}
                        autoFocus
                      />
                      <div className="flex items-start gap-2.5">
                        <div className="min-w-0 flex-1">
                          <M3TextField
                            ref={bindCodeRef}
                            label="6 位验证码"
                            name="otp"
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            enterKeyHint="done"
                            value={bindCode}
                            error={bindErrors.code}
                            onChange={(e) => {
                              setBindCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                              if (bindErrors.code) {
                                setBindErrors((prev) => ({ ...prev, code: undefined }));
                              }
                            }}
                          />
                        </div>
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={smsCountdown > 0 || sendingCode}
                          onClick={handleSendBindCode}
                          className="tnum h-14 min-w-[108px] shrink-0 rounded-[4px]"
                        >
                          {sendingCode
                            ? '发送中…'
                            : smsCountdown > 0
                              ? `${smsCountdown}s`
                              : '获取验证码'}
                        </Button>
                      </div>
                    </>
                  )}

                  {(bindTab === 'email_code' || bindTab === 'sms_code') && captcha.enabled && (
                    <TurnstileWidget
                      ref={turnstileRef}
                      siteKey={captcha.siteKey}
                      action="send_code"
                      appearance={captcha.appearance}
                      onTokenChange={setTurnstileToken}
                    />
                  )}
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
                    验证并绑定
                  </Button>
                </div>
              </form>
            ) : (
              <div className="flex flex-1 flex-col justify-between py-2">
                <div className="flex items-start gap-3.5 rounded-[var(--rad-lg)] bg-[var(--bg-sunken)]/60 p-4">
                  <Icon icon="lucide:fingerprint" width={22} height={22} className="mt-0.5 shrink-0 text-[var(--accent)]" />
                  <p className="text-[13.5px] leading-[1.6] text-[var(--ink-2)]">
                    使用已有账号绑定的通行密钥（指纹、面容或安全密钥）一键完成身份验证并关联当前{getProviderName(providerParam)}身份。
                  </p>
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
                    type="button"
                    variant="primary"
                    size="md"
                    disabled={loading}
                    onClick={() => void handlePasskeyBind()}
                    className="h-10 min-w-[88px] px-6"
                  >
                    验证并绑定
                  </Button>
                </div>
              </div>
            )}
          </TabsPrimitive.Content>

          <TabsPrimitive.Content value="register" className="flex flex-1 flex-col outline-none">
            <form onSubmit={handleBindNew} noValidate className="flex flex-1 flex-col justify-between">
              <div className="flex flex-col gap-5">
                <div>
                  <M3TextField
                    ref={regUserRef}
                    label="用户名"
                    name="username"
                    type="text"
                    autoComplete="username"
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    enterKeyHint="next"
                    value={username}
                    error={regErrors.username}
                    onChange={(e) => {
                      setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''));
                      setUsernameAvailable(null);
                      if (regErrors.username) {
                        setRegErrors((prev) => ({ ...prev, username: undefined }));
                      }
                    }}
                    onBlur={handleUsernameBlur}
                  />
                  {checkingUsername && (
                    <p className="mt-1 pl-0 text-[12px] text-[var(--ink-3)]">正在检查用户名可用性…</p>
                  )}
                  {!checkingUsername && usernameAvailable === true && !regErrors.username && (
                    <p className="mt-1 flex items-center gap-1 pl-0 text-[12px] text-[var(--ok)]">
                      <Icon icon="lucide:circle-check" width={14} height={14} />
                      <span>该用户名可用</span>
                    </p>
                  )}
                  {!checkingUsername && usernameAvailable === false && !regErrors.username && (
                    <p className="mt-1 flex items-center gap-1 pl-0 text-[12px] text-[var(--err)]">
                      <Icon icon="lucide:circle-x" width={14} height={14} />
                      <span>该用户名已被占用或格式不正确</span>
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <M3TextField
                    ref={regNameRef}
                    label="显示昵称"
                    name="nickname"
                    type="text"
                    autoComplete="nickname"
                    enterKeyHint="next"
                    value={displayName}
                    error={regErrors.displayName}
                    onChange={(e) => {
                      setDisplayName(e.target.value);
                      if (regErrors.displayName) {
                        setRegErrors((prev) => ({ ...prev, displayName: undefined }));
                      }
                    }}
                  />
                  <M3TextField
                    label="绑定邮箱（选填）"
                    name="email"
                    type="email"
                    autoComplete="email"
                    spellCheck={false}
                    enterKeyHint="next"
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                  />
                </div>

                <div className="flex flex-col gap-2">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <M3TextField
                      ref={regPwdRef}
                      label="登录密码"
                      name="new-password"
                      type="password"
                      autoComplete="new-password"
                      enterKeyHint="next"
                      placeholder="至少 8 个字符"
                      value={regPassword}
                      error={regErrors.password}
                      onChange={(e) => {
                        setRegPassword(e.target.value);
                        if (regErrors.password) {
                          setRegErrors((prev) => ({ ...prev, password: undefined }));
                        }
                      }}
                    />
                    <M3TextField
                      ref={regConfirmRef}
                      label="确认密码"
                      name="confirm-password"
                      type="password"
                      autoComplete="new-password"
                      enterKeyHint="done"
                      value={regConfirmPassword}
                      error={regErrors.confirm}
                      onChange={(e) => {
                        setRegConfirmPassword(e.target.value);
                        if (regErrors.confirm) {
                          setRegErrors((prev) => ({ ...prev, confirm: undefined }));
                        }
                      }}
                    />
                  </div>
                  <PasswordStrength password={regPassword} hidePolicyHint={Boolean(regErrors.password)} />
                </div>

                <RegisterAvatarPicker
                  compact
                  socialAvatarUrl={tempInfo?.avatar}
                  socialProviderName={getProviderName(providerParam)}
                  previewName={displayName || username}
                  mode={avatarMode}
                  customDataUrl={customAvatarDataUrl}
                  onChange={({ mode, customDataUrl }) => {
                    setAvatarMode(mode);
                    setCustomAvatarDataUrl(customDataUrl);
                  }}
                  disabled={loading}
                />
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
                  创建并绑定
                </Button>
              </div>
            </form>
          </TabsPrimitive.Content>
        </TabsPrimitive.Root>
      ) : (
        <form
          onSubmit={(e) => {
            if (selectedMethod !== 'totp' && twoFactorChallengeStep === 'complete') {
              e.preventDefault();
              void handleSend2FACode(twoFactorChallengeTarget, true);
              return;
            }
            void handleBindExist(e);
          }}
          noValidate
          className="flex flex-1 flex-col justify-between"
        >
          <div className="flex flex-col gap-5">
            {twoFactorMethods.length > 1 && (
              <div className="flex flex-wrap gap-2">
                {twoFactorMethods.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setSelectedMethod(m);
                      setTwoFactorChallengeStep(m === 'totp' ? 'otp' : 'complete');
                      setTwoFactorVerifiedTarget('');
                      setTwoFactorCode('');
                      setError('');
                    }}
                    className={cn(
                      'cursor-pointer rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors',
                      selectedMethod === m
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]/70 text-[var(--accent)]'
                        : 'border-[var(--border-hairline)] bg-transparent text-[var(--ink-2)] hover:border-[var(--border-default)] hover:text-[var(--ink-1)]',
                    )}
                  >
                    {m === 'totp' ? '验证器 App' : m === 'phone' ? '短信验证' : '邮箱验证'}
                  </button>
                ))}
              </div>
            )}

            {selectedMethod !== 'totp' && twoFactorChallengeStep === 'complete' ? (
              <MaskedContactChallenge
                key={`${selectedMethod}-${twoFactorUserId}`}
                mode={selectedMethod === 'phone' ? 'phone' : 'email'}
                emailMask={twoFactorEmailMask}
                maskedEmail={maskedEmail}
                phoneMask={twoFactorPhoneMask}
                maskedPhone={maskedPhone}
                onClearError={() => setError('')}
                onStateChange={handle2FAChallengeStateChange}
              />
            ) : (
              <>
                {selectedMethod !== 'totp' && (maskedPhone || maskedEmail) && (
                  <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                    验证码已发送至{' '}
                    <span className="tnum font-medium text-[var(--ink-1)]">
                      {selectedMethod === 'phone' ? maskedPhone : maskedEmail}
                    </span>
                  </p>
                )}

                <div className="flex items-start gap-2.5">
                  <div className="min-w-0 flex-1">
                    <M3TextField
                      ref={twoFactorCodeRef}
                      label={selectedMethod === 'totp' ? '6 位动态验证码' : '6 位验证码'}
                      name="otp"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      enterKeyHint="done"
                      value={twoFactorCode}
                      onChange={(e) => setTwoFactorCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      className="tnum font-mono tracking-[0.14em]"
                      autoFocus
                    />
                  </div>
                  {selectedMethod !== 'totp' && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={twoFactorCountdown > 0 || sendingCode}
                      onClick={() => void handleSend2FACode(twoFactorVerifiedTarget, false)}
                      className="tnum h-14 min-w-[100px] shrink-0 rounded-[4px]"
                    >
                      {sendingCode ? '发送中…' : twoFactorCountdown > 0 ? `${twoFactorCountdown}s` : '重新获取'}
                    </Button>
                  )}
                </div>

                {selectedMethod !== 'totp' && (
                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setTwoFactorChallengeStep('complete');
                      }}
                      className="g-inline-link text-[13px]"
                    >
                      返回重新核对{selectedMethod === 'phone' ? '手机号' : '邮箱'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-8">
            <button
              type="button"
              onClick={() => {
                setError('');
                setRequires2FA(false);
                setTwoFactorCode('');
                setTwoFactorVerifiedTarget('');
              }}
              className="-ml-3.5 cursor-pointer rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
            >
              取消
            </button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={
                loading ||
                sendingCode ||
                (selectedMethod !== 'totp' &&
                  twoFactorChallengeStep === 'complete' &&
                  !twoFactorChallengeReady)
              }
              className="h-10 min-w-[104px] px-6"
            >
              {selectedMethod !== 'totp' && twoFactorChallengeStep === 'complete'
                ? '获取验证码'
                : '核验并绑定'}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

export default function SocialBindPage() {
  return (
    <Suspense
      fallback={
        <div aria-busy="true" className="flex flex-1 flex-col gap-4 py-2">
          <span className="sr-only" role="status">
            正在加载授权页面…
          </span>
          <Skeleton variant="rectangular" width="100%" height="64px" borderRadius="16px" />
          <Skeleton variant="rectangular" width="100%" height="52px" borderRadius="8px" />
          <Skeleton variant="rectangular" width="100%" height="52px" borderRadius="8px" />
        </div>
      }
    >
      <SocialBindContent />
    </Suspense>
  );
}
