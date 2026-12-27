'use client';

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { Icon } from '@iconify/react';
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

export type RelayStatus =
  | 'pending'
  | 'awaiting_confirm'
  | 'approved'
  | 'denied'
  | 'expired'
  | 'consumed';

export interface RelayState {
  relayId: string;
  pollToken: string;
  fullUrl: string;
  provider: string;
  authProvider: string;
  status: RelayStatus;
  expiresAt: string;
}

/**
 * 纯异步预创建跨端接力会话（供 LoginForm 在顶部流光进度条期间并发调用）
 */
export async function createRelaySession(providerKey: string): Promise<RelayState> {
  const res = await fetch('/api/auth/relay/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ provider: providerKey }),
  });
  const data = await res.json();
  if (!res.ok || !data.relay_id || !data.poll_token) {
    throw new Error(data.error || '生成跨端授权链接失败');
  }
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return {
    relayId: data.relay_id,
    pollToken: data.poll_token,
    fullUrl: `${origin}${data.relay_path}`,
    provider: data.provider || providerKey,
    authProvider: '',
    status: 'pending',
    expiresAt: data.expires_at,
  };
}

interface RelayLoginStepProps {
  activeProviders: string[];
  redirectUrl: string;
  addAccount?: boolean;
  initialRelay?: RelayState | null;
  initialProvider?: string;
  backLabel: string;
  onBack: () => void;
  onBusyChange?: (busy: boolean) => void;
}

/**
 * 1040px 双栏认证白卡内嵌跨端接力登录步骤（彻底替代弹窗遮罩）：
 * - 仅配置单一通用链接时隐藏多余渠道选择器
 * - 接收 initialRelay 实现飞入首帧即完整呈现二维码与链接
 * - 底部操作区与全卡片统一右对齐并排：「返回 / 试试其他方式」+「复制授权链接」
 */
