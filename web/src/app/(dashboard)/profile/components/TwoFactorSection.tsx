'use client';

import { useState, useEffect } from 'react';
import Modal from '@/components/ui/Modal';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Select from '@/components/ui/Select';
import Spinner from '@/components/ui/Spinner';
import StepTransition from '@/components/ui/StepTransition';
import { Icon } from '@iconify/react';
import { formatWebAuthnError, base64UrlToBuffer, bufferToBase64Url, devError } from '@/lib/utils';
import { QRCodeSVG } from 'qrcode.react';

interface TwoFactorSectionProps {
  // Setup modal
  showSetupModal: boolean;
  onCloseSetupModal: () => void;
  // Disable modal
  showDisableModal: boolean;
  onCloseDisableModal: () => void;
  // Context from parent needed for rendering
  hasPassword: boolean;
  hasTOTPSecret: boolean;
  emailVerified: boolean;
  phoneVerified: boolean;
  email: string;
  phone: string;
  passkeys: { id: string; credential_id: string; display_name: string; created_at: string; last_used_at?: string }[];
  // Callbacks
  showToast: (message: string, type: 'success' | 'error') => void;
  onSuccess: () => void; // refetch data
}

export default function TwoFactorSection({
  showSetupModal,
  onCloseSetupModal,
  showDisableModal,
  onCloseDisableModal,
  hasPassword,
  hasTOTPSecret,
  emailVerified,
  phoneVerified,
  email,
  phone,
  passkeys,
  showToast,
  onSuccess,
}: TwoFactorSectionProps) {
  // ── Setup state ──
  const [twoFactorSecret, setTwoFactorSecret] = useState('');
  const [twoFactorKeyUri, setTwoFactorKeyUri] = useState('');
  const [twoFactorBackupCodes, setTwoFactorBackupCodes] = useState<string[]>([]);
  const [twoFactorVerifyCode, setTwoFactorVerifyCode] = useState('');
  const [twoFactorSetupStep, setTwoFactorSetupStep] = useState<0 | 1 | 2>(0);
  const [stepDir, setStepDir] = useState<'forward' | 'backward'>('forward');
  const [stepAnimated, setStepAnimated] = useState(false);
  const [twoFactorSetupLoading, setTwoFactorSetupLoading] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  // 绑定验证器前的安全校验状态
  const [setupVerifyPassword, setSetupVerifyPassword] = useState('');
  const [setupVerifyMethod, setSetupVerifyMethod] = useState('');
  const [setupVerifyCode, setSetupVerifyCode] = useState('');
  const [setupVerifyCountdown, setSetupVerifyCountdown] = useState(0);
  const [sendingSetupVerifyCode, setSendingSetupVerifyCode] = useState(false);

  // ── Disable state ──
  const [twoFactorDisablePassword, setTwoFactorDisablePassword] = useState('');
  const [twoFactorDisableMethod, setTwoFactorDisableMethod] = useState('');
  const [twoFactorDisableCode, setTwoFactorDisableCode] = useState('');
  const [twoFactorDisableCountdown, setTwoFactorDisableCountdown] = useState(0);
  const [sendingDisableCode, setSendingDisableCode] = useState(false);
  const [twoFactorDisableLoading, setTwoFactorDisableLoading] = useState(false);

  // ── Shared error (only one modal open at a time) ──
  const [error, setError] = useState('');

  // ── Countdown timer for disable code ──
  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (twoFactorDisableCountdown > 0) {
      timer = setTimeout(() => {
        setTwoFactorDisableCountdown((prev) => prev - 1);
      }, 1000);
    }
    return () => clearTimeout(timer);
  }, [twoFactorDisableCountdown]);

  // Setup verify countdown
  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (setupVerifyCountdown > 0) {
      timer = setTimeout(() => {
        setSetupVerifyCountdown((prev) => prev - 1);
      }, 1000);
    }
    return () => clearTimeout(timer);
  }, [setupVerifyCountdown]);

  // 打开绑定弹窗时重置为 Step 0
  const [prevShowSetupModal, setPrevShowSetupModal] = useState(showSetupModal);
  if (showSetupModal !== prevShowSetupModal) {
    setPrevShowSetupModal(showSetupModal);
    if (showSetupModal) {
      setTwoFactorSetupStep(0);
      setStepDir('forward');
      setStepAnimated(false);
      setTwoFactorVerifyCode('');
      setSetupVerifyPassword('');
      setSetupVerifyCode('');
      setSetupVerifyCountdown(0);
      setError('');

      const methods: string[] = [];
      if (hasTOTPSecret) methods.push('totp');
      if (phoneVerified && phone) methods.push('phone');
      if (emailVerified && email) methods.push('email');
      if (methods.length > 0) {
        setSetupVerifyMethod(methods[0]);
      } else {
        setSetupVerifyMethod('');
      }
    }
  }

  // 打开关闭两步验证弹窗时重置表单并自动选中首个可用验证方式
  const [prevShowDisableModal, setPrevShowDisableModal] = useState(showDisableModal);
  if (showDisableModal !== prevShowDisableModal) {
    setPrevShowDisableModal(showDisableModal);
    if (showDisableModal) {
      setTwoFactorDisablePassword('');
      setTwoFactorDisableCode('');
      setTwoFactorDisableCountdown(0);
      setError('');

      const methods: string[] = [];
      if (hasTOTPSecret) methods.push('totp');
      if (phoneVerified && phone) methods.push('phone');
      if (emailVerified && email) methods.push('email');
      if (methods.length > 0) {
        setTwoFactorDisableMethod(methods[0]);
      } else {
        setTwoFactorDisableMethod('');
      }
    }
  }

  // ── Helpers ──
  const maskEmail = (emailStr: string) => {
    const parts = emailStr.split('@');
    if (parts.length !== 2) return emailStr;
    const [name, domain] = parts;
    if (name.length <= 2) return `${name[0]}***@${domain}`;
    return `${name.substring(0, 2)}***@${domain}`;
  };

  const maskPhone = (phoneStr: string) => {
    if (phoneStr.length < 7) return phoneStr;
    return `${phoneStr.substring(0, 3)}****${phoneStr.substring(phoneStr.length - 4)}`;
  };

  // ── Handlers ──

  const handleVerifyAndStartSetup = async (verifyToken?: string) => {
    const has2FA = hasTOTPSecret || phoneVerified || emailVerified;
    if (!verifyToken) {
      if (hasPassword && !setupVerifyPassword) {
        setError('请输入账户密码');
        return;
      }
      if (has2FA && !setupVerifyCode) {
        setError('请输入验证码');
        return;
      }
    }

    setError('');
    setTwoFactorSetupLoading(true);
    try {
      const res = await fetch('/api/auth/2fa/setup-init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          password: setupVerifyPassword,
          verify_method: setupVerifyMethod,
          verify_code: setupVerifyCode,
          verify_token: verifyToken || '',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '安全验证失败');
      }
      setTwoFactorSecret(data.secret);
      setTwoFactorKeyUri(data.key_uri);
      setTwoFactorBackupCodes(data.backup_codes || []);
      setStepDir('forward');
      setStepAnimated(true);
      setTwoFactorSetupStep(1); // 验证成功，显示扫码页面
      setTwoFactorVerifyCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '安全验证失败，请重试');
    } finally {
      setTwoFactorSetupLoading(false);
    }
  };

  const handlePasskeyVerifyForSetup = async () => {
    setError('');
    try {
      const token = await handlePasskeySecurityVerify();
      await handleVerifyAndStartSetup(token);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '通行密钥验证失败');
    }
  };

  const handleSendSetupCode = async () => {
    if (!setupVerifyMethod) return;
    setError('');
    setSendingSetupVerifyCode(true);
    try {
      const res = await fetch('/api/auth/2fa/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ method: setupVerifyMethod }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码发送失败');
      }
      showToast('验证码已发送！', 'success');
      setSetupVerifyCountdown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送验证码失败，请重试');
    } finally {
      setSendingSetupVerifyCode(false);
    }
  };

  const handleConfirm2FASetup = async () => {
    if (!twoFactorVerifyCode) {
      setError('请输入验证码');
      return;
    }
    setError('');
    setTwoFactorSetupLoading(true);
    try {
      const res = await fetch('/api/auth/2fa/setup-confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ code: twoFactorVerifyCode }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码错误，请重试');
      }
      showToast('验证器绑定成功！', 'success');
      onCloseSetupModal();
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
    } finally {
      setTwoFactorSetupLoading(false);
    }
  };

  const handleSend2FADisableCode = async () => {
    if (!twoFactorDisableMethod) return;
    setError('');
    setSendingDisableCode(true);
    try {
      const res = await fetch('/api/auth/2fa/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ method: twoFactorDisableMethod }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码发送失败');
      }
      showToast('验证码已发送！', 'success');
      setTwoFactorDisableCountdown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送验证码失败，请重试');
    } finally {
      setSendingDisableCode(false);
    }
  };

  const handlePasskeySecurityVerify = async (): Promise<string> => {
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

      const assertion = await navigator.credentials.get({
        publicKey: options.publicKey,
      }) as PublicKeyCredential;

      if (!assertion) {
        throw new Error('未获取到验证签名');
      }

      const response = assertion.response as AuthenticatorAssertionResponse;
      const clientDataJSON = bufferToBase64Url(response.clientDataJSON);
      const authenticatorData = bufferToBase64Url(response.authenticatorData);
      const signature = bufferToBase64Url(response.signature);
      const userHandle = response.userHandle ? bufferToBase64Url(response.userHandle) : '';
      const rawId = bufferToBase64Url(assertion.rawId);

      const assertionResponse = {
        id: assertion.id,
        rawId: rawId,
        type: assertion.type,
        response: {
          clientDataJSON: clientDataJSON,
          authenticatorData: authenticatorData,
          signature: signature,
          userHandle: userHandle,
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
  };

  const handlePasskeyVerifyForDisable2FA = async () => {
    setError('');
    try {
      const token = await handlePasskeySecurityVerify();
      await handleDisable2FA(token);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '通行密钥验证失败');
    }
  };

  const handleDisable2FA = async (verifyToken?: string) => {
    if (!verifyToken) {
      if (hasPassword && !twoFactorDisablePassword) {
        setError('请输入当前账户密码');
        return;
      }
      if (!twoFactorDisableCode) {
        setError('请输入验证码');
        return;
      }
    }
    setError('');
    setTwoFactorDisableLoading(true);
    try {
      const res = await fetch('/api/auth/2fa/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          method: twoFactorDisableMethod,
          code: twoFactorDisableCode,
          password: twoFactorDisablePassword,
          verify_token: verifyToken || '',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '操作失败');
      }
      showToast('两步验证已关闭', 'success');
      onCloseDisableModal();
      setTwoFactorDisableCode('');
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : '关闭失败，请重试');
    } finally {
      setTwoFactorDisableLoading(false);
    }
  };

  return (
    <>
      {/* 2FA Setup Modal */}
      <Modal
        open={showSetupModal}
        onClose={onCloseSetupModal}
        title="绑定身份验证器 (TOTP)"
        preventCloseOnOverlayClick={true}
      >
        <div className="flex flex-col gap-4">
          {error && (
            <div
              role="alert"
              className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3 py-2 text-[13px] text-[var(--err)]"
            >
              {error}
            </div>
          )}

          <StepTransition stepKey={twoFactorSetupStep} direction={stepDir} animated={stepAnimated}>
          {twoFactorSetupStep === 0 ? (
            <div className="flex flex-col gap-4">
              <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                为了保障您的账户安全，绑定新身份验证器前需要先验证您的身份：
              </p>

              {passkeys.length > 0 && (
                <Button
                  type="button"
                  variant="primary-outline"
                  fullWidth
                  shape="rounded"
                  icon={<Icon icon="lucide:key-round" width={15} height={15} />}
                  onClick={handlePasskeyVerifyForSetup}
                  loading={twoFactorSetupLoading}
                >
                  使用通行密钥快速验证
                </Button>
              )}

              {hasPassword && (
                <Input
                  label="账户密码"
                  name="current-password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="请输入您的账号密码"
                  value={setupVerifyPassword}
                  onChange={(e) => setSetupVerifyPassword(e.target.value)}
                  required
                  autoFocus
                />
              )}

              {/* Method Selection */}
              {(hasTOTPSecret || phoneVerified || emailVerified) && (
                <>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
                      选择验证方式
                    </label>
                    <Select
                      options={[
                        hasTOTPSecret && { value: 'totp', label: '验证器 App' },
                        phoneVerified && phone && { value: 'phone', label: `手机短信 (${maskPhone(phone)})` },
                        emailVerified && email && { value: 'email', label: `电子邮箱 (${maskEmail(email)})` },
                      ].filter(Boolean) as { value: string; label: string }[]}
                      value={setupVerifyMethod}
                      onChange={(value) => {
                        setSetupVerifyMethod(value);
                        setSetupVerifyCode('');
                        setError('');
                      }}
                    />
                  </div>

                  {/* Verification Code Input */}
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
                      {setupVerifyMethod === 'totp' ? '动态验证码' : '6 位验证码'}
                    </label>
                    <div className="flex items-center gap-2.5">
                      <div className="min-w-0 flex-1">
                        <Input
                          type="text"
                          placeholder={setupVerifyMethod === 'totp' ? '请输入验证器 App 的 6 位动态验证码' : '请输入收到的 6 位验证码'}
                          value={setupVerifyCode}
                          onChange={(e) => setSetupVerifyCode(e.target.value)}
                          maxLength={6}
                          required
                        />
                      </div>
                      {(setupVerifyMethod === 'phone' || setupVerifyMethod === 'email') && (
                        <Button
                          type="button"
                          variant="secondary"
                          shape="rounded"
                          disabled={setupVerifyCountdown > 0 || sendingSetupVerifyCode}
                          onClick={handleSendSetupCode}
                          className="tnum h-11 min-w-[104px] shrink-0 whitespace-nowrap rounded-[8px]"
                        >
                          {sendingSetupVerifyCode ? <Spinner size="sm" /> : setupVerifyCountdown > 0 ? `${setupVerifyCountdown}s` : '获取验证码'}
                        </Button>
                      )}
                    </div>
                  </div>
                </>
              )}

              <div className="mt-2 flex items-center justify-end gap-2.5">
                <Button type="button" variant="secondary" onClick={onCloseSetupModal}>
                  取消
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => handleVerifyAndStartSetup()}
                  loading={twoFactorSetupLoading}
                  disabled={(hasPassword && !setupVerifyPassword) || ((hasTOTPSecret || phoneVerified || emailVerified) && !setupVerifyCode) || twoFactorSetupLoading}
                >
                  验证并继续
                </Button>
              </div>
            </div>
          ) : twoFactorSetupStep === 1 ? (
            <div className="flex flex-col gap-4">
              <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                通过双重身份验证（2FA）可以极大地提升您账号的安全性。配置完成后，您需要输入身份验证器生成的一次性密码才能进行登录。
              </p>

              <div className="flex flex-col items-center rounded-[var(--rad-md)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-4">
                <div className="mb-2.5 inline-flex rounded-[var(--rad-sm)] bg-white p-3 shadow-[var(--shadow-control)]">
                  <QRCodeSVG value={twoFactorKeyUri} size={180} level="M" />
                </div>
                <span className="text-center text-[12px] leading-relaxed text-[var(--ink-3)]">
                  请使用您的身份验证器应用扫描二维码。
                </span>
              </div>

              <div className="flex flex-col gap-1.5 text-[13px]">
                <span className="font-medium text-[var(--ink-1)]">无法扫描？手动输入密钥：</span>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 select-all truncate rounded-[var(--rad-sm)] border border-[var(--border-default)] bg-[var(--bg-sunken)] px-2.5 py-2 text-center font-mono text-[13px] tracking-[0.06em] text-[var(--ink-1)]">
                    {twoFactorSecret}
                  </code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    shape="rounded"
                    className="h-9 shrink-0 px-3"
                    onClick={() => {
                      navigator.clipboard.writeText(twoFactorSecret);
                      setCopiedSecret(true);
                      setTimeout(() => setCopiedSecret(false), 2000);
                    }}
                  >
                    {copiedSecret ? (
                      <span key="copied" className="inline-flex items-center gap-1">
                        <Icon icon="lucide:check" width={13} height={13} className="anim-icon-pop text-[var(--ok)]" />
                        <span>已复制</span>
                      </span>
                    ) : (
                      '复制'
                    )}
                  </Button>
                </div>
              </div>

              <div className="rounded-[var(--rad-md)] border border-dashed border-[var(--warn)]/45 bg-[var(--warn-soft)] p-3.5">
                <div className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-[var(--warn)]">
                  <Icon icon="lucide:key-round" width={15} height={15} />
                  备份恢复码（请务必保存）
                </div>
                <p className="mb-2.5 text-[12px] leading-relaxed text-[var(--ink-2)]">
                  如果您丢失了手机，备份恢复码是您重获账户访问权限的唯一手段。请将其妥善保管于安全位置。
                </p>
                <div className="mb-2.5 flex justify-center">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    shape="rounded"
                    icon={<Icon icon="lucide:download" width={14} height={14} />}
                    onClick={() => {
                      const content = `SSO Two-Factor Authentication Backup Recovery Codes\nGenerated: ${new Date().toLocaleString()}\n\nKeep these codes in a safe place. Each code can be used only once.\n\n${twoFactorBackupCodes.join('\n')}`;
                      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const link = document.createElement('a');
                      link.href = url;
                      link.download = `sso-backup-codes.txt`;
                      document.body.appendChild(link);
                      link.click();
                      document.body.removeChild(link);
                      URL.revokeObjectURL(url);
                    }}
                  >
                    下载备份码 (.txt)
                  </Button>
                </div>
                <div className="tnum grid grid-cols-2 gap-1.5 text-center font-mono text-[12px]">
                  {twoFactorBackupCodes.map((c, i) => (
                    <div
                      key={i}
                      className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-1 text-[var(--ink-1)]"
                    >
                      {c}
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-2 flex items-center justify-end gap-2.5">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setStepDir('backward');
                    setStepAnimated(true);
                    setTwoFactorSetupStep(0);
                  }}
                >
                  上一步
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    setStepDir('forward');
                    setStepAnimated(true);
                    setTwoFactorSetupStep(2);
                  }}
                >
                  下一步
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                请输入您的身份验证器应用中显示的 6 位验证码以确认绑定：
              </p>

              <Input
                label="验证码"
                type="text"
                placeholder="000000"
                value={twoFactorVerifyCode}
                onChange={(e) => setTwoFactorVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                required
                autoFocus
              />

              <div className="mt-2 flex items-center justify-end gap-2.5">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setStepDir('backward');
                    setStepAnimated(true);
                    setTwoFactorSetupStep(1);
                  }}
                  disabled={twoFactorSetupLoading}
                >
                  上一步
                </Button>
                <Button type="button" variant="primary" onClick={handleConfirm2FASetup} loading={twoFactorSetupLoading} disabled={twoFactorVerifyCode.length !== 6 || twoFactorSetupLoading}>
                  确认绑定
                </Button>
              </div>
            </div>
          )}
          </StepTransition>
        </div>
      </Modal>

      {/* 2FA Disable Modal */}
      <Modal
        open={showDisableModal}
        onClose={onCloseDisableModal}
        title="关闭两步验证"
        preventCloseOnOverlayClick={true}
      >
        <div className="flex flex-col gap-4">
          {error && (
            <div
              role="alert"
              className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3 py-2 text-[13px] text-[var(--err)]"
            >
              {error}
            </div>
          )}

          <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">
            关闭两步验证将降低您账号的安全性。为了安全起见，请输入您的账户密码并选择验证方式以确认关闭：
          </p>

          {passkeys.length > 0 && (
            <Button
              type="button"
              variant="primary-outline"
              fullWidth
              shape="rounded"
              icon={<Icon icon="lucide:key-round" width={15} height={15} />}
              onClick={handlePasskeyVerifyForDisable2FA}
              loading={twoFactorDisableLoading}
            >
              使用通行密钥快速验证
            </Button>
          )}

          {hasPassword && (
            <Input
              label="账户密码"
              name="current-password"
              type="password"
              autoComplete="current-password"
              placeholder="请输入您的账号密码"
              value={twoFactorDisablePassword}
              onChange={(e) => setTwoFactorDisablePassword(e.target.value)}
              required
              autoFocus
            />
          )}

          {/* Method Selection */}
          <div className="flex flex-col gap-1.5">
            <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
              选择验证方式
            </label>
            <Select
              options={[
                hasTOTPSecret && { value: 'totp', label: '验证器 App' },
                phoneVerified && phone && { value: 'phone', label: `手机短信 (${maskPhone(phone)})` },
                emailVerified && email && { value: 'email', label: `电子邮箱 (${maskEmail(email)})` },
              ].filter(Boolean) as { value: string; label: string }[]}
              value={twoFactorDisableMethod}
              onChange={(value) => {
                setTwoFactorDisableMethod(value);
                setTwoFactorDisableCode('');
                setError('');
              }}
            />
          </div>

          {/* Verification Code Input */}
          <div className="flex flex-col gap-1.5">
            <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
              {twoFactorDisableMethod === 'totp' ? '动态验证码' : '6 位验证码'}
            </label>
            <div className="flex items-center gap-2.5">
              <div className="min-w-0 flex-1">
                <Input
                  type="text"
                  placeholder={twoFactorDisableMethod === 'totp' ? '请输入验证器 App 的 6 位动态验证码' : '请输入收到的 6 位验证码'}
                  value={twoFactorDisableCode}
                  onChange={(e) => setTwoFactorDisableCode(e.target.value)}
                  maxLength={6}
                  required
                  autoFocus
                />
              </div>
              {(twoFactorDisableMethod === 'phone' || twoFactorDisableMethod === 'email') && (
                <Button
                  type="button"
                  variant="secondary"
                  shape="rounded"
                  disabled={twoFactorDisableCountdown > 0 || sendingDisableCode}
                  onClick={handleSend2FADisableCode}
                  className="tnum h-11 min-w-[104px] shrink-0 whitespace-nowrap rounded-[8px]"
                >
                  {sendingDisableCode ? <Spinner size="sm" /> : twoFactorDisableCountdown > 0 ? `${twoFactorDisableCountdown}s` : '获取验证码'}
                </Button>
              )}
            </div>
          </div>

          <div className="mt-2 flex items-center justify-end gap-2.5">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                onCloseDisableModal();
                setTwoFactorDisableCode('');
              }}
              disabled={twoFactorDisableLoading}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger-outline"
              onClick={() => handleDisable2FA()}
              loading={twoFactorDisableLoading}
              disabled={!twoFactorDisableCode || twoFactorDisableCode.length !== 6 || twoFactorDisableLoading}
            >
              确认关闭
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
