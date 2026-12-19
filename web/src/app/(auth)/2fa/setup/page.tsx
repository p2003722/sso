'use client';

import { useState, useEffect, Suspense, type FormEvent } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import { QRCodeSVG } from 'qrcode.react';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Skeleton from '@/components/ui/Skeleton';
import { validateRedirect, navigateAfterAuth } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { useWebOTP } from '@/hooks/useWebOTP';

function Forced2FASetupForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { refreshUser } = useAuth();

  const [userId] = useState(() => searchParams.get('user_id') || '');
  const [tempToken] = useState(() => searchParams.get('temp_token') || '');
  const [redirectUrl] = useState(() => validateRedirect(searchParams.get('redirect')));

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (url.searchParams.has('temp_token') || url.searchParams.has('user_id')) {
        url.searchParams.delete('temp_token');
        url.searchParams.delete('user_id');
        window.history.replaceState({}, '', url.pathname + url.search);
      }
    }
  }, []);

  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [loading, setLoading] = useState(false);
  const [initLoading, setInitLoading] = useState(() => Boolean(userId && tempToken));
  const [totpInitLoading, setTotpInitLoading] = useState(false);
  const [error, setError] = useState(() => (!userId || !tempToken ? '缺少认证参数，请返回登录' : ''));

  const [secret, setSecret] = useState('');
  const [keyUri, setKeyUri] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);

  const [availableMethods, setAvailableMethods] = useState<string[]>([]);
  const [maskedPhone, setMaskedPhone] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');

  const [bindMode, setBindMode] = useState<'totp' | 'phone' | 'email'>('totp');
  const [inputTarget, setInputTarget] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [smsOtpTrigger, setSmsOtpTrigger] = useState(0);

  const { abort: abortWebOtp } = useWebOTP({
    active: step === 1 && bindMode === 'phone',
    triggerKey: smsOtpTrigger,
    onCode: (otpCode) => setCode(otpCode.replace(/\D/g, '').slice(0, 6)),
  });

  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (countdown > 0) {
      timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [countdown]);

  useEffect(() => {
    if (!userId || !tempToken) {
      return;
    }

    fetch(`/api/auth/2fa/methods?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}`)
      .then((res) => {
        if (!res.ok) throw new Error('获取已验证的验证通道失败');
        return res.json();
      })
      .then((data) => {
        setAvailableMethods(data.methods || []);
        setMaskedPhone(data.masked_phone || '');
        setMaskedEmail(data.masked_email || '');
        setStep(0);
        setInitLoading(false);
      })
      .catch((err) => {
        setError(err.message || '获取两步验证配置失败，请刷新页面重试');
        setInitLoading(false);
      });
  }, [userId, tempToken]);

  const initializeTOTP = () => {
    setTotpInitLoading(true);
    fetch('/api/auth/2fa/setup-init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, temp_token: tempToken }),
    })
      .then((res) => {
        if (!res.ok) throw new Error('初始化两步验证密钥失败');
        return res.json();
      })
      .then((data) => {
        setSecret(data.secret);
        setKeyUri(data.key_uri);
        setBackupCodes(data.backup_codes || []);
        setStep(1);
      })
      .catch((err) => {
        setError(err.message || '获取验证器配置失败，请刷新重试');
      })
      .finally(() => {
        setTotpInitLoading(false);
      });
  };

  const handleCopySecret = () => {
    navigator.clipboard.writeText(secret);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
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
    try {
      const res = await fetch('/api/auth/2fa/enable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId, temp_token: tempToken }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '启用失败');
      await refreshUser();
      navigateAfterAuth(router, redirectUrl, { fromLogin: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
      setLoading(false);
    }
  };

  const handleSubmitVerification = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const res = await fetch('/api/auth/2fa/setup-confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId, temp_token: tempToken, code }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '验证失败，两步验证验证码不正确');

      await refreshUser();
      navigateAfterAuth(router, redirectUrl, { fromLogin: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
      setLoading(false);
    }
  };

  const handleSendBindCode = async () => {
    if (!inputTarget) {
      setError(bindMode === 'phone' ? '请输入手机号码' : '请输入邮箱地址');
      return;
    }
    setError('');
    setSendingCode(true);
    try {
      const type = bindMode === 'phone' ? 'sms_bind_2fa' : 'email_bind_2fa';
      const res = await fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: inputTarget, type }),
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
    if (!inputTarget || !code) {
      setError('请输入完整的绑定信息和验证码');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const path = bindMode === 'phone' ? 'phone' : 'email';
      const bodyPayload =
        bindMode === 'phone'
          ? { user_id: userId, temp_token: tempToken, phone: inputTarget, code }
          : { user_id: userId, temp_token: tempToken, email: inputTarget, code };

      const res = await fetch(`/api/auth/2fa/setup-confirm/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '绑定并验证失败');
      await refreshUser();
      navigateAfterAuth(router, redirectUrl, { fromLogin: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
      setLoading(false);
    }
  };

  if (initLoading) {
    return (
      <div className="flex min-h-[280px] w-full flex-col items-center justify-center gap-3">
        <Skeleton variant="circular" width="56px" height="56px" />
        <Skeleton variant="text" width="140px" height="16px" />
        <Skeleton variant="text" width="220px" height="12px" />
      </div>
    );
  }

  if (error && secret === '' && step !== 0) {
    return (
      <div className="w-full text-center">
        <div className="mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--err-soft)] text-[var(--err)]">
          <Icon icon="lucide:alert-circle" width={24} height={24} />
        </div>
        <h1 className="text-[22px] font-semibold text-[var(--ink-1)]">初始化错误</h1>
        <p className="mt-2 mb-6 text-[14px] text-[var(--ink-2)]">{error}</p>
        <Button variant="primary" fullWidth onClick={() => router.replace('/login')}>
          返回登录
        </Button>
      </div>
    );
  }

  const titleInfo = (() => {
    if (step === 0) {
      return {
        title: '启用两步验证 (2FA)',
        subtitle: '管理员已要求所有成员启用两步验证以保障账户安全。',
        icon: 'lucide:shield-alert',
        iconTone: 'bg-[var(--accent-soft)] text-[var(--accent)]',
      };
    }
    if (step === 1 && bindMode === 'phone') {
      return {
        title: '绑定安全手机',
        subtitle: '请绑定您的手机号作为两步验证的安全认证通道。',
        icon: 'lucide:phone',
        iconTone: 'bg-[var(--accent-soft)] text-[var(--accent)]',
      };
    }
    if (step === 1 && bindMode === 'email') {
      return {
        title: '绑定安全邮箱',
        subtitle: '请绑定您的电子邮箱作为两步验证的安全认证通道。',
        icon: 'lucide:mail',
        iconTone: 'bg-[var(--accent-soft)] text-[var(--accent)]',
      };
    }
    if (step === 1 && bindMode === 'totp') {
      return {
        title: '绑定身份验证器 (TOTP)',
        subtitle: '请使用身份验证器 App 扫描下方二维码以绑定安全通道。',
        icon: 'lucide:smartphone',
        iconTone: 'bg-[var(--accent-soft)] text-[var(--accent)]',
      };
    }
    return {
      title: '验证并启用两步验证',
      subtitle: '请输入身份验证器 App 中生成的 6 位动态验证码。',
      icon: 'lucide:shield-check',
      iconTone: 'bg-[var(--ok-soft)] text-[var(--ok)]',
    };
  })();

  return (
    <div className="w-full">
      <div className={`mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full ${titleInfo.iconTone}`}>
        <Icon icon={titleInfo.icon} width={22} height={22} />
      </div>

      <h1 className="text-center text-[24px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
        {titleInfo.title}
      </h1>
      <p className="mt-1.5 mb-5 text-center text-[13.5px] leading-relaxed text-[var(--ink-2)]">
        {titleInfo.subtitle}
      </p>

      {error && (
        <div className="mb-4 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]">
          {error}
        </div>
      )}

      {step === 0 ? (
        <div className="flex flex-col gap-3">
          {(availableMethods.includes('email') || availableMethods.includes('phone')) && (
            <div className="flex flex-col gap-2 rounded-[var(--rad-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-ambient)]">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-1)]">
                <Icon icon="lucide:shield-check" width={16} height={16} className="text-[var(--ok)]" />
                <span>方式一：已验证的通道直接启用</span>
              </div>
              <p className="text-[12.5px] leading-relaxed text-[var(--ink-2)]">
                您已绑定并验证了：
                {availableMethods.includes('email') && <span className="ml-1 font-medium">[邮箱: {maskedEmail}]</span>}
                {availableMethods.includes('phone') && <span className="ml-1 font-medium">[手机: {maskedPhone}]</span>}
                。可直接开启，登录时通过验证码进行二次认证。
              </p>
              <div className="mt-1">
                <Button variant="primary" size="sm" onClick={handleDirectEnable} loading={loading} disabled={totpInitLoading}>
                  直接启用两步验证
                </Button>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-2 rounded-[var(--rad-lg)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-1)]">
              <Icon icon="lucide:smartphone" width={16} height={16} className="text-[var(--accent)]" />
              <span>设置验证器 App (TOTP)</span>
            </div>
            <p className="text-[12.5px] leading-relaxed text-[var(--ink-2)]">
              使用手机身份验证器扫描二维码绑定，生成 6 位离线动态密码（推荐）。
            </p>
            <div className="mt-1">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setBindMode('totp');
                  initializeTOTP();
                }}
                loading={totpInitLoading}
                disabled={loading}
              >
                设置并绑定验证器
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-[var(--rad-lg)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-1)]">
              <Icon icon="lucide:phone" width={16} height={16} className="text-[var(--accent)]" />
              <span>验证并绑定手机号</span>
            </div>
            <p className="text-[12.5px] leading-relaxed text-[var(--ink-2)]">
              绑定并验证您的手机号码，通过短信验证码完成两步验证核验。
            </p>
            <div className="mt-1">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setBindMode('phone');
                  setStep(1);
                  setInputTarget('');
                  setCode('');
                }}
                loading={loading}
                disabled={totpInitLoading}
              >
                去绑定手机号
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-[var(--rad-lg)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-1)]">
              <Icon icon="lucide:mail" width={16} height={16} className="text-[var(--accent)]" />
              <span>验证并绑定电子邮箱</span>
            </div>
            <p className="text-[12.5px] leading-relaxed text-[var(--ink-2)]">
              绑定并验证您的电子邮箱地址，通过邮件验证码完成两步验证核验。
            </p>
            <div className="mt-1">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setBindMode('email');
                  setStep(1);
                  setInputTarget('');
                  setCode('');
                }}
                loading={loading}
                disabled={totpInitLoading}
              >
                去绑定邮箱
              </Button>
            </div>
          </div>
        </div>
      ) : step === 1 ? (
        bindMode === 'totp' ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col items-center rounded-[var(--rad-lg)] border border-[var(--border-default)] bg-[var(--bg-sunken)] p-4">
              <div className="mb-3 inline-flex rounded-[var(--rad-lg-inner)] bg-white p-3">
                <QRCodeSVG value={keyUri} size={184} level="M" />
              </div>
              <span className="text-center text-[12px] text-[var(--ink-3)]">
                打开您的身份验证器应用并扫描上述二维码
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-[var(--ink-1)]">无法扫描？手动输入密钥：</span>
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate rounded-[var(--rad-sm)] border border-[var(--border-default)] bg-[var(--bg-sunken)] px-3 py-2 text-center font-mono text-[13px] tracking-[0.04em] text-[var(--ink-1)]">
                  {secret}
                </code>
                <Button type="button" variant="secondary" size="sm" onClick={handleCopySecret}>
                  {copied ? '已复制' : '复制'}
                </Button>
              </div>
            </div>

            <div className="rounded-[var(--rad-lg)] border border-dashed border-[var(--warn)]/50 bg-[var(--warn-soft)] p-3.5">
              <div className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-[var(--warn)]">
                <Icon icon="lucide:key-round" width={15} height={15} />
                <span>保存备份恢复码</span>
              </div>
              <p className="mb-2.5 text-[12px] leading-relaxed text-[var(--ink-2)]">
                丢失手机时备份恢复码是重获账号权限的唯一凭证，请妥善保存。
              </p>
              <div className="mb-3 flex justify-center">
                <Button type="button" variant="secondary" size="sm" onClick={handleDownloadBackupCodes}>
                  <Icon icon="lucide:download" width={14} height={14} />
                  <span>下载备份码 (.txt)</span>
                </Button>
              </div>
              <div className="tnum grid grid-cols-2 gap-1.5 text-center font-mono text-[12px]">
                {backupCodes.map((c, i) => (
                  <div
                    key={i}
                    className="rounded-[var(--rad-xs)] border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 text-[var(--ink-1)]"
                  >
                    {c}
                  </div>
                ))}
              </div>
            </div>

            <div className="flex gap-2.5">
              <Button type="button" variant="secondary" shape="pill" className="flex-1" onClick={() => setStep(0)}>
                返回选择
              </Button>
              <Button type="button" variant="primary" className="flex-1" onClick={() => setStep(2)}>
                下一步，完成验证
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleConfirmBind} className="flex flex-col gap-4">
            <Input
              label={bindMode === 'phone' ? '手机号码' : '邮箱地址'}
              name={bindMode === 'phone' ? 'tel' : 'email'}
              type={bindMode === 'phone' ? 'tel' : 'email'}
              inputMode={bindMode === 'phone' ? 'tel' : 'email'}
              autoComplete={bindMode === 'phone' ? 'tel' : 'email'}
              spellCheck={bindMode === 'phone' ? undefined : false}
              enterKeyHint="next"
              placeholder={bindMode === 'phone' ? '请输入您的手机号码' : '请输入您的邮箱地址'}
              value={inputTarget}
              onChange={(e) => setInputTarget(e.target.value.trim())}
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
                  pattern="[0-9]{6}"
                  enterKeyHint="done"
                  placeholder="请输入 6 位验证码"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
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
                {sendingCode ? '发送中…' : countdown > 0 ? `${countdown}s` : '获取验证码'}
              </Button>
            </div>

            <div className="mt-2 flex gap-2.5">
              <Button
                type="button"
                variant="secondary"
                shape="pill"
                className="flex-1"
                onClick={() => {
                  setStep(0);
                  setCode('');
                  setError('');
                }}
              >
                返回选择
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={loading}
                disabled={code.length !== 6 || !inputTarget}
                className="flex-1"
              >
                绑定并启用
              </Button>
            </div>
          </form>
        )
      ) : (
        <form onSubmit={handleSubmitVerification} className="flex flex-col gap-4">
          <div className="rounded-[var(--rad-md)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-4 text-center text-[13px] text-[var(--ink-2)]">
            请输入身份验证器中显示的 6 位验证码以确认绑定
          </div>

          <Input
            label="两步验证码"
            name="otp"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            enterKeyHint="done"
            placeholder="000000"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            required
            autoFocus
            className="tnum text-center font-mono text-[24px] tracking-[0.25em]"
          />

          <div className="flex gap-2.5">
            <Button type="button" variant="secondary" shape="pill" className="flex-1" onClick={() => setStep(1)} disabled={loading}>
              上一步
            </Button>
            <Button type="submit" variant="primary" loading={loading} disabled={code.length !== 6} className="flex-1">
              验证并启用
            </Button>
          </div>
        </form>
      )}

      <div className="mt-6 text-center text-[13px]">
        <Link href="/login" className="text-[var(--ink-3)] hover:text-[var(--ink-1)]">
          取消并返回登录
        </Link>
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
