'use client';

import { useState, useEffect } from 'react';
import Modal from '@/components/ui/Modal';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Select from '@/components/ui/Select';
import Spinner from '@/components/ui/Spinner';
import StepTransition from '@/components/ui/StepTransition';
import { Icon } from '@iconify/react';
import SecurityStepUpForm, {
  needsSecurityStepUp,
  isSecurityVerifyExpiredError,
  runPasskeySecurityVerify,
} from './SecurityStepUpForm';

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
  const requireStepUp = needsSecurityStepUp({
    hasPassword,
    hasTOTPSecret,
    emailVerified,
    phoneVerified,
    email,
    phone,
    passkeysCount: passkeys.length,
  });

  // ── 绑定/更换弹窗状态（两步分离） ──
  const [bindStep, setBindStep] = useState<'verify' | 'bind'>(() => (requireStepUp ? 'verify' : 'bind'));
  const [bindStepDir, setBindStepDir] = useState<'forward' | 'backward'>('forward');
  const [bindStepAnimated, setBindStepAnimated] = useState(false);
  const [bindVerifyToken, setBindVerifyToken] = useState('');
  const [bindStepUpError, setBindStepUpError] = useState('');
  const [bindStepUpSession, setBindStepUpSession] = useState(0);
  const [modalInput, setModalInput] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [modalError, setModalError] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // ── 解绑弹窗状态 ──
  const [unbindPassword, setUnbindPassword] = useState('');
  const [unbindVerifyMethod, setUnbindVerifyMethod] = useState('');
  const [unbindVerifyCode, setUnbindVerifyCode] = useState('');
  const [unbindCountdown, setUnbindCountdown] = useState(0);
  const [sendingUnbindCode, setSendingUnbindCode] = useState(false);
  const [unbindLoading, setUnbindLoading] = useState(false);

  // 新绑定邮箱/手机号验证码倒计时
  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((prev) => prev - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  // 解绑验证码倒计时
  useEffect(() => {
    if (unbindCountdown <= 0) return;
    const timer = setTimeout(() => setUnbindCountdown((prev) => prev - 1), 1000);
    return () => clearTimeout(timer);
  }, [unbindCountdown]);

  // 打开绑定弹窗时重置状态
  const [prevShowBindModal, setPrevShowBindModal] = useState(showBindModal);
  if (showBindModal !== prevShowBindModal) {
    setPrevShowBindModal(showBindModal);
    if (showBindModal) {
      setBindVerifyToken('');
      setBindStepUpError('');
      setModalInput('');
      setVerificationCode('');
      setModalError('');
      setCountdown(0);
      setBindStepDir('forward');
      setBindStepAnimated(false);
      setBindStep(requireStepUp ? 'verify' : 'bind');
      setBindStepUpSession((prev) => prev + 1);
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

  // ── 脱敏辅助函数 ──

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

  // ── 绑定弹窗事件 ──

  const handleBindStepVerified = (token: string) => {
    setBindVerifyToken(token);
    setBindStepUpError('');
    setModalError('');
    setBindStepDir('forward');
    setBindStepAnimated(true);
    setBindStep('bind');
  };

  const fallbackBindToStepUp = (message: string) => {
    setBindVerifyToken('');
    setModalError('');
    setBindStepUpError(message || '安全验证凭证已过期，请重新验证身份');
    setBindStepDir('backward');
    setBindStepAnimated(true);
    setBindStep('verify');
    setBindStepUpSession((prev) => prev + 1);
  };

  // 发送新邮箱/新手机号验证码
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
        showToast('验证码已发送！', 'success');
        setCountdown(60);
      } else {
        setModalError(data.error || '验证码发送失败，请重试');
      }
    } catch {
      setModalError('验证码发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  // 第 2 步：提交新邮箱/新手机号绑定
  const handleBindSubmit = async () => {
    if (!modalInput || !verificationCode) {
      setModalError(`请填写新的${bindModalType === 'email' ? '邮箱地址' : '手机号码'}和验证码`);
      return;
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
          verify_token: bindVerifyToken,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        showToast(
          `${bindModalType === 'email' ? '邮箱' : '手机号'}${bindModalAction === 'bind' ? '绑定' : '更换'}成功！`,
          'success',
        );
        onCloseBindModal();
        onSuccess();
      } else {
        const message = data.error || '验证失败，请检查验证码';
        if (requireStepUp && isSecurityVerifyExpiredError(message)) {
          fallbackBindToStepUp(message);
          return;
        }
        setModalError(message);
      }
    } catch {
      setModalError('提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  // ── 解绑弹窗事件 ──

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

  const handlePasskeyVerifyForUnbind = async () => {
    setModalError('');
    try {
      const token = await runPasskeySecurityVerify();
      await handleUnbindSubmit(token);
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : '通行密钥验证失败');
    }
  };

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
          onSuccess();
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

  const actionLabel = bindModalAction === 'bind' ? '绑定' : '更换';
  const targetLabel = bindModalType === 'email' ? '电子邮箱' : '手机号码';
  const isBindVerifyStep = bindStep === 'verify' && requireStepUp;
  const bindModalTitle = isBindVerifyStep ? '验证您的身份' : `${actionLabel}${targetLabel}`;
  const bindModalDescription = requireStepUp
    ? isBindVerifyStep
      ? `第 1 步 / 共 2 步 · 验证通过后即可${actionLabel}${targetLabel}`
      : `第 2 步 / 共 2 步 · 填写新的${targetLabel}并完成验证码校验`
    : `填写新的${targetLabel}并完成验证码校验`;

  return (
    <>
      {/* 绑定/更换邮箱或手机号弹窗（两步分离） */}
      <Modal
        open={showBindModal}
        onClose={onCloseBindModal}
        title={bindModalTitle}
        description={bindModalDescription}
        preventCloseOnOverlayClick={true}
      >
        <StepTransition
          stepKey={isBindVerifyStep ? 'verify' : 'bind'}
          direction={bindStepDir}
          animated={bindStepAnimated}
        >
          {isBindVerifyStep ? (
            <SecurityStepUpForm
              key={bindStepUpSession}
              description={`为了保障您的账户安全，${actionLabel}${targetLabel}前，请先确认您的身份。`}
              hasPassword={hasPassword}
              hasTOTPSecret={hasTOTPSecret}
              emailVerified={emailVerified}
              phoneVerified={phoneVerified}
              email={email}
              phone={phone}
              passkeysCount={passkeys.length}
              initialError={bindStepUpError}
              onVerified={handleBindStepVerified}
              onCancel={onCloseBindModal}
              showToast={showToast}
            />
          ) : (
            <div className="flex flex-col gap-4">
              {bindVerifyToken && (
                <div className="flex items-center gap-2 rounded-[var(--rad-sm)] border border-[var(--ok)]/25 bg-[var(--ok-soft)] px-3 py-2 text-[12.5px] font-medium text-[var(--ok)]">
                  <Icon icon="lucide:shield-check" width={15} height={15} className="shrink-0" />
                  <span>身份已验证，请填写新的{targetLabel}</span>
                </div>
              )}

              {modalError && (
                <div
                  role="alert"
                  className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3 py-2 text-[13px] text-[var(--err)]"
                >
                  {modalError}
                </div>
              )}

              <Input
                label={bindModalType === 'email' ? '新邮箱地址' : '新手机号码'}
                type={bindModalType === 'email' ? 'email' : 'tel'}
                placeholder={bindModalType === 'email' ? 'example@email.com' : '请输入手机号'}
                value={modalInput}
                onChange={(e) => setModalInput(e.target.value)}
                disabled={submitting}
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
                    disabled={submitting}
                    required
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  shape="rounded"
                  onClick={() => void handleSendCode()}
                  disabled={countdown > 0 || !modalInput || sendingCode || submitting}
                  className="tnum h-11 min-w-[104px] shrink-0 whitespace-nowrap rounded-[8px]"
                >
                  {sendingCode ? <Spinner size="sm" /> : countdown > 0 ? `${countdown}s` : '获取验证码'}
                </Button>
              </div>

              <div className="mt-2 flex items-center justify-end gap-2.5">
                <Button type="button" variant="secondary" onClick={onCloseBindModal} disabled={submitting}>
                  取消
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => void handleBindSubmit()}
                  loading={submitting}
                  disabled={!modalInput || !verificationCode || submitting}
                >
                  确认绑定
                </Button>
              </div>
            </div>
          )}
        </StepTransition>
      </Modal>

      {/* 解绑 / 更换前验证弹窗 */}
      <Modal
        open={showUnbindModal}
        onClose={onCloseUnbindModal}
        title={
          unbindAction === 'change'
            ? `更换${unbindType === 'email' ? '电子邮箱' : unbindType === 'phone' ? '手机号码' : '验证器 App'}`
            : `解绑${unbindType === 'email' ? '电子邮箱' : unbindType === 'phone' ? '手机号码' : '验证器 App'}`
        }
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
                  value={unbindVerifyMethod}
                  onChange={(value) => {
                    setUnbindVerifyMethod(value);
                    setUnbindVerifyCode('');
                    setModalError('');
                  }}
                />
              </div>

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
              onClick={onCloseUnbindModal}
              disabled={unbindLoading}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger-outline"
              onClick={() => void handleUnbindSubmit()}
              loading={unbindLoading}
              disabled={
                (hasPassword && !unbindPassword) ||
                ((hasTOTPSecret || phoneVerified || emailVerified) && !unbindVerifyCode) ||
                unbindLoading
              }
            >
              {unbindAction === 'change' ? '验证并更换' : '确认解绑'}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
