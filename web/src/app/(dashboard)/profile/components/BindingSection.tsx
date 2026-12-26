'use client';

import { useState, useEffect } from 'react';
import Modal from '@/components/ui/Modal';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Select from '@/components/ui/Select';
import Spinner from '@/components/ui/Spinner';
import { Icon } from '@iconify/react';
import { formatWebAuthnError, base64UrlToBuffer, bufferToBase64Url, devError } from '@/lib/utils';

interface BindingSectionProps {
  // Bind modal
  showBindModal: boolean;
  onCloseBindModal: () => void;
  bindModalType: 'email' | 'phone';
  bindModalAction: 'bind' | 'change';
  // Unbind modal
  showUnbindModal: boolean;
  onCloseUnbindModal: () => void;
  unbindType: 'email' | 'phone' | 'totp';
  unbindAction: 'unbind' | 'change';
  // Context from parent
  hasPassword: boolean;
  hasTOTPSecret: boolean;
  emailVerified: boolean;
  phoneVerified: boolean;
  email: string;
  phone: string;
  passkeys: { id: string }[];
  // Callbacks
  showToast: (message: string, type: 'success' | 'error') => void;
  onSuccess: () => void; // refetch data
  // For unbind 'change' action that opens 2FA setup or new bind modal
  onUnbindChangeComplete: (type: 'email' | 'phone' | 'totp') => void;
}

