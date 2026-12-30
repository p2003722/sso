'use client';

import { useState, useEffect, useRef, Suspense, type FormEvent } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { QRCodeSVG } from 'qrcode.react';
import M3TextField from '@/components/ui/M3TextField';
import Button from '@/components/ui/Button';
import {
  useAuthCard,
  waitMinTransition,
  delayMs,
  AuthTransitionLink,
} from '@/contexts/AuthCardContext';
import { buildLoginBackHref, validateRedirect, navigateAfterAuth, cn } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { useWebOTP } from '@/hooks/useWebOTP';
import {
  AUTH_FLOW_KEYS,
  clearAuthTempFlow,
  loadAuthTempFlow,
  saveAuthTempFlow,
  stripSensitiveQueryParams,
} from '@/lib/auth-flow-storage';

interface AccountSummary {
  label: string;
  displayName: string;
  avatarUrl: string;
}

function Forced2FASetupForm() {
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
      saveAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR_SETUP, {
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

    const stored = loadAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR_SETUP);
    return {
      userId: urlUserId || stored?.user_id || '',
      tempToken: stored?.temp_token || '',
      rawRedirect: urlRedirect || stored?.redirect || '',
      isAddAccount: urlAddAccount || stored?.add_account === '1',
    };
  });

  const { userId, tempToken, rawRedirect, isAddAccount } = flowState;
  const redirectUrl = validateRedirect(rawRedirect);
  const loginBackHref = buildLoginBackHref({ redirect: rawRedirect, addAccount: isAddAccount });
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    stripSensitiveQueryParams(['temp_token', 'user_id']);
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [direction, setDirection] = useState<'forward' | 'backward'>('forward');
  const [exiting, setExiting] = useState(false);

  const [loading, setLoading] = useState(false);
  const [initLoading, setInitLoading] = useState(() => Boolean(userId && tempToken));
  const [totpInitLoading, setTotpInitLoading] = useState(false);
  const [error, setError] = useState(() => (!userId || !tempToken ? '缺少认证参数，请返回登录' : ''));
  const [bindFieldErrors, setBindFieldErrors] = useState<{ target?: string; code?: string }>({});

  const [secret, setSecret] = useState('');
  const [keyUri, setKeyUri] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);

  const [availableMethods, setAvailableMethods] = useState<string[]>([]);
  const [maskedPhone, setMaskedPhone] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [accountInfo, setAccountInfo] = useState<AccountSummary>({
    label: '',
    displayName: '',
    avatarUrl: '',
  });

  const [bindMode, setBindMode] = useState<'totp' | 'phone' | 'email'>('totp');
  const [inputTarget, setInputTarget] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [smsOtpTrigger, setSmsOtpTrigger] = useState(0);

  const targetRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  const { abort: abortWebOtp } = useWebOTP({
    active: step === 1 && bindMode === 'phone',
    triggerKey: smsOtpTrigger,
    onCode: (otpCode) => setCode(otpCode.replace(/\D/g, '').slice(0, 6)),
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    if (countdown > 0) {
      timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [countdown]);

  useEffect(() => {
    if (!userId || !tempToken) {
      return;
    }

    // 首帧接管跨页延续的顶部流光进度条，避免加载验证方式前闪断
    claimNavigationBusy();
    let active = true;

    fetch(
      `/api/auth/2fa/methods?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}`,
    )
      .then((res) => {
        if (!res.ok) throw new Error('获取已验证的验证通道失败');
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        setAvailableMethods(data.methods || []);
        setMaskedPhone(data.masked_phone || '');
        setMaskedEmail(data.masked_email || '');
        setAccountInfo({
          label: typeof data.account_label === 'string' ? data.account_label : '',
          displayName: typeof data.display_name === 'string' ? data.display_name : '',
          avatarUrl: typeof data.avatar_url === 'string' ? data.avatar_url : '',
        });
        setStep(0);
        setInitLoading(false);
        setBusy(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : '获取两步验证配置失败，请刷新页面重试');
        setInitLoading(false);
        setBusy(false);
      });

    return () => {
      active = false;
    };
  }, [claimNavigationBusy, setBusy, userId, tempToken]);

  useEffect(() => {
    const accountChip = accountInfo.label
      ? {
          label: accountInfo.label,
          name: accountInfo.displayName || accountInfo.label,
          avatarUrl: accountInfo.avatarUrl,
          onClick: () => void navigateWithTransition(loginBackHref, 'backward', 900),
        }
      : null;

    if (step === 0) {
      setHeaderOverride({
        title: '配置两步验证',
        subtitle: '当前策略要求启用两步验证以保障您的账号安全',
        accountChip,
      });
    } else if (step === 1 && bindMode === 'phone') {
      setHeaderOverride({
        title: '绑定安全手机',
        subtitle: '绑定并验证手机号码作为两步验证通道',
        accountChip,
      });
    } else if (step === 1 && bindMode === 'email') {
      setHeaderOverride({
        title: '绑定安全邮箱',
        subtitle: '绑定并验证电子邮箱作为两步验证通道',
        accountChip,
      });
    } else if (step === 1 && bindMode === 'totp') {
      setHeaderOverride({
        title: '绑定验证器',
        subtitle: '使用身份验证器 App 扫描二维码并妥善保存备份恢复码',
        accountChip,
      });
    } else {
      setHeaderOverride({
        title: '确认绑定',
        subtitle: '请输入身份验证器 App 生成的 6 位动态验证码',
        accountChip,
      });
    }
  }, [
    accountInfo.avatarUrl,
    accountInfo.displayName,
    accountInfo.label,
    bindMode,
    loginBackHref,
    navigateWithTransition,
    setHeaderOverride,
    step,
  ]);

  const animateStep = async (nextStep: 0 | 1 | 2, dir: 'forward' | 'backward' = 'forward') => {
    setError('');
    setBindFieldErrors({});
    setBusy(true);
    await delayMs(900);
    setDirection(dir);
    setExiting(true);
    await delayMs(180);
    setStep(nextStep);
    setExiting(false);
    setBusy(false);
  };

  const initializeTOTP = async () => {
    setError('');
    setTotpInitLoading(true);
    setBusy(true);
    try {
      const res = await waitMinTransition(
        fetch('/api/auth/2fa/setup-init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_id: userId, temp_token: tempToken }),
        }),
        1400,
      );
      if (!res.ok) throw new Error('初始化两步验证密钥失败');
      const data = await res.json();
      setSecret(data.secret);
      setKeyUri(data.key_uri);
      setBackupCodes(data.backup_codes || []);
      setDirection('forward');
      setExiting(true);
      await delayMs(180);
      setStep(1);
      setExiting(false);
      setBusy(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取验证器配置失败，请刷新重试');
      setBusy(false);
    } finally {
      setTotpInitLoading(false);
    }
  };

  const handleCopySecret = async () => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(secret);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = secret;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      setError('当前环境不支持自动复制，请长按手动复制密钥');
      return;
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadBackupCodes = () => {
    const content = `SSO Two-Factor Authentication Backup Recovery Codes\nGenerated: ${new Date().toLocaleString()}\n\nKeep these codes in a safe place. Each code can be used only once.\n\n${backupCodes.join('\n')}`;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `sso-backup-codes-${userId.slice(0, 8)}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleDirectEnable = async () => {
    setError('');
    setLoading(true);
    setBusy(true);
    try {
      const res = await waitMinTransition(
        fetch('/api/auth/2fa/enable', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user_id: userId,
            temp_token: tempToken,
            ...(rawRedirect ? { redirect: rawRedirect } : {}),
          }),
        }),
        2000,
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '启用失败');
      clearAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR_SETUP);
      if (!data.app_auth_flow) {
        await refreshUser();
      }
      navigateAfterAuth(router, redirectUrl, { fromLogin: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
      setBusy(false);
      setLoading(false);
    }
  };

  const handleSubmitVerification = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = code.trim();
    if (cleaned.length !== 6) {
      setError('请输入 6 位动态验证码');
      codeRef.current?.focus();
      return;
    }

    setError('');
    setLoading(true);
    setBusy(true);

    try {
      const res = await waitMinTransition(
        fetch('/api/auth/2fa/setup-confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user_id: userId,
            temp_token: tempToken,
            code: cleaned,
            ...(rawRedirect ? { redirect: rawRedirect } : {}),
          }),
        }),
        2000,
      );

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '验证失败，两步验证验证码不正确');

      clearAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR_SETUP);
      if (!data.app_auth_flow) {
        await refreshUser();
      }
      navigateAfterAuth(router, redirectUrl, { fromLogin: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
      setBusy(false);
      setLoading(false);
      requestAnimationFrame(() => codeRef.current?.focus());
    }
  };

  const handleSendBindCode = async () => {
    if (!inputTarget.trim()) {
      setBindFieldErrors({ target: bindMode === 'phone' ? '请输入手机号码' : '请输入邮箱地址' });
      targetRef.current?.focus();
      return;
    }
    setError('');
    setBindFieldErrors({});
    setSendingCode(true);
    try {
      const type = bindMode === 'phone' ? 'sms_bind_2fa' : 'email_bind_2fa';
      const res = await fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: inputTarget.trim(),
          type,
          user_id: userId,
          temp_token: tempToken,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '验证码发送失败');
      if (bindMode === 'phone') {
        setSmsOtpTrigger((n) => n + 1);
      }
      setCountdown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handleConfirmBind = async (e: FormEvent) => {
    e.preventDefault();
    abortWebOtp();
    const nextErrors: { target?: string; code?: string } = {};
    if (!inputTarget.trim()) {
      nextErrors.target = bindMode === 'phone' ? '请输入手机号码' : '请输入邮箱地址';
    }
    if (code.trim().length !== 6) {
      nextErrors.code = '请输入 6 位验证码';
    }
    if (nextErrors.target || nextErrors.code) {
      setBindFieldErrors(nextErrors);
      if (nextErrors.target) targetRef.current?.focus();
      else codeRef.current?.focus();
      return;
    }

    setError('');
    setBindFieldErrors({});
    setLoading(true);
    setBusy(true);
    try {
      const path = bindMode === 'phone' ? 'phone' : 'email';
      const bodyPayload =
        bindMode === 'phone'
          ? {
              user_id: userId,
              temp_token: tempToken,
              phone: inputTarget.trim(),
              code: code.trim(),
              ...(rawRedirect ? { redirect: rawRedirect } : {}),
            }
          : {
              user_id: userId,
              temp_token: tempToken,
              email: inputTarget.trim(),
              code: code.trim(),
              ...(rawRedirect ? { redirect: rawRedirect } : {}),
            };

      const res = await waitMinTransition(
        fetch(`/api/auth/2fa/setup-confirm/${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyPayload),
        }),
        2000,
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '绑定并验证失败');
      clearAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR_SETUP);
      if (!data.app_auth_flow) {
        await refreshUser();
      }
      navigateAfterAuth(router, redirectUrl, { fromLogin: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
      setBusy(false);
      setLoading(false);
    }
  };

  if (initLoading) {
    return <div className="flex-1" />;
  }

  const stepAnimClass = exiting
    ? direction === 'forward'
      ? 'anim-step-exit-forward'
      : 'anim-step-exit-backward'
    : direction === 'forward'
      ? 'anim-step-forward'
      : 'anim-step-backward';

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col">
      <div key={`${step}-${bindMode}`} className={cn('flex flex-1 flex-col', stepAnimClass)}>
        {error && step !== 2 && (
          <div
            role="alert"
            className="mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
          >
            <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {step === 0 && (
          <div className="flex flex-1 flex-col justify-between">
            <div className="m3-seg-list">
              {(availableMethods.includes('email') || availableMethods.includes('phone')) && (
                <button
                  type="button"
                  disabled={loading || totpInitLoading}
                  onClick={() => void handleDirectEnable()}
                  className="m3-seg-item flex w-full cursor-pointer items-center justify-between gap-3 bg-[var(--accent-soft)]/55 px-4 py-3.5 text-left transition-colors hover:bg-[var(--accent-soft)]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Icon icon="lucide:shield-check" width={18} height={18} className="shrink-0 text-[var(--accent)]" />
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-[var(--ink-1)]">直接启用已验证通道</div>
                      <div className="truncate text-[12px] text-[var(--ink-2)]">
                        {availableMethods.includes('email') ? `邮箱 ${maskedEmail}` : ''}
                        {availableMethods.includes('email') && availableMethods.includes('phone') ? ' · ' : ''}
                        {availableMethods.includes('phone') ? `手机 ${maskedPhone}` : ''}
                      </div>
                    </div>
                  </div>
                  <Icon icon="lucide:chevron-right" width={16} height={16} className="shrink-0 text-[var(--accent)]" />
                </button>
              )}

              <button
                type="button"
                disabled={loading || totpInitLoading}
                onClick={() => {
                  setBindMode('totp');
                  void initializeTOTP();
                }}
                className="m3-seg-item flex w-full cursor-pointer items-center justify-between gap-3 bg-[var(--bg-sunken)]/55 px-4 py-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Icon icon="lucide:smartphone" width={18} height={18} className="shrink-0 text-[var(--accent)]" />
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[var(--ink-1)]">验证器 App (TOTP)</div>
                    <div className="text-[12px] text-[var(--ink-3)]">扫码绑定离线 6 位动态密码（推荐）</div>
                  </div>
                </div>
                <Icon icon="lucide:chevron-right" width={16} height={16} className="shrink-0 text-[var(--ink-3)]" />
              </button>

              <button
                type="button"
                disabled={loading || totpInitLoading}
                onClick={() => {
                  setBindMode('phone');
                  setInputTarget('');
                  setCode('');
                  void animateStep(1, 'forward');
                }}
                className="m3-seg-item flex w-full cursor-pointer items-center justify-between gap-3 bg-[var(--bg-sunken)]/55 px-4 py-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Icon icon="lucide:phone" width={18} height={18} className="shrink-0 text-[var(--accent)]" />
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[var(--ink-1)]">绑定安全手机号</div>
                    <div className="text-[12px] text-[var(--ink-3)]">通过短信验证码完成二次核验</div>
                  </div>
                </div>
                <Icon icon="lucide:chevron-right" width={16} height={16} className="shrink-0 text-[var(--ink-3)]" />
              </button>

              <button
                type="button"
                disabled={loading || totpInitLoading}
                onClick={() => {
                  setBindMode('email');
                  setInputTarget('');
                  setCode('');
                  void animateStep(1, 'forward');
                }}
                className="m3-seg-item flex w-full cursor-pointer items-center justify-between gap-3 bg-[var(--bg-sunken)]/55 px-4 py-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Icon icon="lucide:mail" width={18} height={18} className="shrink-0 text-[var(--accent)]" />
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[var(--ink-1)]">绑定安全电子邮箱</div>
                    <div className="text-[12px] text-[var(--ink-3)]">通过邮件验证码完成二次核验</div>
                  </div>
                </div>
                <Icon icon="lucide:chevron-right" width={16} height={16} className="shrink-0 text-[var(--ink-3)]" />
              </button>
            </div>

            <div className="mt-auto flex items-center justify-end pt-8">
              <AuthTransitionLink
                href={loginBackHref}
                direction="backward"
                onClick={() => clearAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR_SETUP)}
                className="rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                取消并返回登录
              </AuthTransitionLink>
            </div>
          </div>
        )}

        {step === 1 && bindMode === 'totp' && (
          <div className="flex flex-1 flex-col justify-between gap-4">
            <div className="flex flex-col gap-4">
              <div className="flex flex-col items-start gap-4 rounded-[var(--rad-lg)] bg-[var(--bg-sunken)]/60 p-4 sm:flex-row sm:items-center">
                <div className="shrink-0 self-center rounded-[12px] bg-white p-2.5 shadow-sm sm:self-auto">
                  <QRCodeSVG value={keyUri} size={116} level="M" />
                </div>
                <div className="w-full min-w-0 flex-1 space-y-2">
                  <div className="text-[13px] font-medium text-[var(--ink-1)]">手动输入密钥</div>
                  <code className="block break-all rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--ink-1)] sm:truncate">
                    {secret}
                  </code>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void handleCopySecret()}>
                    {copied ? '已复制' : '复制密钥'}
                  </Button>
                </div>
              </div>

              <div className="rounded-[var(--rad-lg)] border border-dashed border-[var(--warn)]/45 bg-[var(--warn-soft)]/80 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--warn)]">
                    <Icon icon="lucide:key-round" width={14} height={14} />
                    <span>保存备份恢复码（仅展示一次）</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadBackupCodes}
                    className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-[var(--accent)] hover:underline"
                  >
                    <Icon icon="lucide:download" width={13} height={13} />
                    <span>下载</span>
                  </button>
                </div>
                <div className="tnum mt-2.5 grid grid-cols-2 gap-1.5 text-center font-mono text-[11.5px]">
                  {backupCodes.map((c, i) => (
                    <div
                      key={i}
                      className="rounded-[6px] bg-[var(--bg-surface)] py-1 text-[var(--ink-1)]"
                    >
                      {c}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-6">
              <button
                type="button"
                onClick={() => void animateStep(0, 'backward')}
                className="-ml-3.5 cursor-pointer rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                返回选择
              </button>
              <Button
                type="button"
                variant="primary"
                size="md"
                onClick={() => void animateStep(2, 'forward')}
                className="h-10 min-w-[88px] px-6"
              >
                下一步
              </Button>
            </div>
          </div>
        )}

        {step === 1 && bindMode !== 'totp' && (
          <form onSubmit={handleConfirmBind} noValidate className="flex flex-1 flex-col justify-between">
            <div className="flex flex-col gap-5">
              <M3TextField
                ref={targetRef}
                label={bindMode === 'phone' ? '手机号码' : '邮箱地址'}
                name={bindMode === 'phone' ? 'tel' : 'email'}
                type={bindMode === 'phone' ? 'tel' : 'email'}
                inputMode={bindMode === 'phone' ? 'tel' : 'email'}
                autoComplete={bindMode === 'phone' ? 'tel' : 'email'}
                spellCheck={bindMode === 'phone' ? undefined : false}
                enterKeyHint="next"
                value={inputTarget}
                error={bindFieldErrors.target}
                onChange={(e) => {
                  setInputTarget(e.target.value.trim());
                  if (bindFieldErrors.target) {
                    setBindFieldErrors((prev) => ({ ...prev, target: undefined }));
                  }
                }}
                autoFocus
              />

              <div className="flex items-start gap-2.5">
                <div className="min-w-0 flex-1">
                  <M3TextField
                    ref={codeRef}
                    label="6 位验证码"
                    name="otp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    enterKeyHint="done"
                    value={code}
                    error={bindFieldErrors.code}
                    onChange={(e) => {
                      setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                      if (bindFieldErrors.code) {
                        setBindFieldErrors((prev) => ({ ...prev, code: undefined }));
                      }
                    }}
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={countdown > 0 || sendingCode}
                  onClick={handleSendBindCode}
                  className="tnum h-14 min-w-[108px] shrink-0 rounded-[4px]"
                >
                  {sendingCode ? '发送中…' : countdown > 0 ? `${countdown}s` : '获取验证码'}
                </Button>
              </div>
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-8">
              <button
                type="button"
                onClick={() => {
                  setCode('');
                  void animateStep(0, 'backward');
                }}
                className="-ml-3.5 cursor-pointer rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                返回选择
              </button>
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={loading}
                className="h-10 min-w-[88px] px-6"
              >
                绑定并启用
              </Button>
            </div>
          </form>
        )}

        {step === 2 && (
          <form onSubmit={handleSubmitVerification} noValidate className="flex flex-1 flex-col justify-between">
            <div>
              <M3TextField
                ref={codeRef}
                label="6 位动态验证码"
                name="otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                enterKeyHint="done"
                value={code}
                error={error || undefined}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                  if (error) setError('');
                }}
                className="tnum font-mono tracking-[0.14em]"
                autoFocus
              />
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-8">
              <button
                type="button"
                disabled={loading}
                onClick={() => void animateStep(1, 'backward')}
                className="-ml-3.5 cursor-pointer rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
              >
                上一步
              </button>
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={loading}
                className="h-10 min-w-[88px] px-6"
              >
                验证并启用
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default function Forced2FASetupPage() {
  return (
    <Suspense>
      <Forced2FASetupForm />
    </Suspense>
  );
}
