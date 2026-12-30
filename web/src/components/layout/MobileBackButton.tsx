'use client';

import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';

interface MobileBackButtonProps {
  href?: string;
  label?: string;
}

/**
 * 手机端二级页面返回按钮（有站内历史时返回上一页，无历史则回落至指定地址或 /home）。
 */
export default function MobileBackButton({
  href = '/home',
  label = '返回上一页',
}: MobileBackButtonProps) {
  const router = useRouter();

  const handleBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      const sameOriginRef =
        document.referrer &&
        document.referrer.startsWith(window.location.origin);
      if (sameOriginRef) {
        router.back();
        return;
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