export default function BindingSection({
  showBindModal,
  onCloseBindModal,
  bindModalType,
  bindModalAction,
  showUnbindModal,
  onCloseUnbindModal,
  unbindType,
  unbindAction,
  hasPassword,
  hasTOTPSecret,
  emailVerified,
  phoneVerified,
  email,
  phone,
  passkeys,
  showToast,
  onSuccess,
  onUnbindChangeComplete,
}: BindingSectionProps) {
  // ── Bind Modal State ──
  const [modalInput, setModalInput] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [modalPassword, setModalPassword] = useState('');
  const [modalError, setModalError] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [bindVerifyMethod, setBindVerifyMethod] = useState('');
  const [bindVerifyCode, setBindVerifyCode] = useState('');
  const [bindVerifyCountdown, setBindVerifyCountdown] = useState(0);
  const [sendingBindVerifyCode, setSendingBindVerifyCode] = useState(false);

  // ── Unbind Modal State ──
  const [unbindPassword, setUnbindPassword] = useState('');
  const [unbindVerifyMethod, setUnbindVerifyMethod] = useState('');
  const [unbindVerifyCode, setUnbindVerifyCode] = useState('');
  const [unbindCountdown, setUnbindCountdown] = useState(0);
  const [sendingUnbindCode, setSendingUnbindCode] = useState(false);
  const [unbindLoading, setUnbindLoading] = useState(false);

  // ── Effects ──

  // Bind verify countdown
  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (bindVerifyCountdown > 0) {
      timer = setTimeout(() => setBindVerifyCountdown(prev => prev - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [bindVerifyCountdown]);

  // Unbind verify countdown
  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (unbindCountdown > 0) {
      timer = setTimeout(() => setUnbindCountdown(prev => prev - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [unbindCountdown]);

  // 打开绑定弹窗时重置状态
  const [prevShowBindModal, setPrevShowBindModal] = useState(showBindModal);
  if (showBindModal !== prevShowBindModal) {
    setPrevShowBindModal(showBindModal);
    if (showBindModal) {
      setModalInput('');
      setVerificationCode('');
      setModalPassword('');
      setModalError('');
      setCountdown(0);
      setBindVerifyCode('');
      setBindVerifyCountdown(0);
      const methods: string[] = [];
      if (hasTOTPSecret) methods.push('totp');
      if (phoneVerified && phone) methods.push('phone');
      if (emailVerified && email) methods.push('email');
      if (methods.length > 0) setBindVerifyMethod(methods[0]);
      else setBindVerifyMethod('');
    }
  }

  // 打开解绑弹窗时重置状态
  const [prevShowUnbindModal, setPrevShowUnbindModal] = useState(showUnbindModal);
  if (showUnbindModal !== prevShowUnbindModal) {
    setPrevShowUnbindModal(showUnbindModal);
    if (showUnbindModal) {
      setUnbindPassword('');
      setUnbindVerifyCode('');
      setUnbindCountdown(0);
      setModalError('');
      const methods: string[] = [];
      if (hasTOTPSecret) methods.push('totp');
      if (phoneVerified && phone) methods.push('phone');
      if (emailVerified && email) methods.push('email');
      if (methods.length > 0) setUnbindVerifyMethod(methods[0]);
      else setUnbindVerifyMethod('');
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

  // Send verification code for the new email/phone
  const handleSendCode = async () => {
    if (!modalInput) {
      setModalError(`请输入要绑定的${bindModalType === 'email' ? '邮箱地址' : '手机号'}`);
      return;
    }
    setModalError('');
    setSendingCode(true);
    try {
      const res = await fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          target: modalInput,
          type: bindModalType === 'email' ? 'email_verify' : 'phone_verify',
        }),
      });
      const data = await res.json();
      if (res.ok) {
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
      } else {
        setModalError(data.error || '验证码发送失败，请重试');
      }
    } catch {
      setModalError('验证码发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  // Send 2FA verify code for bind modal
  const handleSendBindVerifyCode = async () => {
    if (!bindVerifyMethod) return;
    setModalError('');
    setSendingBindVerifyCode(true);
    try {
      const res = await fetch('/api/auth/2fa/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ method: bindVerifyMethod }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码发送失败');
      }
      showToast('两步验证码已发送！', 'success');
      setBindVerifyCountdown(60);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '发送两步验证码失败，请重试');
    } finally {
      setSendingBindVerifyCode(false);
    }
  };

  // Passkey quick verify for bind
  const handlePasskeyVerifyForBind = async () => {
    if (!modalInput || !verificationCode) {
      setModalError('请先输入新绑定的账号及收到的验证码');
      return;
    }
    setModalError('');
    try {
      const token = await handlePasskeySecurityVerify();
      await handleVerifyAndBind(token);
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : '通行密钥验证失败');
    }
  };

  // Submit Bind / Change Verification
  const handleVerifyAndBind = async (verifyToken?: string) => {
    if (!verifyToken) {
      const has2FA = hasTOTPSecret || phoneVerified || emailVerified;
      if (!modalInput || !verificationCode || (hasPassword && !modalPassword) || (has2FA && !bindVerifyCode)) {
        setModalError('请填写完整的内容（包括两步验证码及账户密码）');
        return;
      }
    }
    setModalError('');
    setSubmitting(true);

    try {
      const endpoint = bindModalType === 'email' ? '/api/user/bind-email' : '/api/user/bind-phone';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          [bindModalType]: modalInput,
          code: verificationCode,
          password: modalPassword,
          verify_method: bindVerifyMethod,
          verify_code: bindVerifyCode,
          verify_token: verifyToken || '',
        }),
      });
      const data = await res.json();
      if (res.ok) {
        showToast(`${bindModalType === 'email' ? '邮箱' : '手机号'}${bindModalAction === 'bind' ? '绑定' : '更换'}成功！`, 'success');
        onCloseBindModal();
        onSuccess();
      } else {
        setModalError(data.error || '验证失败，请检查验证码或密码');
      }
    } catch {
      setModalError('提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  // Send 2FA verify code for unbind modal
  const handleSendUnbindCode = async () => {
    if (!unbindVerifyMethod) return;
    setModalError('');
    setSendingUnbindCode(true);
    try {
      const res = await fetch('/api/auth/2fa/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ method: unbindVerifyMethod }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码发送失败');
      }
      showToast('验证码已发送！', 'success');
      setUnbindCountdown(60);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '发送验证码失败，请重试');
    } finally {
      setSendingUnbindCode(false);
    }
  };

  // Passkey quick verify for unbind
  const handlePasskeyVerifyForUnbind = async () => {
    setModalError('');
    try {
      const token = await handlePasskeySecurityVerify();
      await handleUnbindSubmit(token);
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : '通行密钥验证失败');
    }
  };

  // Submit Unbind
  const handleUnbindSubmit = async (verifyToken?: string) => {
    if (!verifyToken) {
      if (hasPassword && !unbindPassword) {
        setModalError('请输入当前账户密码');
        return;
      }

      const has2FA = hasTOTPSecret || phoneVerified || emailVerified;
      if (has2FA && !unbindVerifyCode) {
        setModalError('请输入两步验证码');
        return;
      }
    }

    setModalError('');
    setUnbindLoading(true);
    const label = unbindType === 'email' ? '邮箱' : unbindType === 'phone' ? '手机号' : '验证器 App';
    try {
      const res = await fetch(`/api/user/unbind-${unbindType}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: unbindPassword,
          verify_method: unbindVerifyMethod,
          verify_code: unbindVerifyCode,
          verify_token: verifyToken || '',
        }),
        credentials: 'include',
      });
      const data = await res.json();
      if (res.ok) {
        if (unbindAction === 'change') {
          showToast(`旧${label}已验证解绑，请配置新绑定`, 'success');
          onCloseUnbindModal();
          onUnbindChangeComplete(unbindType);
        } else {
          showToast(`${label}解绑成功`, 'success');
          onCloseUnbindModal();
          onSuccess();
        }
      } else {
        setModalError(data.error || `${label}解绑失败`);
      }
    } catch {
      setModalError(`${label}解绑失败，请稍后重试`);
    } finally {
      setUnbindLoading(false);
    }
  };

  // ── JSX ──

  return (
    <>
      {/* Bind/Change Verification Modal */}
      <Modal
        open={showBindModal}
        onClose={onCloseBindModal}
        title={`${bindModalAction === 'bind' ? '绑定' : '更换'}${bindModalType === 'email' ? '电子邮箱' : '手机号码'}`}
        preventCloseOnOverlayClick={true}
      >
        <div className="flex flex-col gap-4">
          {modalError && (
            <div
              role="alert"
              className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3 py-2 text-[13px] text-[var(--err)]"
            >
              {modalError}
            </div>
          )}

          <Input
            label={bindModalType === 'email' ? '邮箱地址' : '手机号码'}
            type={bindModalType === 'email' ? 'email' : 'tel'}
            placeholder={bindModalType === 'email' ? 'example@email.com' : '请输入手机号'}
            value={modalInput}
            onChange={(e) => setModalInput(e.target.value)}
            required
            autoFocus
          />

          <div className="flex items-end gap-2.5">
            <div className="min-w-0 flex-1">
              <Input
                label="验证码"
                type="text"
                placeholder="6 位验证码"
                value={verificationCode}
                onChange={(e) => setVerificationCode(e.target.value)}
                required
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              shape="rounded"
              onClick={handleSendCode}
              disabled={countdown > 0 || !modalInput || sendingCode}
              className="tnum h-11 shrink-0 whitespace-nowrap rounded-[8px]"
            >
              {sendingCode ? <Spinner size="sm" /> : countdown > 0 ? `${countdown}s` : '获取验证码'}
            </Button>
          </div>

          {passkeys.length > 0 && (
            <Button
              type="button"
              variant="primary-outline"
              fullWidth
              shape="rounded"
              icon={<Icon icon="lucide:key-round" width={15} height={15} />}
              onClick={handlePasskeyVerifyForBind}
              loading={submitting}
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
              placeholder="请输入当前账户密码以确认身份"
              value={modalPassword}
              onChange={(e) => setModalPassword(e.target.value)}
              required
            />
          )}

          {/* 2FA verification section */}
          {(hasTOTPSecret || phoneVerified || emailVerified) && (
            <>
              {/* Method Selection */}
              <div className="flex flex-col gap-1.5">
                <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
                  选择两步验证方式
                </label>
                <Select
                  options={[
                    hasTOTPSecret && { value: 'totp', label: '验证器 App' },
                    phoneVerified && phone && { value: 'phone', label: `手机短信 (${maskPhone(phone)})` },
                    emailVerified && email && { value: 'email', label: `电子邮箱 (${maskEmail(email)})` },
                  ].filter(Boolean) as { value: string; label: string }[]}
                  value={bindVerifyMethod}
                  onChange={(value) => {
                    setBindVerifyMethod(value);
                    setBindVerifyCode('');
                    setModalError('');
                  }}
                />
              </div>

              {/* Verification Code Input */}
              <div className="flex flex-col gap-1.5">
                <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
                  {bindVerifyMethod === 'totp' ? '两步验证动态码' : '两步验证码'}
                </label>
                <div className="flex items-center gap-2.5">
                  <div className="min-w-0 flex-1">
                    <Input
                      type="text"
                      placeholder={bindVerifyMethod === 'totp' ? '请输入验证器 App 的 6 位动态验证码' : '请输入收到的 6 位验证码'}
                      value={bindVerifyCode}
                      onChange={(e) => setBindVerifyCode(e.target.value)}
                      maxLength={6}
                      required
                    />
                  </div>
                  {(bindVerifyMethod === 'phone' || bindVerifyMethod === 'email') && (
                    <Button
                      type="button"
                      variant="secondary"
                      shape="rounded"
                      disabled={bindVerifyCountdown > 0 || sendingBindVerifyCode}
                      onClick={handleSendBindVerifyCode}
                      className="tnum h-11 min-w-[104px] shrink-0 whitespace-nowrap rounded-[8px]"
                    >
                      {sendingBindVerifyCode ? <Spinner size="sm" /> : bindVerifyCountdown > 0 ? `${bindVerifyCountdown}s` : '获取验证码'}
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}

          <div className="mt-2 flex items-center justify-end gap-2.5">
            <Button type="button" variant="secondary" onClick={onCloseBindModal} disabled={submitting}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => handleVerifyAndBind()}
              loading={submitting}
              disabled={!modalInput || !verificationCode || (hasPassword && !modalPassword) || ((hasTOTPSecret || phoneVerified || emailVerified) && !bindVerifyCode) || submitting}
            >
              验证并绑定
            </Button>
          </div>
        </div>
      </Modal>

      {/* Unbind / Switch Verify Modal */}
      <Modal
        open={showUnbindModal}
        onClose={() => {
          onCloseUnbindModal();
        }}
        title={unbindAction === 'change' ? `更换${unbindType === 'email' ? '电子邮箱' : unbindType === 'phone' ? '手机号码' : '验证器 App'}` : `解绑${unbindType === 'email' ? '电子邮箱' : unbindType === 'phone' ? '手机号码' : '验证器 App'}`}
        preventCloseOnOverlayClick={true}
      >
        <div className="flex flex-col gap-4">
          {modalError && (
            <div
              role="alert"
              className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3 py-2 text-[13px] text-[var(--err)]"
            >
              {modalError}
            </div>
          )}

          <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">
            {unbindAction === 'change'
              ? '为了安全起见，更换绑定需要先验证您当前的账户密码以及任意一种已启用的两步验证方式。'
              : '解绑后该方式将无法用于登录或接收验证码。为了安全起见，请输入您的账户密码及任意一种两步验证方式以确认解绑：'}
          </p>

          {passkeys.length > 0 && (
            <Button
              type="button"
              variant="primary-outline"
              fullWidth
              shape="rounded"
              icon={<Icon icon="lucide:key-round" width={15} height={15} />}
              onClick={handlePasskeyVerifyForUnbind}
              loading={unbindLoading}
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
              value={unbindPassword}
              onChange={(e) => setUnbindPassword(e.target.value)}
              required
              autoFocus
            />
          )}

          {/* 2FA verification section */}
          {(hasTOTPSecret || phoneVerified || emailVerified) && (
            <>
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
                  value={unbindVerifyMethod}
                  onChange={(value) => {
                    setUnbindVerifyMethod(value);
                    setUnbindVerifyCode('');
                    setModalError('');
                  }}
                />
              </div>

              {/* Verification Code Input */}
              <div className="flex flex-col gap-1.5">
                <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
                  {unbindVerifyMethod === 'totp' ? '动态验证码' : '6 位验证码'}
                </label>
                <div className="flex items-center gap-2.5">
                  <div className="min-w-0 flex-1">
                    <Input
                      type="text"
                      placeholder={unbindVerifyMethod === 'totp' ? '请输入验证器 App 的 6 位动态验证码' : '请输入收到的 6 位验证码'}
                      value={unbindVerifyCode}
                      onChange={(e) => setUnbindVerifyCode(e.target.value)}
                      maxLength={6}
                      required
                    />
                  </div>
                  {(unbindVerifyMethod === 'phone' || unbindVerifyMethod === 'email') && (
                    <Button
                      type="button"
                      variant="secondary"
                      shape="rounded"
                      disabled={unbindCountdown > 0 || sendingUnbindCode}
                      onClick={handleSendUnbindCode}
                      className="tnum h-11 min-w-[104px] shrink-0 whitespace-nowrap rounded-[8px]"
                    >
                      {sendingUnbindCode ? <Spinner size="sm" /> : unbindCountdown > 0 ? `${unbindCountdown}s` : '获取验证码'}
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}

          <div className="mt-2 flex items-center justify-end gap-2.5">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                onCloseUnbindModal();
              }}
              disabled={unbindLoading}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger-outline"
              onClick={() => handleUnbindSubmit()}
              loading={unbindLoading}
              disabled={(hasPassword && !unbindPassword) || ((hasTOTPSecret || phoneVerified || emailVerified) && !unbindVerifyCode) || unbindLoading}
            >
              {unbindAction === 'change' ? '验证并更换' : '确认解绑'}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
