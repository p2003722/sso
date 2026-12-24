'use client';

import React from 'react';
import Link from 'next/link';

export interface LiquidPillProps {
  label: string;
  href?: string;
  external?: boolean;
  onClick?: () => void;
  className?: string;
  trailingIcon?: React.ReactNode;
  leadingIcon?: React.ReactNode;
  ariaLabel?: string;
  tabIndex?: number;
}

/**
 * 液态逐字波浪胶囊按钮（支持站内 Link、外链 <a> 与 <button>）。
 */
export const LiquidPill: React.FC<LiquidPillProps> = ({
  label,
  href,
  external = false,
  onClick,
  className = '',
  trailingIcon,
  leadingIcon,
  ariaLabel,
  tabIndex,
}) => {
  const chars = Array.from(label);
  const content = (
    <>
      {leadingIcon}
      <span className="inline-flex items-center whitespace-nowrap" aria-hidden="true">
        {chars.map((ch, idx) => (
          <span
            key={`${ch}-${idx}`}
            className="labs-char"
            style={{ '--i': idx } as React.CSSProperties}
          >
            {ch === ' ' ? '\u00A0' : ch}
          </span>
        ))}
      </span>
      <span className="sr-only">{label}</span>
      {trailingIcon}
    </>
  );

  if (href) {
    if (!external && href.startsWith('/') && !href.startsWith('//')) {
      return (
        <Link
          href={href}
          tabIndex={tabIndex}
          onClick={onClick}
          aria-label={ariaLabel || label}
          className={`labs-liquid-btn ${className}`}
        >
          {content}
        </Link>
      );
    }

    return (
      <a
        href={href}
        target={external ? '_blank' : undefined}
        rel={external ? 'noopener noreferrer' : undefined}
        tabIndex={tabIndex}
        onClick={onClick}
        aria-label={ariaLabel || label}
        className={`labs-liquid-btn ${className}`}
      >
        {content}
      </a>
    );
  }

  return (
    <button
      type="button"
      tabIndex={tabIndex}
      onClick={onClick}
      aria-label={ariaLabel || label}
      className={`labs-liquid-btn cursor-pointer ${className}`}
    >
      {content}
    </button>
  );
};
