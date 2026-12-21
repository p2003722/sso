'use client';

import { useState, useEffect, Suspense, type FormEvent } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { Icon } from '@iconify/react';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Spinner from '@/components/ui/Spinner';
import SegmentedControl from '@/components/ui/SegmentedControl';
import RegisterAvatarPicker, { type RegisterAvatarMode } from '@/components/auth/RegisterAvatarPicker';
import {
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

function SocialBindContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [tempToken] = useState(() => searchParams.get('temp_token') || '');
  const [providerParam] = useState(() => searchParams.get('provider') || '');
  const [redirect] = useState(() => validateRedirect(searchParams.get('redirect')));
  const isFromMiniApp = searchParams.get('from') === 'miniapp';

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const script = document.createElement('script');
      script.src = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js';
      script.async = true;
      document.body.appendChild(script);
      return () => {
        if (document.body.contains(script)) {
          document.body.removeChild(script);
        }
      };
    }
  }, []);

  const handleSuccessComplete = (msg: string) => {
    const wx = typeof window !== 'undefined' ? (window as WeChatMiniProgramWindow).wx : undefined;
    if ((wx && wx.miniProgram) || isFromMiniApp) {
      setSuccess(msg + ' 正在返回微信小程序…');
      setTimeout(() => {
        if (typeof window !== 'undefined') {
          const wxObj = (window as WeChatMiniProgramWindow).wx;
          if (wxObj && wxObj.miniProgram) {
            wxObj.miniProgram.navigateBack({ delta: 1 });
          }
        }
      }, 500);
    } else {
      setSuccess(msg + ' 即将重定向…');
      setTimeout(() => {
        navigateAfterAuth(router, redirect, { fromLogin: true });
      }, 1200);
    }
  };

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (url.searchParams.has('temp_token')) {
        url.searchParams.delete('temp_token');
        window.history.replaceState({}, '', url.pathname + url.search);
      }
    }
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

  const [requires2FA, setRequires2FA] = useState(false);
  const [twoFactorUserId, setTwoFactorUserId] = useState('');
  const [twoFactorTempToken, setTwoFactorTempToken] = useState('');
  const [twoFactorMethods, setTwoFactorMethods] = useState<string[]>([]);
  const [selectedMethod, setSelectedMethod] = useState('');
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [maskedPhone, setMaskedPhone] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [avatarMode, setAvatarMode] = useState<RegisterAvatarMode>('default');
  const [customAvatarDataUrl, setCustomAvatarDataUrl] = useState('');
  const [checkingUsername, setCheckingUsername] = useState(false);
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(null);

  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (countdown > 0) {
      timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [countdown]);

  useEffect(() => {
    if (!tempToken) {
      return;
    }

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

    fetchTempInfo();
  }, [tempToken]);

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

  const handleSend2FACode = async () => {
    setError('');
    setSendingCode(true);
    try {
      const res = await fetch('/api/auth/2fa/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: selectedMethod === 'phone' ? maskedPhone : maskedEmail,
          type: selectedMethod === 'phone' ? '2fa_sms' : '2fa_email',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '验证码发送失败');
      setCountdown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handleSendBindCode = async () => {
    if (!identifier) {
      setError(bindTab === 'email_code' ? '请输入邮箱地址' : '请输入手机号码');
      return;
    }
    setError('');
    setSendingCode(true);
    try {
      const type = bindTab === 'email_code' ? 'email_login' : 'sms_login';
      const res = await fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: identifier, type }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '验证码发送失败');
      setCountdown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handlePasskeyBind = async () => {
    setError('');
    setLoading(true);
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

      const confirmRes = await fetch(`/api/social/bind-exist/passkey/confirm?temp_token=${encodeURIComponent(tempToken)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(assertionResponse),
      });

      const data = await confirmRes.json();
      if (!confirmRes.ok) throw new Error(data.error || '验证通行密钥失败');

      handleSuccessComplete('通行密钥验证成功，绑定已完成！');
    } catch (err: unknown) {
      devError('通行密钥绑定失败:', err);
      setError(formatWebAuthnError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleBindExist = async (e: FormEvent) => {
    e.preventDefault();
    if (!requires2FA && bindTab === 'password' && (!identifier || !password)) {
      setError('请输入用户名/邮箱/手机和密码');
      return;
    }
    if (!requires2FA && (bindTab === 'email_code' || bindTab === 'sms_code') && (!identifier || !bindCode)) {
      setError(bindTab === 'email_code' ? '请输入已绑定的邮箱和验证码' : '请输入已绑定的手机号和验证码');
      return;
    }
    if (requires2FA && (!twoFactorCode || twoFactorCode.length !== 6)) {
      setError('请输入 6 位验证码');
      return;
    }

    setError('');
    setLoading(true);

    try {
      let bodyPayload: Record<string, string>;
      const clientId = searchParams.get('client_id') || '';
      if (requires2FA) {
        bodyPayload = {
          temp_token: tempToken,
          user_id: twoFactorUserId,
          two_factor_temp_token: twoFactorTempToken,
          method: selectedMethod,
          code: twoFactorCode,
          client_id: clientId,
        };
      } else if (bindTab === 'password') {
        bodyPayload = {
          temp_token: tempToken,
          identifier,
          password,
          client_id: clientId,
        };
      } else {
        bodyPayload = {
          temp_token: tempToken,
          identifier,
          code: bindCode,
          method: bindTab === 'email_code' ? 'email_login' : 'sms_login',
          client_id: clientId,
        };
      }

      const res = await fetch('/api/social/bind-exist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '绑定失败');

      if (data.requires_2fa) {
        setTwoFactorUserId(data.user_id);
        setTwoFactorTempToken(data.temp_token);
        setRequires2FA(true);

        const methodsRes = await fetch(
          `/api/auth/2fa/methods?user_id=${encodeURIComponent(data.user_id)}&temp_token=${encodeURIComponent(data.temp_token)}`,
        );
        if (methodsRes.ok) {
          const methodsData = await methodsRes.json();
          const avMethods = methodsData.methods || [];
          setTwoFactorMethods(avMethods);
          setMaskedPhone(methodsData.masked_phone || '');
          setMaskedEmail(methodsData.masked_email || '');
          if (avMethods.length > 0) setSelectedMethod(avMethods[0]);
        }
        setLoading(false);
        return;
      }

      handleSuccessComplete('账号绑定成功！');
    } catch (err) {
      setError(err instanceof Error ? err.message : '绑定已有账号失败，请重试');
      setLoading(false);
    }
  };

  const handleBindNew = async (e: FormEvent) => {
    e.preventDefault();
    if (!username || !displayName) {
      setError('用户名和昵称不能为空');
      return;
    }
    if (usernameAvailable === false) {
      setError('用户名已被占用');
      return;
    }
    if (regPassword.length < 8) {
      setError('密码长度不能少于 8 位');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }

    setError('');
    setLoading(true);

    try {
      const res = await fetch('/api/social/bind-new', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          temp_token: tempToken,
          username,
          display_name: displayName,
          password: regPassword,
          email: regEmail,
          client_id: searchParams.get('client_id') || '',
          avatar_mode: avatarMode,
          ...(avatarMode === 'custom' && customAvatarDataUrl ? { avatar_data: customAvatarDataUrl } : {}),
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建账户失败');

      handleSuccessComplete('新账户创建并关联成功！');
    } catch (err) {
      setError(err instanceof Error ? err.message : '注册并关联新账号失败，请重试');
      setLoading(false);
    }
  };

  const getProviderName = (providerKey: string) => {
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
  };

  if (loadingInfo) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16">
        <Spinner size="lg" />
        <p className="text-[13.5px] text-[var(--ink-2)]">正在加载第三方账号资料…</p>
      </div>
    );
  }

  return (
    <div className="w-full">
      <div className="mb-6 text-center">
        {tempInfo?.avatar ? (
          <div className="relative mb-3 inline-block">
            <img
              src={tempInfo.avatar}
              alt="Social Avatar"
              className="h-16 w-16 rounded-full border-2 border-[var(--accent)] object-cover"
            />
            <div className="absolute bottom-0 right-0 flex h-5 w-5 items-center justify-center rounded-full border-2 border-[var(--bg-canvas)] bg-[var(--accent)] text-[var(--accent-ink)]">
              <Icon icon="lucide:link-2" width={11} height={11} />
            </div>
          </div>
        ) : (
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
            <Icon icon="lucide:link" width={22} height={22} />
          </div>
        )}

        <h1 className="text-[22px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
          关联或注册账户
        </h1>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
          您已通过 {getProviderName(providerParam)} 身份验证。请选择绑定现有账户或直接创建新账户。
        </p>
      </div>

      {error && (
        <div className="mb-4 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]">
          {error}
        </div>
      )}

      {success && (
        <div className="mb-4 flex flex-col gap-2.5">
          <div className="flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 py-2.5 text-[13px] text-[var(--accent)]">
            <Spinner size="sm" />
            <span>{success}</span>
          </div>
          {isFromMiniApp && (
            <Button
              variant="primary"
              fullWidth
              onClick={() => {
                if (typeof window !== 'undefined') {
                  const wx = (window as WeChatMiniProgramWindow).wx;
                  if (wx && wx.miniProgram) {
                    wx.miniProgram.navigateBack({ delta: 1 });
                  }
                }
              }}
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
            setActiveTab(v as 'bind' | 'register');
          }}
        >
          <TabsPrimitive.List className="mb-5 grid grid-cols-2 border-b border-[var(--border-hairline)]">
            <TabsPrimitive.Trigger
              value="bind"
              className="cursor-pointer border-b-2 border-transparent py-2.5 text-[14px] font-medium text-[var(--ink-3)] transition-colors hover:text-[var(--ink-1)] data-[state=active]:border-[var(--accent)] data-[state=active]:font-semibold data-[state=active]:text-[var(--ink-1)]"
            >
              绑定已有账户
            </TabsPrimitive.Trigger>
            <TabsPrimitive.Trigger
              value="register"
              className="cursor-pointer border-b-2 border-transparent py-2.5 text-[14px] font-medium text-[var(--ink-3)] transition-colors hover:text-[var(--ink-1)] data-[state=active]:border-[var(--accent)] data-[state=active]:font-semibold data-[state=active]:text-[var(--ink-1)]"
            >
              创建全新账户
            </TabsPrimitive.Trigger>
          </TabsPrimitive.List>

          <TabsPrimitive.Content value="bind" className="flex flex-col gap-4 outline-none">
            {tempInfo?.avatar && (
              <div className="flex items-center gap-2 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-[12px] text-[var(--ink-2)]">
                <Icon icon="lucide:info" width={14} height={14} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
                <span>若已有账号当前使用的是默认头像，绑定后将自动同步为该{getProviderName(providerParam)}头像。</span>
              </div>
            )}
            <SegmentedControl
              options={[
                { key: 'password' as const, label: '密码验证' },
                { key: 'email_code' as const, label: '邮箱验证码' },
                { key: 'sms_code' as const, label: '短信验证码' },
                { key: 'webauthn' as const, label: '通行密钥' },
              ]}
              value={bindTab}
              onChange={(k) => {
                setError('');
                setBindTab(k);
                if (k === 'webauthn') {
                  setTimeout(() => {
                    handlePasskeyBind();
                  }, 100);
                }
              }}
              size="sm"
            />

            {bindTab !== 'webauthn' ? (
              <form onSubmit={handleBindExist} className="flex flex-col gap-4">
                {bindTab === 'password' && (
                  <>
                    <Input
                      label="账号用户名 / 邮箱 / 手机"
                      name="username"
                      type="text"
                      autoComplete="username"
                      spellCheck={false}
                      autoCapitalize="none"
                      autoCorrect="off"
                      enterKeyHint="next"
                      placeholder="请输入已有账号的登录名"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      required
                      autoFocus
                    />
                    <Input
                      label="账号密码"
                      name="password"
                      type="password"
                      autoComplete="current-password"
                      enterKeyHint="done"
                      placeholder="请输入已有账号密码"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                    />
                  </>
                )}

                {bindTab === 'email_code' && (
                  <>
                    <Input
                      label="绑定的邮箱"
                      name="email"
                      type="email"
                      autoComplete="email"
                      spellCheck={false}
                      enterKeyHint="next"
                      placeholder="请输入已有账号的邮箱"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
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
                          enterKeyHint="done"
                          placeholder="请输入 6 位邮箱验证码"
                          value={bindCode}
                          onChange={(e) => setBindCode(e.target.value)}
                          maxLength={6}
                          required
                        />
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={countdown > 0 || sendingCode}
                        onClick={handleSendBindCode}
                        className="tnum shrink-0 min-w-[100px]"
                      >
                        {sendingCode ? <Spinner size="sm" /> : countdown > 0 ? `${countdown}s` : '获取验证码'}
                      </Button>
                    </div>
                  </>
                )}

                {bindTab === 'sms_code' && (
                  <>
                    <Input
                      label="绑定的手机"
                      name="tel"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      enterKeyHint="next"
                      placeholder="请输入已有账号的手机号"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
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
                          enterKeyHint="done"
                          placeholder="请输入 6 位短信验证码"
                          value={bindCode}
                          onChange={(e) => setBindCode(e.target.value)}
                          maxLength={6}
                          required
                        />
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={countdown > 0 || sendingCode}
                        onClick={handleSendBindCode}
                        className="tnum shrink-0 min-w-[100px]"
                      >
                        {sendingCode ? <Spinner size="sm" /> : countdown > 0 ? `${countdown}s` : '获取验证码'}
                      </Button>
                    </div>
                  </>
                )}

                <Button type="submit" variant="primary" fullWidth size="lg" loading={loading} className="mt-1">
                  验证并绑定
                </Button>
              </form>
            ) : (
              <div className="flex flex-col items-center justify-center gap-3 rounded-[var(--rad-lg)] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-5 py-7 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                  <Icon icon="lucide:key-round" width={22} height={22} />
                </div>
                <div>
                  <h4 className="text-[14px] font-semibold text-[var(--ink-1)]">通行密钥免密绑定</h4>
                  <p className="mt-1 max-w-[280px] text-[12px] text-[var(--ink-2)]">
                    使用已有账户绑定的通行密钥（指纹、人脸或硬件钥匙）一键完成身份验证和绑定。
                  </p>
                </div>
                <Button type="button" variant="primary" loading={loading} onClick={handlePasskeyBind} className="min-w-[160px]">
                  一键验证并绑定
                </Button>
              </div>
            )}
          </TabsPrimitive.Content>

          <TabsPrimitive.Content value="register" className="outline-none">
            <form onSubmit={handleBindNew} className="flex flex-col gap-4">
              <RegisterAvatarPicker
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

              <div>
                <Input
                  label="用户名"
                  name="username"
                  type="text"
                  autoComplete="username"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  enterKeyHint="next"
                  placeholder="请输入您的用户名"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''));
                    setUsernameAvailable(null);
                  }}
                  onBlur={handleUsernameBlur}
                  required
                />
                {checkingUsername && (
                  <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-[var(--ink-3)]">
                    <Spinner size="sm" />
                    <span>正在检查用户名可用性…</span>
                  </p>
                )}
                {!checkingUsername && usernameAvailable === true && (
                  <p className="mt-1.5 flex items-center gap-1 text-[12px] text-[var(--ok)]">
                    <Icon icon="lucide:circle-check" width={14} height={14} />
                    <span>该用户名可用</span>
                  </p>
                )}
                {!checkingUsername && usernameAvailable === false && (
                  <p className="mt-1.5 flex items-center gap-1 text-[12px] text-[var(--err)]">
                    <Icon icon="lucide:circle-x" width={14} height={14} />
                    <span>该用户名已被占用或格式不正确</span>
                  </p>
                )}
              </div>

              <Input
                label="显示昵称"
                name="nickname"
                type="text"
                autoComplete="nickname"
                enterKeyHint="next"
                placeholder="请输入您的显示昵称"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
              />

              <Input
                label="绑定邮箱"
                name="email"
                type="email"
                autoComplete="email"
                spellCheck={false}
                enterKeyHint="next"
                placeholder="您的注册邮箱地址"
                value={regEmail}
                onChange={(e) => setRegEmail(e.target.value)}
              />

              <Input
                label="登录密码"
                name="new-password"
                type="password"
                autoComplete="new-password"
                enterKeyHint="next"
                placeholder="设置登录密码（不少于 8 位）"
                value={regPassword}
                onChange={(e) => setRegPassword(e.target.value)}
                required
              />

              <Input
                label="确认登录密码"
                name="confirm-password"
                type="password"
                autoComplete="new-password"
                enterKeyHint="done"
                placeholder="再次输入以确认您的密码"
                value={regConfirmPassword}
                onChange={(e) => setRegConfirmPassword(e.target.value)}
                required
              />

              <Button type="submit" variant="primary" fullWidth size="lg" loading={loading} className="mt-1">
                创建并绑定
              </Button>
            </form>
          </TabsPrimitive.Content>
        </TabsPrimitive.Root>
      ) : (
        <form onSubmit={handleBindExist} className="flex flex-col gap-4">
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--ink-1)]">两步验证 (2FA) 核验</h3>
            <p className="mt-1 text-[12.5px] text-[var(--ink-2)]">
              您的已有账号开启了两步验证保护，请输入安全验证码完成授权绑定。
            </p>
          </div>

          {twoFactorMethods.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {twoFactorMethods.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setSelectedMethod(m);
                    setTwoFactorCode('');
                    setError('');
                  }}
                  className={cn(
                    'cursor-pointer rounded-[var(--rad-xs)] border px-3 py-1.5 text-[12px] font-medium transition-colors',
                    selectedMethod === m
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-strong)]',
                  )}
                >
                  {m === 'totp' ? '验证器 App' : m === 'phone' ? '短信验证' : '邮箱验证'}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Input
                label={selectedMethod === 'totp' ? '动态验证码' : '6 位验证码'}
                name="otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                enterKeyHint="done"
                placeholder={selectedMethod === 'totp' ? '请输入 6 位动态验证码' : '请输入收到的 6 位验证码'}
                value={twoFactorCode}
                onChange={(e) => setTwoFactorCode(e.target.value)}
                maxLength={6}
                required
                autoFocus
              />
            </div>
            {selectedMethod !== 'totp' && (
              <Button
                type="button"
                variant="secondary"
                disabled={countdown > 0 || sendingCode}
                onClick={handleSend2FACode}
                className="tnum shrink-0 min-w-[100px]"
              >
                {sendingCode ? <Spinner size="sm" /> : countdown > 0 ? `${countdown}s` : '获取验证码'}
              </Button>
            )}
          </div>

          <div className="mt-2 flex gap-2.5">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setError('');
                setRequires2FA(false);
                setTwoFactorCode('');
              }}
              className="flex-1"
            >
              取消
            </Button>
            <Button type="submit" variant="primary" loading={loading} disabled={twoFactorCode.length !== 6 || loading} className="flex-1">
              核验并绑定
            </Button>
          </div>
        </form>
      )}

      <div className="mt-6 text-center text-[13px] text-[var(--ink-2)]">
        想直接返回登录？{' '}
        <Link href="/login" className="font-medium text-[var(--accent)] hover:underline">
          返回登录页面
        </Link>
      </div>
    </div>
  );
}

export default function SocialBindPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col items-center justify-center gap-3 py-16">
          <Spinner size="lg" />
          <p className="text-[13.5px] text-[var(--ink-2)]">正在加载授权页面…</p>
        </div>
      }
    >
      <SocialBindContent />
    </Suspense>
  );
}
