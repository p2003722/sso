'use client';

import Link from 'next/link';
import { Icon } from '@iconify/react';

interface MobileBackButtonProps {
  href?: string;
  label?: string;
}

/**
 * 手机端二级页面返回按钮（对齐 Google Account 手机端 `← 页面标题`）。
 */
export default function MobileBackButton({
  href = '/home',
  label = '返回账号首页',
}: MobileBackButtonProps) {
  return (
    <Link
      href={href}
      aria-label={label}
      className="-ml-2 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--ink-1)] transition-colors hover:bg-[var(--bg-hover)] active:scale-95 md:hidden"
    >
      <Icon icon="lucide:arrow-left" width={22} height={22} />
    </Link>
  );
}
