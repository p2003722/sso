'use client';

import { useState, useEffect } from 'react';
import { Icon } from '@iconify/react';
import { filterActiveSocialProviders } from '@/lib/social-providers';
import { resolveTargetSocialProvider } from '@/lib/social-auth-bridge';
import { cn } from '@/lib/utils';

interface SocialLoginButtonsProps {
  activeProviders?: string[];
  onTriggerStart?: () => void;
  /** 交由外层容器接管三级自适应授权流程（内嵌扫码 / 独立小窗 / 自动回退整页跳转） */
  onSelectProvider?: (providerKey: string) => void;
}

/**
 * 第三方登录平台铭牌网格：
 * - <= 4 个渠道时采用单列全宽清单，> 4 个渠道时采用规整双列对齐网格；
 * - 桌面端可内嵌扫码的渠道（开放平台微信、飞书）在铭牌右侧以克制的二维码微标提示；
 * - 未传入 onSelectProvider 时保持直接整页跳转的向后兼容行为。
 */
export default function SocialLoginButtons({
  activeProviders,
  onTriggerStart,
  onSelectProvider,
}: SocialLoginButtonsProps) {
  const [fetchedProviders, setFetchedProviders] = useState<string[]>([]);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const internalProviders = activeProviders ?? fetchedProviders;

  useEffect(() => {
    if (activeProviders) return;
    fetch('/api/social/providers')
      .then((res) => res.json())
      .then((data) => {
        setFetchedProviders(data.providers || []);
      })
      .catch(() => {});
  }, [activeProviders]);

  const handleSocialLogin = (provider: string) => {
    if (pendingKey) return;
    if (onSelectProvider) {
      onSelectProvider(provider);
      return;
    }

    const targetProvider = resolveTargetSocialProvider(provider, internalProviders);
    setPendingKey(provider);
    onTriggerStart?.();

    let redirect = '';
    let addAccount = '';
    if (typeof window !== 'undefined') {
      const searchParams = new URLSearchParams(window.location.search);
      redirect = searchParams.get('redirect') || searchParams.get('return_to') || '';
      addAccount = searchParams.get('add_account') || '';
    }
    const qs = new URLSearchParams();
    if (redirect) qs.set('redirect', redirect);
    if (addAccount === '1' || addAccount === 'true') qs.set('add_account', '1');
    const query = qs.toString() ? `?${qs.toString()}` : '';
    window.location.assign(`/api/social/${targetProvider}/authorize${query}`);
  };

  const filteredProviders = filterActiveSocialProviders(internalProviders);
  const useTwoColumns = filteredProviders.length > 4;

  return (
    <div
      className={cn(
        'grid w-full gap-2.5',
        useTwoColumns ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1',
      )}
    >
      {filteredProviders.map((p) => {
        const isPending = pendingKey === p.key;
        const displayName = p.key === 'twitter' ? 'X' : p.name;
        const supportsDesktopEmbed =
          (p.key === 'wechat' && internalProviders.includes('wechat')) ||
          (p.key === 'feishu' && internalProviders.includes('feishu'));

        return (
          <button
            key={p.key}
            type="button"
            disabled={pendingKey !== null}
            onClick={() => handleSocialLogin(p.key)}
            aria-label={`使用 ${p.name} 登录`}
            className={cn(
              'group flex h-11 w-full cursor-pointer items-center gap-3 rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 text-left transition-all duration-150',
              'hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] active:scale-[0.985]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/35',
              'disabled:cursor-not-allowed disabled:opacity-60',
              isPending && 'border-[var(--accent)] bg-[var(--accent-soft)]/50',
            )}
          >
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center">
              {p.icon}
            </span>
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-[var(--ink-1)]">
              {displayName}
            </span>
            {isPending ? (
              <Icon
                icon="lucide:loader-2"
                width={15}
                height={15}
                className="shrink-0 animate-spin text-[var(--accent)]"
                aria-hidden="true"
              />
            ) : supportsDesktopEmbed ? (
              <Icon
                icon="lucide:qr-code"
                width={15}
                height={15}
                className="hidden shrink-0 text-[var(--ink-3)] transition-colors duration-150 group-hover:text-[var(--accent)] sm:inline-flex"
                aria-hidden="true"
              />
            ) : (
              <Icon
                icon="lucide:chevron-right"
                width={15}
                height={15}
                className="shrink-0 text-[var(--ink-3)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--ink-2)]"
                aria-hidden="true"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
