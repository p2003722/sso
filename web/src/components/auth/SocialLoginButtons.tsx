'use client';

import { useState, useEffect } from 'react';
import Button from '@/components/ui/Button';
import { filterActiveSocialProviders } from '@/lib/social-providers';

interface SocialLoginButtonsProps {
  activeProviders?: string[];
}

export default function SocialLoginButtons({ activeProviders }: SocialLoginButtonsProps) {
  const [fetchedProviders, setFetchedProviders] = useState<string[]>([]);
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
    let targetProvider = provider;
    if (provider === 'wechat') {
      const isWeChatClient = typeof window !== 'undefined' && /MicroMessenger/i.test(window.navigator.userAgent);
      if (isWeChatClient && internalProviders.includes('wechat_mp')) {
        targetProvider = 'wechat_mp';
      } else if (internalProviders.includes('wechat')) {
        targetProvider = 'wechat';
      } else {
        targetProvider = internalProviders.includes('wechat_mp') ? 'wechat_mp' : 'wechat';
      }
    }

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

  const total = filteredProviders.length;
  const rows: (typeof filteredProviders)[] =
    total <= 4
      ? [filteredProviders]
      : [
          filteredProviders.slice(0, Math.ceil(total / 2)),
          filteredProviders.slice(Math.ceil(total / 2)),
        ];

  return (
    <div className="mt-4 flex w-full flex-col items-center gap-3">
      {rows.map((rowItems, rowIndex) => (
        <div key={rowIndex} className="flex w-full flex-wrap justify-center gap-2.5">
          {rowItems.map((p) => (
            <Button
              key={p.key}
              variant="social"
              type="button"
              onClick={() => handleSocialLogin(p.key)}
              title={p.name}
              aria-label={`使用 ${p.name} 登录`}
            >
              {p.icon}
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
}
