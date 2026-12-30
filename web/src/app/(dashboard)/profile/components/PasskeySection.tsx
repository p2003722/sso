'use client';

import { useState } from 'react';
import Modal from '@/components/ui/Modal';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import StepTransition from '@/components/ui/StepTransition';
import { Icon } from '@iconify/react';
import { parseUA, formatWebAuthnError, base64UrlToBuffer, bufferToBase64Url, devError } from '@/lib/utils';
import type { Passkey } from '@/types';
import SecurityStepUpForm, {
  needsSecurityStepUp,
  isSecurityVerifyExpiredError,
} from './SecurityStepUpForm';

interface PasskeySectionProps {
  showManageModal: boolean;
  onCloseManageModal: () => void;
  hasPassword: boolean;
  hasTOTPSecret: boolean;
  emailVerified: boolean;
  phoneVerified: boolean;
  email: string;
  phone: string;
  passkeys: Passkey[];
  showToast: (message: string, type: 'success' | 'error') => void;
  onSuccess: () => void;
  initialRegMethod: string;
}

/**
 * 通行密钥管理弹窗（严格两步分离）：
 * - 第 1 步「验证您的身份」：通行密钥或密码 + 两步验证，签发 5 分钟短效凭证
 * - 第 2 步「管理通行密钥」：干净展示已绑定设备列表（行内确认删除）与新增设备绑定表单
 */
