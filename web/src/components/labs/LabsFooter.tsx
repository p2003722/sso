'use client';

import React from 'react';
import Link from 'next/link';

export interface LabsFooterLink {
  label: string;
  href: string;
}

export interface LabsFooterProps {
  wordmark: string;
  subline: string;
  leftNote: string;
  links: readonly LabsFooterLink[];
}

/**
 * 巨型字标收尾页脚：响应当前 Labs 画布主题颜色。
 */
export const LabsFooter: React.FC<LabsFooterProps> = ({
  wordmark,
  subline,
  leftNote,
  links,
}) => {
  return (
    <footer
      className="border-t pt-14 pb-8"
      style={{ borderColor: 'var(--labs-border)', color: 'var(--labs-text)' }}
    >
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <div className="flex flex-col items-center text-center">
          <div className="select-none text-[clamp(2.4rem,8vw,6.2rem)] font-semibold leading-[1.08] tracking-[-0.02em]">
            {wordmark}
          </div>
          <p
            className="mt-3 font-mono-cn text-[11px] uppercase tracking-[0.28em]"
            style={{ color: 'var(--labs-muted)' }}
          >
            {subline}
          </p>
        </div>

        <div
          className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t pt-6 text-xs"
          style={{ borderColor: 'var(--labs-border)', color: 'var(--labs-muted)' }}
        >
          <span>{leftNote}</span>
          <div className="flex flex-wrap items-center gap-5">
            {links.map((item) => (
              <Link
                key={item.href + item.label}
                href={item.href}
                className="transition-opacity hover:opacity-100"
                style={{ color: 'var(--labs-text)' }}
              >
                {item.label}
              </Link>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
};
