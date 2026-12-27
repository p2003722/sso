'use client';

import { useState, useEffect } from 'react';
import { Icon } from '@iconify/react';
import { filterActiveSocialProviders } from '@/lib/social-providers';
import { cn } from '@/lib/utils';

interface SocialLoginButtonsProps {
  activeProviders?: string[];
  onTriggerStart?: () => void;
}

/**
 * 第三方登录平台铭牌网格：
 * - <= 4 个渠道时采用单列全宽清单，> 4 个渠道时采用规整双列对齐网格；
 * - 每项显式展示品牌图标 + 名称 + 右向箭头，告别无文字小圆豆排布；
 * - 点击时联动认证卡片顶部流光进度条并完整透传 redirect / add_account 参数。
 */
export default function SocialLoginButtons({
  activeProviders,
  onTriggerStart,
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
    let targetProvider = provider;
    if (provider === 'wechat') {
      const isWeChatClient =
        typeof window !== 'undefined' && /MicroMessenger/i.test(window.navigator.userAgent);
      if (isWeChatClient && internalProviders.includes('wechat_mp')) {
        targetProvider = 'wechat_mp';
      } else if (internalProviders.includes('wechat')) {
        targetProvider = 'wechat';
      } else {
        targetProvider = internalProviders.includes('wechat_mp') ? 'wechat_mp' : 'wechat';
      }
    }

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
            <Icon
              icon={isPending ? 'lucide:loader-2' : 'lucide:chevron-right'}
              width={15}
              height={15}
              className={cn(
                'shrink-0 text-[var(--ink-3)] transition-transform duration-150',
                isPending
                  ? 'animate-spin text-[var(--accent)]'
                  : 'group-hover:translate-x-0.5 group-hover:text-[var(--ink-2)]',
              )}
              aria-hidden="true"
            />
          </button>
        );
      })}
    </div>
  );
}
