'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import {
  smoothScrollToY,
  smoothstep,
  useIsMobile,
  usePinProgress,
  usePrefersReducedMotion,
} from '@/lib/usePinScroll';

interface GalleryItem {
  id: string;
  index: string;
  title: string;
  desc: string;
  urlLabel: string;
  preview: React.ReactNode;
}

/** 界面示例 1：账号首页 */
function PreviewAccountHome() {
  return (
    <div className="flex h-full flex-col justify-between gap-4 p-5">
      <div className="flex items-center gap-3.5">
        <div className="relative flex h-14 w-14 shrink-0 items-center justify-center">
          <svg width="56" height="56" viewBox="0 0 56 56" className="-rotate-90">
            <circle
              cx="28"
              cy="28"
              r="22"
              fill="none"
              stroke="var(--border-hairline)"
              strokeWidth="5"
            />
            <circle
              cx="28"
              cy="28"
              r="22"
              fill="none"
              stroke="var(--accent)"
              strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray="138.2"
              strokeDashoffset={138.2 * (1 - 0.8)}
            />
          </svg>
          <span className="tnum absolute text-[12px] font-bold text-[var(--ink-1)]">80</span>
        </div>
        <div className="min-w-0">
          <div className="text-[14px] font-semibold text-[var(--ink-1)]">欢迎，林知远</div>
          <div className="truncate text-[12px] text-[var(--ink-3)]">
            zhiyuan@example.com · 还有 1 项安全设置可完善
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2.5">
        {[
          { icon: 'lucide:user-round', label: '个人资料', meta: '已完善', soft: 'var(--accent-soft)', fg: 'var(--accent)' },
          { icon: 'lucide:shield-check', label: '登录与安全', meta: '80 / 100', soft: 'var(--ok-soft)', fg: 'var(--ok)' },
          { icon: 'lucide:monitor-smartphone', label: '设备与会话', meta: '3 台在线', soft: 'var(--warn-soft)', fg: 'var(--warn)' },
        ].map((tile) => (
          <div
            key={tile.label}
            className="rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-rail)] p-3"
          >
            <span
              className="inline-flex h-7 w-7 items-center justify-center rounded-full"
              style={{ backgroundColor: tile.soft, color: tile.fg }}
            >
              <Icon icon={tile.icon} className="h-3.5 w-3.5" />
            </span>
            <div className="mt-2.5 text-[12px] font-semibold text-[var(--ink-1)]">{tile.label}</div>
            <div className="tnum mt-0.5 text-[11px] text-[var(--ink-3)]">{tile.meta}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 界面示例 2：登录与安全 */
function PreviewSecurity() {
  return (
    <div className="divide-y divide-[var(--border-hairline)] px-5 py-2">
      {[
        {
          icon: 'lucide:key-round',
          title: '账号密码',
          detail: '46 天前修改',
          badge: '已设置',
          tone: 'ok',
        },
        {
          icon: 'lucide:fingerprint',
          title: '通行密钥',
          detail: 'MacBook Pro · iPhone',
          badge: '2 个',
          tone: 'ok',
        },
        {
          icon: 'lucide:shield-check',
          title: '两步验证 (TOTP)',
          detail: '异地或新设备触发核验',
          badge: '智能模式',
          tone: 'accent',
        },
      ].map((row) => (
        <div key={row.title} className="flex items-center justify-between gap-3 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-sunken)] text-[var(--ink-2)]">
              <Icon icon={row.icon} className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--ink-1)]">{row.title}</div>
              <div className="tnum truncate text-[11.5px] text-[var(--ink-3)]">{row.detail}</div>
            </div>
          </div>
          <span
            className="tnum shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
            style={
              row.tone === 'ok'
                ? { backgroundColor: 'var(--ok-soft)', color: 'var(--ok)' }
                : { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
            }
          >
            {row.badge}
          </span>
        </div>
      ))}
    </div>
  );
}

/** 界面示例 3：设备与会话 */
function PreviewSessions() {
  return (
    <div className="divide-y divide-[var(--border-hairline)] px-5 py-2">
      {[
        { icon: 'lucide:laptop', name: 'Chrome · Windows', meta: '当前设备 · 杭州', active: true },
        { icon: 'lucide:smartphone', name: 'Safari · iPhone', meta: '2 小时前 · 上海', active: false },
        { icon: 'lucide:terminal', name: 'CLI 工具', meta: '3 天前 · 杭州', active: false },
      ].map((item) => (
        <div key={item.name} className="flex items-center justify-between gap-3 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-sunken)] text-[var(--ink-2)]">
              <Icon icon={item.icon} className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--ink-1)]">{item.name}</div>
              <div className="tnum truncate text-[11.5px] text-[var(--ink-3)]">{item.meta}</div>
            </div>
          </div>
          {item.active ? (
            <span
              className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
              style={{ backgroundColor: 'var(--ok-soft)', color: 'var(--ok)' }}
            >
              本机
            </span>
          ) : (
            <span className="shrink-0 rounded-full border border-[var(--border-hairline)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-2)]">
              下线
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/** 界面示例 4：第三方授权 */
function PreviewAuthorizedApps() {
  return (
    <div className="divide-y divide-[var(--border-hairline)] px-5 py-2">
      {[
        { icon: 'lucide:git-branch', name: 'Gitea', scope: 'openid · profile · email', date: '03-14 授权' },
        { icon: 'lucide:server-cog', name: '运维平台', scope: 'openid · profile', date: '04-02 授权' },
        { icon: 'lucide:book-open', name: '知识库', scope: 'openid · email', date: '04-19 授权' },
      ].map((app) => (
        <div key={app.name} className="flex items-center justify-between gap-3 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent)]">
              <Icon icon={app.icon} className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--ink-1)]">{app.name}</div>
              <div className="font-mono-cn truncate text-[11px] text-[var(--ink-3)]">
                {app.scope}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="tnum hidden text-[11px] text-[var(--ink-3)] sm:inline">{app.date}</span>
            <span className="rounded-full border border-[var(--border-hairline)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--err)]">
              撤销
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

/** 界面示例 5：安全日志 */
function PreviewAuditLogs() {
  return (
    <div className="divide-y divide-[var(--border-hairline)] px-5 py-2">
      {[
        { action: '通行密钥登录', place: '杭州 · Chrome', time: '04-21 13:18' },
        { action: '授权应用「运维平台」', place: '杭州 · Web', time: '04-21 09:42' },
        { action: '刷新设备会话令牌', place: '上海 · Safari', time: '04-20 21:07' },
        { action: '更新两步验证策略', place: '杭州 · Chrome', time: '04-19 16:34' },
      ].map((row) => (
        <div key={row.time} className="flex items-center justify-between gap-3 py-2.5">
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-medium text-[var(--ink-1)]">
              {row.action}
            </div>
            <div className="truncate text-[11px] text-[var(--ink-3)]">{row.place}</div>
          </div>
          <span className="tnum font-mono-cn shrink-0 text-[11px] text-[var(--ink-3)]">
            {row.time}
          </span>
        </div>
      ))}
    </div>
  );
}

const GALLERY_ITEMS: readonly GalleryItem[] = [
  {
    id: 'home',
    index: '01',
    title: '账号首页',
    desc: '安全评分、待完善项与常用入口一屏汇总，打开即可掌握账号状态。',
    urlLabel: 'sso / profile',
    preview: <PreviewAccountHome />,
  },
  {
    id: 'security',
    index: '02',
    title: '登录与安全',
    desc: '集中管理密码、通行密钥与两步验证策略，随时调整校验严格度。',
    urlLabel: 'sso / profile#sec-login',
    preview: <PreviewSecurity />,
  },
  {
    id: 'sessions',
    index: '03',
    title: '设备与会话',
    desc: '查看所有仍处于登录态的电脑、手机与命令行工具，陌生设备一键下线。',
    urlLabel: 'sso / sessions',
    preview: <PreviewSessions />,
  },
  {
    id: 'apps',
    index: '04',
    title: '第三方授权',
    desc: '清晰列明每项自托管应用获授的资料范围，不需要时可立即撤销授权。',
    urlLabel: 'sso / authorized-apps',
    preview: <PreviewAuthorizedApps />,
  },
  {
    id: 'logs',
    index: '05',
    title: '安全日志',
    desc: '记录每一次登录、授权与策略变更的时间及归属地，异常访问无所遁形。',
    urlLabel: 'sso / logs',
    preview: <PreviewAuditLogs />,
  },
];

/**
 * 账号中心横向画廊：
 * 桌面端纵向滚动 1:1 映射横向位移（无分类切换、无整页变色）；
 * 移动端（<=899px）或减弱动态效果模式下自动降级为原生 scroll-snap 横滑。
 */
export function AccountGallery() {
  const isMobile = useIsMobile(899);
  const reducedMotion = usePrefersReducedMotion();
  const usePin = !isMobile && !reducedMotion;

  const trackRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const meterRef = useRef<HTMLDivElement>(null);
  const maxTranslateRef = useRef(0);

  const [trackHeight, setTrackHeight] = useState<number | undefined>(undefined);
  const [activeIdx, setActiveIdx] = useState(0);

  const total = GALLERY_ITEMS.length;

  const measureRail = useCallback(() => {
    const viewport = viewportRef.current;
    const rail = railRef.current;
    if (!viewport || !rail) return;
    const maxShift = Math.max(0, rail.scrollWidth - viewport.clientWidth);
    maxTranslateRef.current = maxShift;
    if (usePin && maxShift > 16) {
      const stickyH = Math.max(540, window.innerHeight);
      const travel = Math.max(Math.round(maxShift * 0.92), 520);
      setTrackHeight(stickyH + travel);
    } else {
      setTrackHeight(undefined);
    }
  }, [usePin]);

  useEffect(() => {
    let rafId = window.requestAnimationFrame(measureRail);
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            window.cancelAnimationFrame(rafId);
            rafId = window.requestAnimationFrame(measureRail);
          })
        : null;
    if (ro && viewportRef.current) ro.observe(viewportRef.current);
    if (ro && railRef.current) ro.observe(railRef.current);
    const onResize = () => {
      window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(measureRail);
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, [measureRail]);

  usePinProgress(trackRef, {
    mode: 'direct',
    disabled: !usePin || !trackHeight,
    disabledValue: 0,
    topOffset: 0,
    onProgress: (rawP) => {
      if (!usePin) return;
      const p = smoothstep(0.06, 0.94, rawP);
      const rail = railRef.current;
      const meter = meterRef.current;
      const shift = maxTranslateRef.current * p;
      if (rail) {
        rail.style.transform = `translate3d(-${shift.toFixed(1)}px, 0, 0)`;
      }
      if (meter) {
        const minScale = 1 / Math.max(1, total);
        meter.style.transform = `scaleX(${(minScale + (1 - minScale) * p).toFixed(4)})`;
      }
      const nextIdx = Math.min(total - 1, Math.round(p * Math.max(0, total - 1)));
      setActiveIdx((prev) => (prev === nextIdx ? prev : nextIdx));
    },
  });

  const handleNativeScroll = () => {
    if (pinActive) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const maxScroll = Math.max(1, viewport.scrollWidth - viewport.clientWidth);
    const p = Math.min(1, Math.max(0, viewport.scrollLeft / maxScroll));
    const nextIdx = Math.min(total - 1, Math.round(p * Math.max(0, total - 1)));
    setActiveIdx((prev) => (prev === nextIdx ? prev : nextIdx));
    if (meterRef.current) {
      const minScale = 1 / Math.max(1, total);
      meterRef.current.style.transform = `scaleX(${(minScale + (1 - minScale) * p).toFixed(4)})`;
    }
  };

  const jumpToCard = (targetIdx: number) => {
    const clamped = Math.max(0, Math.min(total - 1, targetIdx));
    if (usePin && trackRef.current && maxTranslateRef.current > 16) {
      const rect = trackRef.current.getBoundingClientRect();
      const trackTop = rect.top + window.scrollY;
      const travel = Math.max(1, (trackHeight ?? window.innerHeight) - window.innerHeight);
      const p = clamped / Math.max(1, total - 1);
      smoothScrollToY(trackTop + (0.06 + p * 0.88) * travel, 420);
      setActiveIdx(clamped);
    } else if (viewportRef.current) {
      const card = viewportRef.current.querySelectorAll<HTMLElement>('[data-gallery-card]')[clamped];
      card?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
      setActiveIdx(clamped);
    }
  };

  const pinActive = usePin && Boolean(trackHeight);

  return (
    <section
      id="account-gallery"
      ref={trackRef}
      aria-label="账号中心一览"
      style={{
        overflowAnchor: 'none',
        ...(pinActive && trackHeight ? { height: `${trackHeight}px` } : {}),
      }}
      className="labs-pin-track relative scroll-mt-14"
      data-mobile-flow="true"
    >
      <div
        className={
          pinActive
            ? 'labs-pin-sticky justify-center pt-14'
            : usePin
              ? 'flex min-h-[100dvh] flex-col justify-center overflow-hidden pt-14'
              : 'py-20'
        }
      >
        <div className="mx-auto w-full max-w-7xl px-5 sm:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl">
              <span
                className="font-mono-cn text-[11px] font-medium uppercase tracking-[0.08em]"
                style={{ color: 'var(--labs-accent)' }}
              >
                账号中心一览
              </span>
              <h2
                className="mt-2.5 text-[clamp(1.75rem,3vw,2.5rem)] font-semibold leading-[1.2] tracking-[-0.01em]"
                style={{ color: 'var(--labs-text)' }}
              >
                登录后，在这里掌控一切
              </h2>
              <p
                className="mt-2.5 text-[14.5px] leading-[1.7]"
                style={{ color: 'var(--labs-muted)' }}
              >
                从安全评分、通行密钥到活跃设备与应用授权，无需切换多套后台即可完成自检与管控。
              </p>
            </div>

            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  className="tnum font-mono-cn text-xs font-medium"
                  style={{ color: 'var(--labs-text)' }}
                >
                  {String(activeIdx + 1).padStart(2, '0')} / {String(total).padStart(2, '0')}
                </span>
                <div
                  className="h-1 w-24 overflow-hidden rounded-full"
                  style={{ backgroundColor: 'var(--labs-pill-bg)' }}
                  aria-hidden="true"
                >
                  <div
                    ref={meterRef}
                    className="h-full origin-left rounded-full"
                    style={{
                      backgroundColor: 'var(--labs-text)',
                      transform: `scaleX(${(1 / Math.max(1, total)).toFixed(4)})`,
                    }}
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => jumpToCard(activeIdx - 1)}
                  disabled={activeIdx <= 0}
                  aria-label="上一张界面示例"
                  style={{
                    borderColor: 'var(--labs-border)',
                    backgroundColor: 'var(--labs-surface)',
                    color: 'var(--labs-text)',
                  }}
                  className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <Icon icon="lucide:arrow-left" className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => jumpToCard(activeIdx + 1)}
                  disabled={activeIdx >= total - 1}
                  aria-label="下一张界面示例"
                  style={{
                    borderColor: 'var(--labs-border)',
                    backgroundColor: 'var(--labs-surface)',
                    color: 'var(--labs-text)',
                  }}
                  className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <Icon icon="lucide:arrow-right" className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>

          <div
            ref={viewportRef}
            onScroll={handleNativeScroll}
            style={
              pinActive
                ? { clipPath: 'inset(-20px -100vw -28px -4px)' }
                : { touchAction: 'pan-x pan-y' }
            }
            className={
              pinActive
                ? 'mt-9 w-full overflow-visible'
                : '-mx-5 mt-9 snap-x snap-mandatory scroll-pl-5 overflow-x-auto px-5 pb-2 [scrollbar-width:none] sm:-mx-8 sm:scroll-pl-8 sm:px-8 [&::-webkit-scrollbar]:hidden'
            }
          >
            <div ref={railRef} className="flex w-max gap-6 pr-8 will-change-transform">
              {GALLERY_ITEMS.map((item) => (
                <article
                  key={item.id}
                  data-gallery-card
                  style={{
                    borderColor: 'var(--labs-border)',
                    backgroundColor: 'var(--labs-surface)',
                    color: 'var(--labs-text)',
                  }}
                  className="flex w-[min(84vw,560px)] shrink-0 snap-start flex-col justify-between rounded-[28px] border p-5 shadow-[var(--shadow-ambient)] sm:p-6"
                >
                  {/* 静态窗口切片，仅供示意 */}
                  <div
                    aria-hidden="true"
                    className="overflow-hidden rounded-[20px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
                  >
                    <div className="flex h-10 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-4">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="h-2.5 w-2.5 rounded-full bg-[var(--border-default)]" />
                        <span className="h-2.5 w-2.5 rounded-full bg-[var(--border-default)]" />
                        <span className="font-mono-cn ml-1 truncate text-[11px] text-[var(--ink-3)]">
                          {item.urlLabel}
                        </span>
                      </div>
                      <span className="shrink-0 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono-cn text-[10.5px] font-medium text-[var(--ink-2)]">
                        界面示例
                      </span>
                    </div>
                    <div className="min-h-[208px]">{item.preview}</div>
                  </div>

                  <div className="mt-5 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <h3 className="text-[18px] font-semibold leading-snug text-[var(--labs-text)]">
                        {item.title}
                      </h3>
                      <p
                        className="mt-1.5 text-[13.5px] leading-[1.65]"
                        style={{ color: 'var(--labs-muted)' }}
                      >
                        {item.desc}
                      </p>
                    </div>
                    <span
                      className="tnum font-mono-cn shrink-0 text-xs font-medium opacity-55"
                      style={{ color: 'var(--labs-text)' }}
                    >
                      {item.index}
                    </span>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