export default function PasskeySection({
  showManageModal,
  onCloseManageModal,
  hasPassword,
  hasTOTPSecret,
  emailVerified,
  phoneVerified,
  email,
  phone,
  passkeys,
  showToast,
  onSuccess,
  initialRegMethod,
}: PasskeySectionProps) {
  const requireStepUp = needsSecurityStepUp({
    hasPassword,
    hasTOTPSecret,
    emailVerified,
    phoneVerified,
    email,
    phone,
    passkeysCount: passkeys.length,
  });

  const [step, setStep] = useState<'verify' | 'manage'>(() => (requireStepUp ? 'verify' : 'manage'));
  const [stepDir, setStepDir] = useState<'forward' | 'backward'>('forward');
  const [stepAnimated, setStepAnimated] = useState(false);
  const [verifyToken, setVerifyToken] = useState('');
  const [stepUpError, setStepUpError] = useState('');
  const [stepUpSession, setStepUpSession] = useState(0);

  // 第 2 步业务状态
  const [passkeyDisplayName, setPasskeyDisplayName] = useState('');
  const [registeringPasskey, setRegisteringPasskey] = useState(false);
  const [passkeyError, setPasskeyError] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingPasskeyId, setDeletingPasskeyId] = useState<string | null>(null);

  // 打开弹窗时重置为干净初始状态（遵循 React 19 渲染期同步范式）
  const [prevShowManageModal, setPrevShowManageModal] = useState(showManageModal);
  if (showManageModal !== prevShowManageModal) {
    setPrevShowManageModal(showManageModal);
    if (showManageModal) {
      setVerifyToken('');
      setStepUpError('');
      setPasskeyDisplayName('');
      setPasskeyError('');
      setConfirmDeleteId(null);
      setDeletingPasskeyId(null);
      setStepDir('forward');
      setStepAnimated(false);
      setStep(requireStepUp ? 'verify' : 'manage');
      setStepUpSession((prev) => prev + 1);
    }
  }

  const fallbackToStepUp = (message: string) => {
    setVerifyToken('');
    setConfirmDeleteId(null);
    setPasskeyError('');
    setStepUpError(message || '安全验证凭证已过期，请重新验证身份');
    setStepDir('backward');
    setStepAnimated(true);
    setStep('verify');
    setStepUpSession((prev) => prev + 1);
  };

  const handleVerified = (token: string) => {
    setVerifyToken(token);
    setStepUpError('');
    setPasskeyError('');
    setStepDir('forward');
    setStepAnimated(true);
    setStep('manage');
  };

  const handleAddPasskey = async () => {
    let displayName = passkeyDisplayName.trim();
    if (!displayName) {
      const { browser, os } = parseUA(navigator.userAgent);
      displayName = `${browser} on ${os}`;
    }

    setRegisteringPasskey(true);
    setPasskeyError('');
    try {
      const initRes = await fetch('/api/auth/passkey/register/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          verify_token: verifyToken,
        }),
      });
      if (!initRes.ok) {
        const errData = await initRes.json();
        const message = errData.error || '获取注册参数失败';
        if (requireStepUp && isSecurityVerifyExpiredError(message)) {
          fallbackToStepUp(message);
          return;
        }
        throw new Error(message);
      }
      const options = await initRes.json();

      options.publicKey.challenge = base64UrlToBuffer(options.publicKey.challenge);
      options.publicKey.user.id = base64UrlToBuffer(options.publicKey.user.id);
      if (options.publicKey.excludeCredentials) {
        for (const cred of options.publicKey.excludeCredentials) {
          cred.id = base64UrlToBuffer(cred.id);
        }
      }

      const credential = (await navigator.credentials.create({
        publicKey: options.publicKey,
      })) as PublicKeyCredential | null;

      if (!credential) {
        throw new Error('未创建任何凭证');
      }

      const response = credential.response as AuthenticatorAttestationResponse;
      const clientDataJSON = bufferToBase64Url(response.clientDataJSON);
      const attestationObject = bufferToBase64Url(response.attestationObject);
      const rawId = bufferToBase64Url(credential.rawId);
      const transports = typeof response.getTransports === 'function' ? response.getTransports() : [];

      const registrationResponse = {
        id: credential.id,
        rawId,
        type: credential.type,
        response: {
          clientDataJSON,
          attestationObject,
          transports,
        },
      };

      const confirmRes = await fetch(
        `/api/auth/passkey/register/confirm?displayName=${encodeURIComponent(displayName)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(registrationResponse),
          credentials: 'include',
        },
      );

      if (!confirmRes.ok) {
        const errData = await confirmRes.json();
        throw new Error(errData.error || '验证凭证失败');
      }

      showToast('通行密钥绑定成功！', 'success');
      setPasskeyDisplayName('');
      onSuccess();
    } catch (err: unknown) {
      devError('通行密钥注册失败:', err);
      setPasskeyError(formatWebAuthnError(err));
    } finally {
      setRegisteringPasskey(false);
    }
  };

  const handleDeletePasskeyConfirm = async (id: string) => {
    setDeletingPasskeyId(id);
    setPasskeyError('');
    try {
      const res = await fetch(`/api/user/passkeys/${id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          verify_token: verifyToken,
        }),
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        const message = data.error || '删除凭证失败';
        if (requireStepUp && isSecurityVerifyExpiredError(message)) {
          fallbackToStepUp(message);
          return;
        }
        throw new Error(message);
      }
      showToast('通行密钥已成功删除', 'success');
      setConfirmDeleteId(null);
      onSuccess();
    } catch (err: unknown) {
      setPasskeyError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeletingPasskeyId(null);
    }
  };

  const isVerifyStep = step === 'verify' && requireStepUp;
  const modalTitle = isVerifyStep ? '验证您的身份' : '管理通行密钥';
  const modalDescription = requireStepUp
    ? isVerifyStep
      ? '第 1 步 / 共 2 步 · 身份核验通过后即可管理或绑定通行密钥'
      : '第 2 步 / 共 2 步 · 添加新设备或管理已绑定的通行密钥'
    : '添加新设备或管理已绑定的通行密钥';

  return (
    <Modal
      open={showManageModal}
      onClose={onCloseManageModal}
      title={modalTitle}
      description={modalDescription}
      preventCloseOnOverlayClick={true}
    >
      <StepTransition stepKey={isVerifyStep ? 'verify' : 'manage'} direction={stepDir} animated={stepAnimated}>
        {isVerifyStep ? (
          <SecurityStepUpForm
            key={stepUpSession}
            description="为了保障您的账户安全，管理或新增通行密钥前，请先确认您的身份。"
            hasPassword={hasPassword}
            hasTOTPSecret={hasTOTPSecret}
            emailVerified={emailVerified}
            phoneVerified={phoneVerified}
            email={email}
            phone={phone}
            passkeysCount={passkeys.length}
            initialMethod={initialRegMethod}
            initialError={stepUpError}
            onVerified={handleVerified}
            onCancel={onCloseManageModal}
            showToast={showToast}
          />
        ) : (
          <div className="flex flex-col gap-4">
            {verifyToken && (
              <div className="flex items-center gap-2 rounded-[var(--rad-sm)] border border-[var(--ok)]/25 bg-[var(--ok-soft)] px-3 py-2 text-[12.5px] font-medium text-[var(--ok)]">
                <Icon icon="lucide:shield-check" width={15} height={15} className="shrink-0" />
                <span>身份已验证，可直接绑定或管理设备</span>
              </div>
            )}

            {passkeyError && (
              <div
                role="alert"
                className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3 py-2 text-[13px] text-[var(--err)]"
              >
                {passkeyError}
              </div>
            )}

            {/* 已绑定设备列表 */}
            <div>
              <h4 className="mb-2 text-[12px] font-semibold tracking-wider text-[var(--ink-3)] uppercase">
                已绑定的设备 (<span className="tnum">{passkeys.length}</span>)
              </h4>
              {passkeys.length === 0 ? (
                <p className="py-3 text-[13px] text-[var(--ink-3)]">
                  暂无已绑定的通行密钥设备凭证。
                </p>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]">
                  {passkeys.map((pk) => {
                    const isConfirming = confirmDeleteId === pk.id;
                    const isDeleting = deletingPasskeyId === pk.id;
                    return (
                      <div
                        key={pk.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                      >
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate text-[13.5px] font-medium text-[var(--ink-1)]">
                            {pk.display_name || '未命名凭证'}
                          </span>
                          <span className="tnum text-[11.5px] text-[var(--ink-3)]">
                            绑定于：{new Date(pk.created_at).toLocaleString()}
                          </span>
                        </div>

                        {isConfirming ? (
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={isDeleting}
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              取消
                            </Button>
                            <Button
                              type="button"
                              variant="danger-outline"
                              size="sm"
                              loading={isDeleting}
                              disabled={isDeleting}
                              onClick={() => void handleDeletePasskeyConfirm(pk.id)}
                            >
                              确认删除
                            </Button>
                          </div>
                        ) : (
                          <Button
                            type="button"
                            variant="danger-outline"
                            size="sm"
                            icon={<Icon icon="lucide:trash-2" width={14} height={14} />}
                            disabled={registeringPasskey || deletingPasskeyId !== null}
                            onClick={() => {
                              setPasskeyError('');
                              setConfirmDeleteId(pk.id);
                            }}
                          >
                            删除
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="my-1 border-t border-[var(--border-hairline)]" />

            {/* 新增通行密钥凭证（纯净业务步，无密码与 2FA 表单） */}
            <div className="flex flex-col gap-3">
              <h4 className="text-[12px] font-semibold tracking-wider text-[var(--ink-3)] uppercase">
                新增通行密钥凭证
              </h4>
              <p className="text-[13px] leading-relaxed text-[var(--ink-2)]">
                绑定当前设备的生物识别或安全密钥，后续登录和敏感操作可一键核验。
              </p>

              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
                <div className="min-w-0 flex-1">
                  <Input
                    label="凭证备注名称（选填）"
                    placeholder="未填写时自动获取设备与浏览器信息"
                    value={passkeyDisplayName}
                    onChange={(e) => setPasskeyDisplayName(e.target.value)}
                    disabled={registeringPasskey}
                    autoFocus
                  />
                </div>
                <Button
                  type="button"
                  variant="primary"
                  icon={<Icon icon="lucide:fingerprint" width={16} height={16} />}
                  onClick={() => void handleAddPasskey()}
                  loading={registeringPasskey}
                  disabled={registeringPasskey || deletingPasskeyId !== null}
                  className="h-11 shrink-0 whitespace-nowrap"
                >
                  绑定此设备
                </Button>
              </div>
            </div>

            <div className="mt-1 flex items-center justify-end">
              <Button
                type="button"
                variant="secondary"
                onClick={onCloseManageModal}
                disabled={registeringPasskey || deletingPasskeyId !== null}
              >
                完成
              </Button>
            </div>
          </div>
        )}
      </StepTransition>
    </Modal>
  );
}
