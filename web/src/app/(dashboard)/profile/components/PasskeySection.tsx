'use client';

import { useState, useEffect } from 'react';
import Modal from '@/components/ui/Modal';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Select from '@/components/ui/Select';
import Spinner from '@/components/ui/Spinner';
import { Icon } from '@iconify/react';
import { parseUA, formatWebAuthnError, base64UrlToBuffer, bufferToBase64Url, devError } from '@/lib/utils';
import type { Passkey } from '@/types';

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
  // Add Passkey states
  const [passkeyDisplayName, setPasskeyDisplayName] = useState('');
  const [registeringPasskey, setRegisteringPasskey] = useState(false);
  const [passkeyError, setPasskeyError] = useState('');
  const [passkeyRegPassword, setPasskeyRegPassword] = useState('');
  const [passkeyRegMethod, setPasskeyRegMethod] = useState('');
  const [passkeyRegCode, setPasskeyRegCode] = useState('');
  const [passkeyRegCountdown, setPasskeyRegCountdown] = useState(0);
  const [sendingPasskeyRegCode, setSendingPasskeyRegCode] = useState(false);

  // Unbind Passkey states
  const [showPasskeyUnbindModal, setShowPasskeyUnbindModal] = useState(false);
  const [unbindPasskeyId, setUnbindPasskeyId] = useState<string | null>(null);
  const [passkeyUnbindPassword, setPasskeyUnbindPassword] = useState('');
  const [passkeyUnbindMethod, setPasskeyUnbindMethod] = useState('');
  const [passkeyUnbindCode, setPasskeyUnbindCode] = useState('');
  const [passkeyUnbindCountdown, setPasskeyUnbindCountdown] = useState(0);
  const [sendingPasskeyUnbindCode, setSendingPasskeyUnbindCode] = useState(false);
  const [passkeyUnbindLoading, setPasskeyUnbindLoading] = useState(false);
  const [passkeyUnbindError, setPasskeyUnbindError] = useState('');

  // Countdown effects
  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (passkeyRegCountdown > 0) {
      timer = setTimeout(() => setPasskeyRegCountdown(prev => prev - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [passkeyRegCountdown]);

  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (passkeyUnbindCountdown > 0) {
      timer = setTimeout(() => setPasskeyUnbindCountdown(prev => prev - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [passkeyUnbindCountdown]);

  // 同步外部传入的初始校验方式
  const [prevInitialRegMethod, setPrevInitialRegMethod] = useState(initialRegMethod);
  if (initialRegMethod !== prevInitialRegMethod) {
    setPrevInitialRegMethod(initialRegMethod);
    setPasskeyRegMethod(initialRegMethod);
  }

  // Helper functions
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

  // Handlers
  const handleSendPasskeyRegCode = async () => {
    if (!passkeyRegMethod) return;
    setSendingPasskeyRegCode(true);
    setPasskeyError('');
    try {
      const res = await fetch('/api/auth/2fa/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ method: passkeyRegMethod }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码发送失败');
      }
      showToast('验证码已发送！', 'success');
      setPasskeyRegCountdown(60);
    } catch (err) {
      setPasskeyError(err instanceof Error ? err.message : '发送验证码失败，请重试');
    } finally {
      setSendingPasskeyRegCode(false);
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

  const handlePasskeyVerifyForAdd = async () => {
    setPasskeyError('');
    try {
      const token = await handlePasskeySecurityVerify();
      await handleAddPasskey(token);
    } catch (err: unknown) {
      setPasskeyError(err instanceof Error ? err.message : '通行密钥验证失败');
    }
  };

  const handleAddPasskey = async (verifyToken?: string) => {
    let displayName = passkeyDisplayName.trim();
    if (!displayName) {
      const { browser, os } = parseUA(navigator.userAgent);
      displayName = `${browser} on ${os}`;
    }

    if (!verifyToken) {
      if (hasPassword && !passkeyRegPassword) {
        setPasskeyError('请输入账户密码');
        return;
      }
      const has2FA = hasTOTPSecret || phoneVerified || emailVerified;
      if (has2FA) {
        if (!passkeyRegMethod) {
          setPasskeyError('请选择两步验证方式');
          return;
        }
        if (!passkeyRegCode) {
          setPasskeyError('请输入验证码');
          return;
        }
      }
    }

    setRegisteringPasskey(true);
    setPasskeyError('');
    try {
      const initRes = await fetch('/api/auth/passkey/register/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          password: passkeyRegPassword,
          method: passkeyRegMethod,
          code: passkeyRegCode,
          verify_token: verifyToken || '',
        }),
      });
      if (!initRes.ok) {
        const errData = await initRes.json();
        throw new Error(errData.error || '获取注册参数失败');
      }
      const options = await initRes.json();

      options.publicKey.challenge = base64UrlToBuffer(options.publicKey.challenge);
      options.publicKey.user.id = base64UrlToBuffer(options.publicKey.user.id);
      if (options.publicKey.excludeCredentials) {
        for (const cred of options.publicKey.excludeCredentials) {
          cred.id = base64UrlToBuffer(cred.id);
        }
      }

      const credential = await navigator.credentials.create({
        publicKey: options.publicKey,
      }) as PublicKeyCredential;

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
        rawId: rawId,
        type: credential.type,
        response: {
          clientDataJSON: clientDataJSON,
          attestationObject: attestationObject,
          transports: transports,
        },
      };

      const confirmRes = await fetch(`/api/auth/passkey/register/confirm?displayName=${encodeURIComponent(displayName)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(registrationResponse),
        credentials: 'include',
      });

      if (!confirmRes.ok) {
        const errData = await confirmRes.json();
        throw new Error(errData.error || '验证凭证失败');
      }

      showToast('通行密钥绑定成功！', 'success');
      setPasskeyDisplayName('');
      setPasskeyRegPassword('');
      setPasskeyRegCode('');
      setPasskeyRegCountdown(0);
      onSuccess();
    } catch (err: unknown) {
      devError('通行密钥注册失败:', err);
      setPasskeyError(formatWebAuthnError(err));
    } finally {
      setRegisteringPasskey(false);
    }
  };

  const handleSendPasskeyUnbindCode = async () => {
    if (!passkeyUnbindMethod) return;
    setSendingPasskeyUnbindCode(true);
    setPasskeyUnbindError('');
    try {
      const res = await fetch('/api/auth/2fa/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ method: passkeyUnbindMethod }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '验证码发送失败');
      }
      showToast('验证码已发送！', 'success');
      setPasskeyUnbindCountdown(60);
    } catch (err) {
      setPasskeyUnbindError(err instanceof Error ? err.message : '发送验证码失败，请重试');
    } finally {
      setSendingPasskeyUnbindCode(false);
    }
  };

  const handlePasskeyVerifyForDelete = async () => {
    setPasskeyUnbindError('');
    try {
      const token = await handlePasskeySecurityVerify();
      await handleDeletePasskeyConfirm(token);
    } catch (err: unknown) {
      setPasskeyUnbindError(err instanceof Error ? err.message : '通行密钥验证失败');
    }
  };

  const handleDeletePasskeyConfirm = async (verifyToken?: string) => {
    if (!unbindPasskeyId) return;
    if (!verifyToken) {
      if (hasPassword && !passkeyUnbindPassword) {
        setPasskeyUnbindError('请输入账户密码以确认删除');
        return;
      }
      const has2FA = hasTOTPSecret || phoneVerified || emailVerified;
      if (has2FA) {
        if (!passkeyUnbindMethod) {
          setPasskeyUnbindError('请选择两步验证方式');
          return;
        }
        if (!passkeyUnbindCode) {
          setPasskeyUnbindError('请输入验证码');
          return;
        }
      }
    }

    setPasskeyUnbindLoading(true);
    setPasskeyUnbindError('');
    try {
      const res = await fetch(`/api/user/passkeys/${unbindPasskeyId}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: passkeyUnbindPassword,
          method: passkeyUnbindMethod,
          code: passkeyUnbindCode,
          verify_token: verifyToken || '',
        }),
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '删除凭证失败');
      }
      showToast('通行密钥已成功删除', 'success');
      setShowPasskeyUnbindModal(false);
      setUnbindPasskeyId(null);
      setPasskeyUnbindPassword('');
      setPasskeyUnbindCode('');
      setPasskeyUnbindCountdown(0);
      onSuccess();
    } catch (err: unknown) {
      setPasskeyUnbindError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setPasskeyUnbindLoading(false);
    }
  };

  return (
    <>
      {/* Passkey Management Modal */}
      <Modal
        open={showManageModal}
        onClose={onCloseManageModal}
        title="管理通行密钥"
        preventCloseOnOverlayClick={true}
      >
        <div className="flex flex-col gap-4">
          {passkeyError && (
            <div
              role="alert"
              className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3 py-2 text-[13px] text-[var(--err)]"
            >
              {passkeyError}
            </div>
          )}

          {/* List of registered Passkeys */}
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
                {passkeys.map((pk) => (
                  <div
                    key={pk.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate text-[13.5px] font-medium text-[var(--ink-1)]">
                        {pk.display_name || '未命名凭证'}
                      </span>
                      <span className="tnum text-[11.5px] text-[var(--ink-3)]">
                        绑定于：{new Date(pk.created_at).toLocaleString()}
                      </span>
                    </div>

                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      onClick={() => {
                        setUnbindPasskeyId(pk.id);
                        setPasskeyUnbindPassword('');
                        setPasskeyUnbindCode('');
                        setPasskeyUnbindCountdown(0);
                        setPasskeyUnbindError('');
                        let firstMethod = '';
                        if (hasTOTPSecret) {
                          firstMethod = 'totp';
                        } else if (phoneVerified && phone) {
                          firstMethod = 'phone';
                        } else if (emailVerified && email) {
                          firstMethod = 'email';
                        }
                        setPasskeyUnbindMethod(firstMethod);
                        setShowPasskeyUnbindModal(true);
                      }}
                    >
                      删除
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="my-1 border-t border-[var(--border-hairline)]" />

          {/* Add a new Passkey */}
          <div className="flex flex-col gap-3">
            <h4 className="text-[12px] font-semibold tracking-wider text-[var(--ink-3)] uppercase">
              新增通行密钥凭证
            </h4>

            {passkeys.length > 0 && (
              <Button
                type="button"
                variant="primary-outline"
                fullWidth
                shape="rounded"
                icon={<Icon icon="lucide:key-round" width={15} height={15} />}
                onClick={handlePasskeyVerifyForAdd}
                loading={registeringPasskey}
              >
                使用通行密钥快速验证
              </Button>
            )}

            {/* Password input */}
            {hasPassword && (
              <Input
                name="current-password"
                type="password"
                autoComplete="current-password"
                label="当前账户密码"
                placeholder="请输入账户密码以确认身份"
                value={passkeyRegPassword}
                onChange={(e) => setPasskeyRegPassword(e.target.value)}
                disabled={registeringPasskey}
                required
              />
            )}

            {/* 2FA inputs */}
            {(hasTOTPSecret || phoneVerified || emailVerified) && (
              <>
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
                    value={passkeyRegMethod}
                    onChange={(value) => {
                      setPasskeyRegMethod(value);
                      setPasskeyRegCode('');
                      setPasskeyError('');
                    }}
                    disabled={registeringPasskey}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
                    {passkeyRegMethod === 'totp' ? '动态验证码' : '6 位验证码'}
                  </label>
                  <div className="flex items-center gap-2.5">
                    <div className="min-w-0 flex-1">
                      <Input
                        type="text"
                        placeholder={passkeyRegMethod === 'totp' ? '请输入验证器 App 的 6 位动态验证码' : '请输入收到的 6 位验证码'}
                        value={passkeyRegCode}
                        onChange={(e) => setPasskeyRegCode(e.target.value)}
                        maxLength={6}
                        disabled={registeringPasskey}
                        required
                      />
                    </div>
                    {(passkeyRegMethod === 'phone' || passkeyRegMethod === 'email') && (
                      <Button
                        type="button"
                        variant="secondary"
                        shape="rounded"
                        disabled={passkeyRegCountdown > 0 || sendingPasskeyRegCode || registeringPasskey}
                        onClick={handleSendPasskeyRegCode}
                        className="tnum h-11 min-w-[104px] shrink-0 whitespace-nowrap rounded-[8px]"
                      >
                        {sendingPasskeyRegCode ? <Spinner size="sm" /> : passkeyRegCountdown > 0 ? `${passkeyRegCountdown}s` : '获取验证码'}
                      </Button>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="flex items-end gap-2.5">
            <div className="min-w-0 flex-1">
              <Input
                label="凭证备注名称 (选填)"
                placeholder="未填写时自动获取设备与浏览器信息"
                value={passkeyDisplayName}
                onChange={(e) => setPasskeyDisplayName(e.target.value)}
                disabled={registeringPasskey}
              />
            </div>
            <Button
              type="button"
              variant="primary"
              onClick={() => handleAddPasskey()}
              loading={registeringPasskey}
              className="h-11 shrink-0 whitespace-nowrap"
            >
              绑定此设备
            </Button>
          </div>
        </div>
      </Modal>

      {/* Passkey Unbind Modal */}
      <Modal
        open={showPasskeyUnbindModal}
        onClose={() => setShowPasskeyUnbindModal(false)}
        title="安全解除通行密钥绑定"
        preventCloseOnOverlayClick={true}
      >
        <div className="flex flex-col gap-4">
          <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">
            提示：解除通行密钥绑定是一项敏感安全操作。为了保障您的账户安全，请输入当前账户密码及进行两步验证。
          </p>

          {passkeys.length > 0 && (
            <Button
              type="button"
              variant="primary-outline"
              fullWidth
              shape="rounded"
              icon={<Icon icon="lucide:key-round" width={15} height={15} />}
              onClick={handlePasskeyVerifyForDelete}
              loading={passkeyUnbindLoading}
            >
              使用通行密钥快速验证
            </Button>
          )}

          {passkeyUnbindError && (
            <div
              role="alert"
              className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3 py-2 text-[13px] text-[var(--err)]"
            >
              {passkeyUnbindError}
            </div>
          )}

          {/* Password input */}
          {hasPassword && (
            <Input
              name="current-password"
              type="password"
              autoComplete="current-password"
              label="当前账户密码"
              placeholder="请输入账户密码以确认身份"
              value={passkeyUnbindPassword}
              onChange={(e) => setPasskeyUnbindPassword(e.target.value)}
              disabled={passkeyUnbindLoading}
              required
            />
          )}

          {/* 2FA inputs */}
          {(hasTOTPSecret || phoneVerified || emailVerified) && (
            <>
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
                  value={passkeyUnbindMethod}
                  onChange={(value) => {
                    setPasskeyUnbindMethod(value);
                    setPasskeyUnbindCode('');
                    setPasskeyUnbindError('');
                  }}
                  disabled={passkeyUnbindLoading}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
                  {passkeyUnbindMethod === 'totp' ? '动态验证码' : '6 位验证码'}
                </label>
                <div className="flex items-center gap-2.5">
                  <div className="min-w-0 flex-1">
                    <Input
                      type="text"
                      placeholder={passkeyUnbindMethod === 'totp' ? '请输入验证器 App 的 6 位动态验证码' : '请输入收到的 6 位验证码'}
                      value={passkeyUnbindCode}
                      onChange={(e) => setPasskeyUnbindCode(e.target.value)}
                      maxLength={6}
                      disabled={passkeyUnbindLoading}
                      required
                    />
                  </div>
                  {(passkeyUnbindMethod === 'phone' || passkeyUnbindMethod === 'email') && (
                    <Button
                      type="button"
                      variant="secondary"
                      shape="rounded"
                      disabled={passkeyUnbindCountdown > 0 || sendingPasskeyUnbindCode || passkeyUnbindLoading}
                      onClick={handleSendPasskeyUnbindCode}
                      className="tnum h-11 min-w-[104px] shrink-0 whitespace-nowrap rounded-[8px]"
                    >
                      {sendingPasskeyUnbindCode ? <Spinner size="sm" /> : passkeyUnbindCountdown > 0 ? `${passkeyUnbindCountdown}s` : '获取验证码'}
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
              onClick={() => setShowPasskeyUnbindModal(false)}
              disabled={passkeyUnbindLoading}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger-outline"
              onClick={() => handleDeletePasskeyConfirm()}
              loading={passkeyUnbindLoading}
            >
              解除绑定
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
