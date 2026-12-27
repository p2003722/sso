'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import SocialLoginButtons from '@/components/auth/SocialLoginButtons';
import Skeleton from '@/components/ui/Skeleton';
import { AuthTransitionLink, useAuthCard } from '@/contexts/AuthCardContext';
import { filterActiveSocialProviders } from '@/lib/social-providers';
import { buildAuthQuerySuffix } from '@/lib/utils';

function SocialLoginContent() {
  const searchParams = useSearchParams();
  const { setBusy, setHeaderOverride } = useAuthCard();

  const rawRedirectParam = searchParams.get('redirect') || searchParams.get('return_to') || '';
  const isAddAccount =
    searchParams.get('add_account') === '1' || searchParams.get('add_account') === 'true';

  const [providers, setProviders] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    if (isAddAccount) {
      setHeaderOverride({
        title: '使用第三方账号',
        subtitle: '选择其他平台账号登录并添加至当前设备',
      });
    } else {
      setHeaderOverride(null);
    }
    return () => {
      setHeaderOverride(null);
    };
  }, [isAddAccount, setHeaderOverride]);

  useEffect(() => {
    let active = true;
    fetch('/api/social/providers', { credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error('加载第三方登录渠道失败');
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        setProviders(Array.isArray(data?.providers) ? data.providers : []);
      })
      .catch(() => {
        if (!active) return;
        setLoadError('无法获取第三方登录渠道，请稍后重试');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const backQuery = buildAuthQuerySuffix({
    redirect: rawRedirectParam,
    addAccount: isAddAccount,
  });
  const backToLoginHref = backQuery ? `/login?${backQuery}` : '/login';
  const activeList = filterActiveSocialProviders(providers);

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col justify-between">
      <div>
        {loading ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-4 w-48 rounded-[6px]" />
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {Array.from({ length: 8 }).map((_, idx) => (
                <Skeleton key={idx} className="h-11 w-full rounded-[12px]" />
              ))}
            </div>
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-4 py-3 text-[13.5px] text-[var(--err)]"
          >
            <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" aria-hidden="true" />
            <span>{loadError}</span>
          </div>
        ) : activeList.length === 0 ? (
          <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-canvas)]/60 px-5 py-6 text-center">
            <Icon
              icon="lucide:shield-alert"
              width={22}
              height={22}
              className="mx-auto mb-2.5 text-[var(--ink-3)]"
              aria-hidden="true"
            />
            <p className="text-[14px] leading-[1.6] text-[var(--ink-2)]">
              当前暂未开启第三方登录渠道，请返回使用账号密码或通行密钥登录。
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3.5">
            <p className="text-[14px] leading-[1.5] text-[var(--ink-2)]">
              请选择您要用于登录的第三方平台账号：
            </p>
            <SocialLoginButtons
              activeProviders={providers}
              onTriggerStart={() => setBusy(true)}
            />
          </div>
        )}
      </div>

      <div className="mt-auto flex items-center justify-end pt-8">
        <AuthTransitionLink
          href={backToLoginHref}
          direction="backward"
          className="inline-flex h-10 items-center rounded-full px-4 text-[14px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
        >
          返回账号登录
        </AuthTransitionLink>
      </div>
    </div>
  );
}

/**
 * 独立第三方登录页（共享 Google M3 1040px 双栏认证白卡与顶部流光过渡动画）。
 */
export default function SocialLoginPage() {
  return (
    <Suspense
      fallback={
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {Array.from({ length: 6 }).map((_, idx) => (
            <Skeleton key={idx} className="h-11 w-full rounded-[12px]" />
          ))}
        </div>
      }
    >
      <SocialLoginContent />
    </Suspense>
  );
}
