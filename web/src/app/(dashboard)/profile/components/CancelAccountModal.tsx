'use client';

import { useState, useEffect } from 'react';
import Modal from '@/components/ui/Modal';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Spinner from '@/components/ui/Spinner';
import { Icon } from '@iconify/react';
import { formatWebAuthnError, base64UrlToBuffer, bufferToBase64Url, devError } from '@/lib/utils';
import { clearPageCache } from '@/lib/page-cache';
import { clearPrefetchPool } from '@/lib/prefetch-pool';
import { useAuth } from '@/hooks/useAuth';

interface CancelAccountModalProps {
  isOpen: boolean;
  onClose: () => void;
  email: string;
  phone: string;
  hasPassword?: boolean;
  emailVerified: boolean;
  phoneVerified: boolean;
  hasTOTPSecret: boolean;
  emailBoundAt: string | null;
  phoneBoundAt: string | null;
  createdAt: string | null;
  passkeys: { id: string }[];
  initialVerifyType: 'email' | 'sms' | 'totp';
  showToast: (message: string, type: 'success' | 'error') => void;
  onSuccess: () => void;
}

export default function CancelAccountModal({
  isOpen,
  onClose,
  email,
  phone,
  hasPassword = true,
  emailVerified,
  phoneVerified,
  hasTOTPSecret,
  emailBoundAt,
  phoneBoundAt,
  createdAt,
  passkeys,
  initialVerifyType,
  showToast,
  onSuccess,
}: CancelAccountModalProps) {
  const { refreshUser } = useAuth();
  const [cancelPassword, setCancelPassword] = useState('');
  const [cancelCode, setCancelCode] = useState('');
  const [cancelError, setCancelError] = useState('');
  const [cancelSubmitting, setCancelSubmitting] = useState(false);
  const [sendingCancelCode, setSendingCancelCode] = useState(false);
  const [cancelVerifyType, setCancelVerifyType] = useState<'email' | 'sms' | 'totp'>(initialVerifyType);
  const [cancelCountdown, setCancelCountdown] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [prevInitialVerifyType, setPrevInitialVerifyType] = useState(initialVerifyType);
  if (initialVerifyType !== prevInitialVerifyType) {
    setPrevInitialVerifyType(initialVerifyType);
    setCancelVerifyType(initialVerifyType);
  }

  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setCancelPassword('');
      setCancelCode('');
      setCancelError('');
      setCancelCountdown(0);
    }
  }

  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(() => setNowMs(Date.now()), 0);
    return () => clearTimeout(timer);
  }, [isOpen]);

  useEffect(() => {
    if (cancelCountdown <= 0) return;
    const timer = window.setTimeout(() => setCancelCountdown((prev) => prev - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cancelCountdown]);

  const isBindingTimeValid = (boundAt: string | null, creationTime: string | null) => {
    const checkTimeStr = boundAt || creationTime;
    if (!checkTimeStr) return false;
    const checkTime = new Date(checkTimeStr).getTime();
    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
    return (nowMs - checkTime) >= threeDaysMs;
  };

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

  const emailValid = emailVerified && isBindingTimeValid(emailBoundAt, createdAt);
  const phoneValid = phoneVerified && isBindingTimeValid(phoneBoundAt, createdAt);
  const totpValid = hasTOTPSecret;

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

  const handlePasskeyVerifyForCancelAccount = async () => {
    setCancelError('');
    try {
      const token = await handlePasskeySecurityVerify();
      await handleConfirmCancelAccount(token);
    } catch (err: unknown) {
      setCancelError(err instanceof Error ? err.message : '通行密钥验证失败');
    }
  };

  const handleSendCancelCode = async () => {
    const target = cancelVerifyType === 'email' ? email : phone;
    if (!target) {
      setCancelError(`未绑定${cancelVerifyType === 'email' ? '邮箱' : '手机号'}`);
      return;
    }
    setCancelError('');
    setSendingCancelCode(true);
    try {
      const res = await fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          target,
          type: cancelVerifyType === 'email' ? 'email_cancel' : 'sms_cancel',
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setCancelCountdown(60);
      } else {
        setCancelError(data.error || '验证码发送失败，请重试');
      }
    } catch {
      setCancelError('验证码发送失败，请重试');
    } finally {
      setSendingCancelCode(false);
    }
  };

  const handleConfirmCancelAccount = async (verifyToken?: string) => {
    if (!verifyToken) {
      if (hasPassword && !cancelPassword) {
        setCancelError('请输入当前密码');
        return;
      }
      if (!cancelCode) {
        setCancelError('请输入验证码');
        return;
      }
    }
    setCancelError('');
    setCancelSubmitting(true);
    try {
      const res = await fetch('/api/user/cancel-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          password: cancelPassword,
          verification_type: cancelVerifyType,
          code: cancelCode,
          verify_token: verifyToken || '',
        }),
      });
      const data = await res.json();
      if (res.ok) {
        clearPageCache();
        clearPrefetchPool();
        await refreshUser();
        showToast('注销申请提交成功，正在退出登录…', 'success');
        window.setTimeout(() => {
          onSuccess();
        }, 800);
      } else {
        setCancelError(data.error || '注销失败，请检查密码和验证码');
      }
    } catch {
      setCancelError('提交失败，请稍后重试');
    } finally {
      setCancelSubmitting(false);
    }
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="申请注销账号"
      preventCloseOnOverlayClick={true}
    >
      <div className="flex flex-col gap-4">
        <div className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-3 text-[13px] leading-relaxed text-[var(--err)]">
          <p className="mb-1.5 inline-flex items-center gap-1.5 font-semibold">
            <Icon icon="lucide:triangle-alert" width={15} height={15} />
            重要提示：
          </p>
          <ol className="list-inside list-decimal space-y-1 text-[12.5px]">
            <li>提交注销申请后，该账号将被立即停用，所有活跃会话将被强退。</li>
            <li>
              系统为您提供 <strong className="tnum font-semibold">24 小时冷静期</strong>，在此期间登录可找回并恢复账号。
            </li>
            <li>
              冷静期过后，您的所有账号信息、绑定关系和安全凭证将被<strong className="font-semibold">永久删除</strong>，不可恢复。
            </li>
          </ol>
        </div>

        {passkeys.length > 0 && (
          <Button
            type="button"
            variant="primary-outline"
            fullWidth
            size="md"
            shape="rounded"
            icon={<Icon icon="lucide:key-round" width={15} height={15} />}
            onClick={handlePasskeyVerifyForCancelAccount}
            loading={cancelSubmitting}
            disabled={!emailValid && !phoneValid && !totpValid}
          >
            使用通行密钥快速验证
          </Button>
        )}

        {cancelError && (
          <div
            role="alert"
            className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3 py-2 text-[13px] text-[var(--err)]"
          >
            {cancelError}
          </div>
        )}

        {hasPassword && (
          <Input
            label="确认当前密码"
            name="current-password"
            type="password"
            autoComplete="current-password"
            placeholder="请输入您的账号密码"
            value={cancelPassword}
            onChange={(e) => setCancelPassword(e.target.value)}
            required
            autoFocus
          />
        )}

        {/* Verification Type Selection */}
        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">验证方式</span>
          <div className="flex flex-col gap-2">
            {totpValid && (
              <label
                className={`flex cursor-pointer items-center gap-2.5 rounded-[var(--rad-sm)] border px-3.5 py-2.5 text-[13px] transition-colors duration-150 ${
                  cancelVerifyType === 'totp'
                    ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] font-medium text-[var(--ink-1)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-strong)]'
                }`}
              >
                <input
                  type="radio"
                  name="cancelVerifyType"
                  className="accent-[var(--accent)]"
                  checked={cancelVerifyType === 'totp'}
                  onChange={() => {
                    setCancelVerifyType('totp');
                    setCancelCode('');
                    setCancelError('');
                  }}
                />
                <span>验证器 App 动态验证码</span>
              </label>
            )}
            {emailValid && (
              <label
                className={`flex cursor-pointer items-center gap-2.5 rounded-[var(--rad-sm)] border px-3.5 py-2.5 text-[13px] transition-colors duration-150 ${
                  cancelVerifyType === 'email'
                    ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] font-medium text-[var(--ink-1)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-strong)]'
                }`}
              >
                <input
                  type="radio"
                  name="cancelVerifyType"
                  className="accent-[var(--accent)]"
                  checked={cancelVerifyType === 'email'}
                  onChange={() => {
                    setCancelVerifyType('email');
                    setCancelCode('');
                    setCancelError('');
                  }}
                />
                <span className="tnum">验证邮箱 ({maskEmail(email)})</span>
              </label>
            )}
            {phoneValid && (
              <label
                className={`flex cursor-pointer items-center gap-2.5 rounded-[var(--rad-sm)] border px-3.5 py-2.5 text-[13px] transition-colors duration-150 ${
                  cancelVerifyType === 'sms'
                    ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] font-medium text-[var(--ink-1)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-strong)]'
                }`}
              >
                <input
                  type="radio"
                  name="cancelVerifyType"
                  className="accent-[var(--accent)]"
                  checked={cancelVerifyType === 'sms'}
                  onChange={() => {
                    setCancelVerifyType('sms');
                    setCancelCode('');
                    setCancelError('');
                  }}
                />
                <span className="tnum">验证手机号 ({maskPhone(phone)})</span>
              </label>
            )}

            {!totpValid && !emailValid && !phoneValid && (
              <div className="flex items-start gap-2 rounded-[var(--rad-sm)] border border-[var(--warn)]/25 bg-[var(--warn-soft)] px-3 py-2.5 text-[13px] leading-relaxed text-[var(--warn)]">
                <Icon icon="lucide:triangle-alert" width={15} height={15} className="mt-[3px] shrink-0" />
                <span>
                  <strong className="font-semibold">未满足注销安全要求</strong>
                  ：为了防止账号被恶意注销，您必须启用两步验证（TOTP），或使用已绑定且验证
                  <strong className="tnum font-semibold">超过 3 天</strong>
                  的邮箱或手机号。您可以在上方先开启两步验证以继续。
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Verification Code Input */}
        {(cancelVerifyType === 'totp' || ((cancelVerifyType === 'email' && emailValid) || (cancelVerifyType === 'sms' && phoneValid))) && (
          <div className="flex items-end gap-2.5">
            <div className="min-w-0 flex-1">
              <Input
                label="验证码"
                type="text"
                placeholder="请输入 6 位验证码"
                value={cancelCode}
                onChange={(e) => setCancelCode(e.target.value.trim().slice(0, 8))}
                required
              />
            </div>
            {cancelVerifyType !== 'totp' && (
              <Button
                type="button"
                variant="secondary"
                shape="rounded"
                onClick={handleSendCancelCode}
                disabled={cancelCountdown > 0 || sendingCancelCode}
                className="tnum h-11 shrink-0 whitespace-nowrap rounded-[8px]"
              >
                {sendingCancelCode ? <Spinner size="sm" /> : cancelCountdown > 0 ? `${cancelCountdown}s` : '获取验证码'}
              </Button>
            )}
          </div>
        )}

        <div className="mt-2 flex items-center justify-end gap-2.5">
          <Button type="button" variant="secondary" onClick={onClose} disabled={cancelSubmitting}>
            取消
          </Button>
          <Button
            type="button"
            variant="danger-outline"
            onClick={() => handleConfirmCancelAccount()}
            loading={cancelSubmitting}
            disabled={cancelSubmitting || (!emailValid && !phoneValid && !totpValid)}
          >
            确认注销账号
          </Button>
        </div>
      </div>
    </Modal>
  );
}
