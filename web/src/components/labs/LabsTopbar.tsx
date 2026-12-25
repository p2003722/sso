'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import * as Dialog from '@radix-ui/react-dialog';
import { Icon } from '@iconify/react';
import { smoothScrollToY } from '@/lib/usePinScroll';
import { cn } from '@/lib/utils';

export interface LabsNavItem {
  label: string;
  href?: string;
  targetId?: string;
}

export interface LabsTopbarProps {
  brand: React.ReactNode;
  brandHref?: string;
  nav: LabsNavItem[];
  actions?: React.ReactNode | ((ctx: { overHero: boolean; iconBtnClass: string }) => React.ReactNode);
  heroId?: string;
  /** 顶栏色调模式：auto 随暗夜首屏自动切色；light 恒用画布磨砂玻璃与深色文字（浅色首屏专用） */
  tone?: 'auto' | 'light';
  activeSection?: string;
  mobileFooter?: React.ReactNode;
  mobileActions?: React.ReactNode;
}

/**
 * 门户顶栏：在首屏暗夜舞台上保持透明白字，滚出首屏（rect.bottom <= 64）后切换为画布磨砂玻璃与墨黑激活态。
 * 当 tone="light" 时首帧起即恒定为画布磨砂玻璃，不注册滚动监听，避免浅色首屏出现白字闪烁。
 * 所有颜色通过显式类名控制，严禁 [&_button]:text-white 穿透写法。
 */
export const LabsTopbar: React.FC<LabsTopbarProps> = ({
  brand,
  brandHref = '/',
  nav,
  actions,
  heroId = 'stage-hero',
  tone = 'auto',
  activeSection,
  mobileFooter,
  mobileActions,
}) => {
  const [heroVisible, setHeroVisible] = useState(tone === 'auto');
  const [menuOpen, setMenuOpen] = useState(false);

  const overHero = tone === 'light' ? false : heroVisible;

  useEffect(() => {
    if (tone === 'light') return;
    let rafId = 0;
    const check = () => {
      rafId = 0;
      const heroEl = document.getElementById(heroId);
      if (!heroEl) {
        setHeroVisible(false);
        return;
      }
      const rect = heroEl.getBoundingClientRect();
      setHeroVisible(rect.bottom > 64);
    };
    const schedule = () => {
      if (!rafId) rafId = window.requestAnimationFrame(check);
    };
    rafId = window.requestAnimationFrame(check);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [heroId, tone]);

  const scrollToTarget = (targetId: string) => {
    const el = document.getElementById(targetId);
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY - 56;
    smoothScrollToY(top, 460);
  };

  const barToneStyle: React.CSSProperties = overHero
    ? {
        backgroundColor: 'rgba(6, 10, 17, 0.28)',
        borderColor: 'rgba(255, 255, 255, 0.1)',
        color: '#f5f7fb',
      }
    : {
        backgroundColor: 'var(--labs-topbar-bg)',
        borderColor: 'var(--labs-border)',
        color: 'var(--labs-text)',
      };

  const iconBtnClass = overHero
    ? 'text-white/80 hover:text-white hover:bg-white/12'
    : 'text-[var(--labs-text)] opacity-80 hover:opacity-100 hover:bg-black/6 dark:hover:bg-white/10';

  const renderedActions =
    typeof actions === 'function' ? actions({ overHero, iconBtnClass }) : actions;

  return (
    <>
      <header
        style={barToneStyle}
        className="labs-topbar labs-topbar-glass fixed inset-x-0 top-0 z-40 h-14 border-b"
      >
        <div className="mx-auto flex h-full max-w-7xl items-center justify-between gap-4 px-5 sm:px-8">
          <Link
            href={brandHref}
            onClick={(e) => {
              if (brandHref === '/' && window.location.pathname === '/') {
                e.preventDefault();
                smoothScrollToY(0, 420);
              }
            }}
            className="inline-flex shrink-0 items-center gap-2.5 whitespace-nowrap text-sm font-semibold tracking-tight active:scale-[0.98]"
          >
            {brand}
          </Link>

          <nav aria-label="主导航" className="hidden items-center gap-1 md:flex">
            {nav.map((item) => {
              const isActive = Boolean(item.targetId && activeSection === item.targetId);
              const cls = cn(
                'cursor-pointer rounded-full px-3.5 py-1.5 text-[13px] whitespace-nowrap transition-colors duration-150 active:scale-[0.97]',
                isActive
                  ? overHero
                    ? 'bg-white/16 font-medium text-white'
                    : 'bg-[var(--labs-pill-active-bg)] font-medium text-[var(--labs-pill-active-text)]'
                  : overHero
                    ? 'text-white/75 hover:bg-white/10 hover:text-white'
                    : 'text-[var(--labs-text)] opacity-75 hover:bg-black/6 hover:opacity-100 dark:hover:bg-white/10',
              );

              if (item.targetId) {
                return (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => scrollToTarget(item.targetId!)}
                    className={cls}
                  >
                    {item.label}
                  </button>
                );
              }

              return (
                <Link key={item.label} href={item.href || '/'} className={cls}>
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex shrink-0 items-center gap-1.5">
            {renderedActions}

            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              aria-label="打开菜单"
              className={cn(
                'inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-colors active:scale-[0.94] md:hidden',
                iconBtnClass,
              )}
            >
              <Icon icon="lucide:menu" className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <Dialog.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <Dialog.Portal>
          <Dialog.Overlay
            onClick={() => setMenuOpen(false)}
            className="anim-overlay fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[3px] md:hidden"
          />
          <Dialog.Content className="anim-drawer-right fixed inset-y-0 right-0 z-50 flex w-[min(18.5rem,84vw)] flex-col border-l border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-6 text-[var(--ink-1)] shadow-[var(--shadow-overlay)] focus:outline-none md:hidden">
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-4">
              <Dialog.Title className="flex items-center gap-2.5 text-sm font-semibold">
                {brand}
              </Dialog.Title>
              <Dialog.Description className="sr-only">门户移动端导航菜单</Dialog.Description>
              <Dialog.Close
                type="button"
                onClick={() => setMenuOpen(false)}
                aria-label="关闭菜单"
                className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-sunken)] hover:text-[var(--ink-1)]"
              >
                <Icon icon="lucide:x" className="h-4 w-4" />
              </Dialog.Close>
            </div>

            <nav aria-label="移动端导航" className="mt-4 flex flex-col gap-1.5">
              {nav.map((item) => {
                const itemCls =
                  'flex w-full cursor-pointer items-center justify-between rounded-[var(--rad-sm)] px-3.5 py-2.5 text-left text-sm text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-sunken)] hover:text-[var(--ink-1)]';
                if (item.targetId) {
                  return (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        window.setTimeout(() => scrollToTarget(item.targetId!), 120);
                      }}
                      className={itemCls}
                    >
                      <span>{item.label}</span>
                      <Icon icon="lucide:chevron-right" className="h-4 w-4 opacity-60" />
                    </button>
                  );
                }
                return (
                  <Link
                    key={item.label}
                    href={item.href || '/'}
                    onClick={() => setMenuOpen(false)}
                    className={itemCls}
                  >
                    <span>{item.label}</span>
                    <Icon icon="lucide:chevron-right" className="h-4 w-4 opacity-60" />
                  </Link>
                );
              })}
            </nav>

            {mobileActions && <div className="mt-4 flex flex-col gap-2">{mobileActions}</div>}

            {mobileFooter && (
              <div className="mt-auto border-t border-[var(--border-hairline)] pt-4">
                {mobileFooter}
              </div>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
};
