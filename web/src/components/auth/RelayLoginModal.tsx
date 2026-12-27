'use client';

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { Icon } from '@iconify/react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import Skeleton from '@/components/ui/Skeleton';
import Spinner from '@/components/ui/Spinner';
import {
  filterActiveSocialProviders,
  getSocialProviderDisplay,
} from '@/lib/social-providers';
import { useAuth } from '@/hooks/useAuth';
import { buildPasskeyPromptUrl, shouldPromptPasskeyEnroll } from '@/lib/passkey-prompt';
import { buildAuthQuerySuffix, cn, navigateAfterAuth } from '@/lib/utils';

type RelayStatus = 'pending' | 'awaiting_confirm' | 'approved' | 'denied' | 'expired' | 'consumed';

interface RelayState {
  relayId: string;
  pollToken: string;
  fullUrl: string;
  provider: string;
  authProvider: string;
  status: RelayStatus;
  expiresAt: string;
}

interface RelayLoginModalProps {
  open: boolean;
  onClose: () => void;
  activeProviders: string[];
  redirectUrl: string;
  addAccount?: boolean;
}

export default function RelayLoginModal({
  open,
  onClose,
  activeProviders,
  redirectUrl,
  addAccount = false,
}: RelayLoginModalProps) {
  const router = useRouter();
  const { refreshUser } = useAuth();

  const channelOptions = useMemo(() => {
    const actives = filterActiveSocialProviders(activeProviders);
    const hasWechatMP = activeProviders.includes('wechat_mp');
    const mapped = actives.map((p) => ({
      key: p.key,
      label: p.key === 'wechat' && hasWechatMP ? '微信 (免扫码)' : p.name,
      icon: p.icon,
    }));
    mapped.push({
      key: 'any',
      label: '通用链接',
      icon: <Icon icon="lucide:globe" width={16} height={16} className="text-[var(--accent)]" />,
    });
    return mapped;
  }, [activeProviders]);

  const defaultProvider = useMemo(() => {
    const hasWechat =
      activeProviders.includes('wechat_mp') || activeProviders.includes('wechat');
    return hasWechat ? 'wechat' : 'any';
  }, [activeProviders]);

  const [selectedProvider, setSelectedProvider] = useState<string>(defaultProvider);
  const [relay, setRelay] = useState<RelayState | null>(null);
  const [creating, setCreating] = useState(false);
  const [consuming, setConsuming] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const reqSeqRef = useRef(0);
  const consumingRef = useRef(false);

  const invalidateRelayRequests = useCallback(() => {
    reqSeqRef.current++;
    consumingRef.current = false;
  }, []);

  const createRelay = useCallback(async (providerKey: string) => {
    const seq = ++reqSeqRef.current;
    setCreating(true);
    setError('');
    setCopied(false);
    setRelay(null);
    consumingRef.current = false;

    try {
      const res = await fetch('/api/auth/relay/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ provider: providerKey }),
      });
      const data = await res.json();
      if (seq !== reqSeqRef.current) return;
      if (!res.ok || !data.relay_id || !data.poll_token) {
        throw new Error(data.error || '生成跨端授权链接失败');
      }
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setRelay({
        relayId: data.relay_id,
        pollToken: data.poll_token,
        fullUrl: `${origin}${data.relay_path}`,
        provider: data.provider || providerKey,
        authProvider: '',
        status: 'pending',
        expiresAt: data.expires_at,
      });
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : '生成跨端授权链接失败，请重试');
    } finally {
      if (seq === reqSeqRef.current) {
        setCreating(false);
      }
    }
  }, []);

  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setSelectedProvider(defaultProvider);
    } else {
      setRelay(null);
      setError('');
      setCopied(false);
      setConsuming(false);
    }
  }

  useEffect(() => {
    if (open) {
      const timer = setTimeout(() => {
        void createRelay(defaultProvider);
      }, 0);
      return () => {
        clearTimeout(timer);
        invalidateRelayRequests();
      };
    }
    invalidateRelayRequests();
  }, [open, defaultProvider, createRelay, invalidateRelayRequests]);

  const consumeApprovedRelay = useCallback(
    async (pollToken: string) => {
      if (consumingRef.current) return;
      consumingRef.current = true;
      setConsuming(true);
      setError('');

      try {
        const res = await fetch('/api/auth/relay/consume', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(
            redirectUrl ? { poll_token: pollToken, redirect: redirectUrl } : { poll_token: pollToken },
          ),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || '领取登录状态失败，请重新生成链接');
        }

        if (data.requires_2fa) {
          onClose();
          const query = buildAuthQuerySuffix({
            redirect: redirectUrl,
            addAccount,
            extra: { user_id: data.user_id, temp_token: data.temp_token },
          });
          router.push(`/2fa?${query}`);
          return;
        }
        if (data.requires_2fa_setup) {
          onClose();
          const query = buildAuthQuerySuffix({
            redirect: redirectUrl,
            addAccount,
            extra: { user_id: data.user_id, temp_token: data.temp_token },
          });
          router.push(`/2fa/setup?${query}`);
          return;
        }

        if (!data.app_auth_flow) {
          const authedUser = await refreshUser();
          onClose();
          if (shouldPromptPasskeyEnroll(authedUser)) {
            router.replace(buildPasskeyPromptUrl(redirectUrl));
            return;
          }
          navigateAfterAuth(router, redirectUrl, { fromLogin: true });
          return;
        }
        onClose();
        navigateAfterAuth(router, redirectUrl, { fromLogin: true });
      } catch (err) {
        consumingRef.current = false;
        setConsuming(false);
        setError(err instanceof Error ? err.message : '领取登录态失败，请重试');
      }
    },
    [addAccount, onClose, redirectUrl, refreshUser, router],
  );

  // 弹窗打开且处于待核验/待二次确认态时每 2 秒轮询一次
  useEffect(() => {
    if (!open || !relay?.pollToken) return;
    if (relay.status !== 'pending' && relay.status !== 'awaiting_confirm') return;

    const timer = setInterval(async () => {
      try {
        const res = await fetch('/api/auth/relay/poll', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ poll_token: relay.pollToken }),
        });
        if (!res.ok) return;
        const data = await res.json();
        const nextStatus = data.status as RelayStatus;
        setRelay((prev) =>
          prev && prev.pollToken === relay.pollToken
            ? { ...prev, status: nextStatus, authProvider: data.auth_provider || prev.authProvider }
            : prev,
        );
        if (nextStatus === 'approved') {
          void consumeApprovedRelay(relay.pollToken);
        }
      } catch {
        // 忽略短暂网络波动，等待下一轮轮询
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [open, relay?.pollToken, relay?.status, consumeApprovedRelay]);

  const handleCopy = async () => {
    if (!relay?.fullUrl) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(relay.fullUrl);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = relay.fullUrl;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError('复制失败，请长按链接手动复制');
    }
  };

  const resolvedMeta = getSocialProviderDisplay(relay?.provider || selectedProvider);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="跨端链接登录"
      description="不方便在当前设备扫码或输入凭证？复制授权链接到微信或其他已登录浏览器确认即可登录。"
      size="md"
    >
      <div className="flex flex-col gap-4">
        <div>
          <div className="mb-2 text-[12px] font-medium text-[var(--ink-3)]">选择目标端授权方式</div>
          <div className="flex flex-wrap gap-2">
            {channelOptions.map((opt) => {
              const active = selectedProvider === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  disabled={creating || consuming}
                  onClick={() => {
                    setSelectedProvider(opt.key);
                    void createRelay(opt.key);
                  }}
                  className={cn(
                    'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[var(--rad-pill)] border px-3 text-[12.5px] font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-50',
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink-1)]',
                  )}
                >
                  <span className="inline-flex shrink-0 items-center">{opt.icon}</span>
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]">
            <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {creating ? (
          <div
            aria-busy="true"
            className="flex flex-col items-center gap-4 rounded-[var(--rad-md)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-4 sm:flex-row sm:items-start"
          >
            <span className="sr-only" role="status">
              正在生成安全授权链接…
            </span>
            <Skeleton variant="rectangular" width="160px" height="160px" borderRadius="12px" />
            <div className="flex w-full min-w-0 flex-1 flex-col gap-3 py-1">
              <Skeleton variant="text" width="52%" height="16px" />
              <Skeleton variant="text" width="88%" height="13px" />
              <Skeleton variant="text" width="70%" height="13px" />
              <Skeleton variant="rectangular" width="100%" height="38px" borderRadius="9999px" className="mt-2" />
            </div>
          </div>
        ) : relay ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col items-center gap-4 rounded-[var(--rad-md)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-4 sm:flex-row sm:items-start">
              <div className="flex shrink-0 items-center justify-center rounded-[var(--rad-md-inner)] border border-[var(--border-default)] bg-white p-3">
                <QRCodeSVG value={relay.fullUrl} size={136} level="M" />
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-2.5 text-left">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-1)]">
                    {resolvedMeta.icon}
                    <span>{resolvedMeta.name}</span>
                  </span>
                  <span className="tnum text-[11.5px] text-[var(--ink-3)]">
                    5 分钟内有效
                  </span>
                </div>

                <p className="text-[12.5px] leading-relaxed text-[var(--ink-2)]">
                  {relay.provider === 'wechat_mp'
                    ? '复制下方链接发送给微信好友或「文件传输助手」打开，即可使用微信网页 JSAPI 免扫码登录（含 3 秒二次确认）。'
                    : '复制下方链接到另一台已登录设备或手机浏览器中打开，完成身份核验与 3 秒二次确认后，当前页面将自动登录。'}
                </p>

                <div className="rounded-[var(--rad-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[12px] text-[var(--ink-2)] select-all break-all">
                  {relay.fullUrl}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={handleCopy}
                    disabled={relay.status === 'denied' || relay.status === 'expired'}
                    icon={<Icon icon={copied ? 'lucide:check' : 'lucide:copy'} width={14} height={14} />}
                  >
                    {copied ? '已复制授权链接' : '复制授权链接'}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void createRelay(selectedProvider)}
                    icon={<Icon icon="lucide:refresh-cw" width={13} height={13} />}
                  >
                    重新生成
                  </Button>
                </div>
              </div>
            </div>

            {/* 实时状态提示区 */}
            <div
              className={cn(
                'flex items-center gap-2.5 rounded-[var(--rad-sm)] border px-3.5 py-2.5 text-[13px]',
                relay.status === 'pending' &&
                  'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-2)]',
                relay.status === 'awaiting_confirm' &&
                  'border-[var(--warn)]/30 bg-[var(--warn-soft)] text-[var(--warn)]',
                (relay.status === 'approved' || relay.status === 'consumed' || consuming) &&
                  'border-[var(--ok)]/30 bg-[var(--ok-soft)] text-[var(--ok)]',
                (relay.status === 'denied' || relay.status === 'expired') &&
                  'border-[var(--err)]/30 bg-[var(--err-soft)] text-[var(--err)]',
              )}
            >
              {(relay.status === 'pending' || relay.status === 'awaiting_confirm' || consuming) ? (
                <Spinner size="sm" />
              ) : (
                <Icon
                  icon={
                    relay.status === 'approved' || relay.status === 'consumed'
                      ? 'lucide:check-circle-2'
                      : 'lucide:alert-triangle'
                  }
                  width={16}
                  height={16}
                  className="shrink-0"
                />
              )}
              <span className="font-medium">
                {consuming || relay.status === 'approved' || relay.status === 'consumed'
                  ? '对方已完成二次确认，正在登录当前浏览器…'
                  : relay.status === 'awaiting_confirm'
                    ? '目标端已完成身份验证，等待 3 秒冷静期二次确认…'
                    : relay.status === 'denied'
                      ? '目标端已拒绝本次跨端登录请求'
                      : relay.status === 'expired'
                        ? '当前授权链接已过期，请点击「重新生成」'
                        : '等待目标端打开链接并确认…'}
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