export default function RelayLoginStep({
  activeProviders,
  redirectUrl,
  addAccount = false,
  initialRelay = null,
  initialProvider,
  backLabel,
  onBack,
  onBusyChange,
}: RelayLoginStepProps) {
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
      icon: <Icon icon="lucide:globe" width={15} height={15} className="text-[var(--accent)]" />,
    });
    return mapped;
  }, [activeProviders]);

  const defaultProvider = useMemo(() => {
    if (initialProvider) return initialProvider;
    const hasWechat =
      activeProviders.includes('wechat_mp') || activeProviders.includes('wechat');
    return hasWechat ? 'wechat' : 'any';
  }, [activeProviders, initialProvider]);

  const [selectedProvider, setSelectedProvider] = useState<string>(defaultProvider);
  const [relay, setRelay] = useState<RelayState | null>(() => initialRelay);
  const [creating, setCreating] = useState<boolean>(() => !initialRelay);
  const [consuming, setConsuming] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const reqSeqRef = useRef(0);
  const consumingRef = useRef(false);

  const createRelay = useCallback(async (providerKey: string) => {
    const seq = ++reqSeqRef.current;
    setCreating(true);
    setError('');
    setCopied(false);
    setRelay(null);
    consumingRef.current = false;

    try {
      const next = await createRelaySession(providerKey);
      if (seq !== reqSeqRef.current) return;
      setRelay(next);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : '生成跨端授权链接失败，请重试');
    } finally {
      if (seq === reqSeqRef.current) {
        setCreating(false);
      }
    }
  }, []);

  // 若父层未能提前预创建会话，则挂载时自动补创建一次
  useEffect(() => {
    if (initialRelay) return;
    const timer = window.setTimeout(() => {
      void createRelay(defaultProvider);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      reqSeqRef.current += 1;
    };
  }, [initialRelay, defaultProvider, createRelay]);

  const consumeApprovedRelay = useCallback(
    async (pollToken: string) => {
      if (consumingRef.current) return;
      consumingRef.current = true;
      setConsuming(true);
      onBusyChange?.(true);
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
          const query = buildAuthQuerySuffix({
            redirect: redirectUrl,
            addAccount,
            extra: { user_id: data.user_id, temp_token: data.temp_token },
          });
          router.push(`/2fa?${query}`);
          return;
        }
        if (data.requires_2fa_setup) {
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
          if (shouldPromptPasskeyEnroll(authedUser)) {
            router.replace(buildPasskeyPromptUrl(redirectUrl));
            return;
          }
        }
        navigateAfterAuth(router, redirectUrl, { fromLogin: true });
      } catch (err) {
        consumingRef.current = false;
        setConsuming(false);
        onBusyChange?.(false);
        setError(err instanceof Error ? err.message : '领取登录态失败，请重试');
      }
    },
    [addAccount, onBusyChange, redirectUrl, refreshUser, router],
  );

  // 每 2 秒轮询跨端授权状态
  useEffect(() => {
    if (!relay?.pollToken) return;
    if (relay.status !== 'pending' && relay.status !== 'awaiting_confirm') return;

    const timer = window.setInterval(async () => {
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

    return () => window.clearInterval(timer);
  }, [relay?.pollToken, relay?.status, consumeApprovedRelay]);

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
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setError('复制失败，请长按链接手动复制');
    }
  };

  const resolvedMeta = getSocialProviderDisplay(relay?.provider || selectedProvider);
  const expiredOrDenied = relay?.status === 'denied' || relay?.status === 'expired';

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col justify-between">
      <div className="flex flex-col gap-3.5">
        {/* 仅存在多于 1 个目标端授权渠道时才展示切换胶囊 */}
        {channelOptions.length > 1 && (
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
        )}

        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-[12px] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
          >
            <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {creating ? (
          <div
            aria-busy="true"
            className="flex flex-col items-center gap-4 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/55 p-4 sm:flex-row sm:items-center"
          >
            <span className="sr-only" role="status">
              正在生成安全授权链接…
            </span>
            <Skeleton variant="rectangular" width="124px" height="124px" borderRadius="12px" />
            <div className="flex w-full min-w-0 flex-1 flex-col gap-2.5">
              <Skeleton variant="text" width="46%" height="14px" />
              <Skeleton variant="text" width="88%" height="12px" />
              <Skeleton variant="rectangular" width="100%" height="36px" borderRadius="8px" />
            </div>
          </div>
        ) : relay ? (
          <>
            <div className="flex flex-col items-center gap-4 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/55 p-4 sm:flex-row sm:items-center">
              <div className="flex h-[124px] w-[124px] shrink-0 items-center justify-center rounded-[12px] bg-white p-2 shadow-[var(--shadow-ambient)]">
                <QRCodeSVG value={relay.fullUrl} size={108} level="M" />
              </div>

              <div className="flex w-full min-w-0 flex-1 flex-col gap-2 text-left">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--ink-1)]">
                    {resolvedMeta.icon}
                    <span>{relay.provider === 'wechat_mp' ? '微信免扫码授权' : '扫码或打开链接'}</span>
                  </span>
                  <span className="tnum text-[11.5px] text-[var(--ink-3)]">5 分钟内有效</span>
                </div>

                <p className="text-[12.5px] leading-[1.45] text-[var(--ink-2)]">
                  {relay.provider === 'wechat_mp'
                    ? '在微信中打开下方链接或直接扫码，完成二次确认即可登录。'
                    : '在另一台已登录设备或手机浏览器中打开，完成 3 秒二次确认即可登录。'}
                </p>

                <div className="flex items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-1.5 pl-2.5 pr-1.5">
                  <span className="min-w-0 flex-1 select-all truncate font-mono text-[11.5px] text-[var(--ink-2)]">
                    {relay.fullUrl}
                  </span>
                  <button
                    type="button"
                    onClick={() => void createRelay(selectedProvider)}
                    disabled={consuming}
                    aria-label="重新生成授权链接"
                    title="重新生成授权链接"
                    className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-3)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)] disabled:pointer-events-none disabled:opacity-40"
                  >
                    <Icon icon="lucide:refresh-cw" width={13} height={13} />
                  </button>
                </div>
              </div>
            </div>

            {/* 紧凑实时状态条 */}
            <div
              className={cn(
                'flex items-center gap-2.5 rounded-[12px] border px-3.5 py-2.5 text-[12.5px]',
                relay.status === 'pending' &&
                  'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-2)]',
                relay.status === 'awaiting_confirm' &&
                  'border-[var(--warn)]/30 bg-[var(--warn-soft)] text-[var(--warn)]',
                (relay.status === 'approved' || relay.status === 'consumed' || consuming) &&
                  'border-[var(--ok)]/30 bg-[var(--ok-soft)] text-[var(--ok)]',
                expiredOrDenied &&
                  'border-[var(--err)]/30 bg-[var(--err-soft)] text-[var(--err)]',
              )}
            >
              {relay.status === 'pending' || relay.status === 'awaiting_confirm' || consuming ? (
                <Spinner size="sm" />
              ) : (
                <Icon
                  icon={
                    relay.status === 'approved' || relay.status === 'consumed'
                      ? 'lucide:check-circle-2'
                      : 'lucide:alert-triangle'
                  }
                  width={15}
                  height={15}
                  className="shrink-0"
                />
              )}
              <span className="font-medium">
                {consuming || relay.status === 'approved' || relay.status === 'consumed'
                  ? '对方已完成二次确认，正在登录当前浏览器…'
                  : relay.status === 'awaiting_confirm'
                    ? '目标端已完成核验，等待 3 秒二次确认…'
                    : relay.status === 'denied'
                      ? '目标端已拒绝本次跨端登录请求'
                      : relay.status === 'expired'
                        ? '当前授权链接已过期，请点击「重新生成」'
                        : '等待目标端打开链接并确认…'}
              </span>
            </div>
          </>
        ) : null}
      </div>

      {/* 统一右下角并排操作区 */}
      <div className="mt-auto flex flex-wrap items-center justify-end gap-3 pt-6">
        <button
          type="button"
          onClick={onBack}
          disabled={consuming}
          className="inline-flex h-10 cursor-pointer items-center rounded-full px-4 text-[14px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55 disabled:pointer-events-none disabled:opacity-50"
        >
          {backLabel}
        </button>

        {expiredOrDenied || (!relay && !creating) ? (
          <Button
            type="button"
            variant="primary"
            size="md"
            disabled={creating || consuming}
            onClick={() => void createRelay(selectedProvider)}
            className="h-10 min-w-[104px] px-6"
          >
            重新生成
          </Button>
        ) : (
          <Button
            type="button"
            variant="primary"
            size="md"
            disabled={creating || !relay || consuming}
            onClick={() => void handleCopy()}
            icon={
              copied ? (
                <Icon
                  key="copied"
                  icon="lucide:check"
                  width={15}
                  height={15}
                  className="anim-icon-pop"
                />
              ) : (
                <Icon icon="lucide:copy" width={14} height={14} />
              )
            }
            className="h-10 min-w-[124px] px-5"
          >
            {copied ? '已复制链接' : '复制授权链接'}
          </Button>
        )}
      </div>
    </div>
  );
}
