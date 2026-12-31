'use client';

import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';

const NAV_DEPTH_KEY = 'sso_nav_depth';

interface MobileBackButtonProps {
  href?: string;
  label?: string;
}

/**
 * 手机端二级页面返回按钮（基于站内导航深度栈而非 SPA 下不更新的 document.referrer）。
 */
export default function MobileBackButton({
  href = '/home',
  label = '返回上一页',
}: MobileBackButtonProps) {
  const router = useRouter();

  const handleBack = () => {
    if (typeof window !== 'undefined') {
      try {
        const depth = Number(window.sessionStorage.getItem(NAV_DEPTH_KEY) || '0');
        if (depth > 1 && window.history.length > 1) {
          router.back();
          return;
        }
      } catch {
        // 忽略受限存储
      }
    }
    router.push(href);
  };

  return (
    <button
      type="button"
      onClick={handleBack}
      aria-label={label}
      className="-ml-2 inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-hover)] active:scale-95 md:hidden"
    >
      <Icon icon="lucide:arrow-left" width={22} height={22} />
    </button>
  );
}
