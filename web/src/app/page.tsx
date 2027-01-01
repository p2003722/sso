'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import { BrandMark } from '@/components/ui/BrandMark';
import { IntroPortalSkeleton } from '@/components/skeleton/AuthSplitCardSkeleton';
import WorkspaceShellSkeleton from '@/components/skeleton/WorkspaceShellSkeleton';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { smoothScrollToY } from '@/lib/usePinScroll';
import { useBranding } from '@/contexts/BrandingContext';

const PILLARS = [
  {
    title: '统一身份入口',
    bar: 'bg-[#0b57d0] dark:bg-[#a8c7fa]',
    desc: '登录 SSO 账号后，所有自研与自托管应用均可无缝协同工作，无需反复记忆多套密码，也能随时查看关联应用与跨应用账单。',
  },
  {
    title: '多端一致体验',
    bar: 'bg-[#f9ab00] dark:bg-[#fdd663]',
    desc: '无论正在使用电脑、手机还是微信小程序，都可以通过同一个账号畅享一致的登录体验，并随时按需管理个人资料与活跃设备。',
  },
  {
    title: '安全与隐私保护',
    bar: 'bg-[#1e8e3e] dark:bg-[#81c995]',
    desc: '支持硬件通行密钥、两步验证与异地登录风险检测，RS256 签名私钥始终隔离在服务端环境中，全面守护您的账号安全。',
  },
] as const;

function HomeRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/home');
  }, [router]);
  return <WorkspaceShellSkeleton />;
}

/**
 * SSO 账号介绍首页（对齐 Google myaccount.google.com/intro 图 5）：
 * - 上半纯白极简双栏：左字 + 右柔影圆徽与 4 枚无框独立小图标
 * - 下半浅冷灰通栏：3 列完全无边框纯文字 + 28px 彩色短横线
 * - 零假窗口、零厚卡片、零大圆点环、零敏感开放入口
 */
export default function IntroHomePage() {
  const { user, loading } = useAuth();
  const { brand_name, site_subtitle, copyright_text, needs_setup } = useBranding();
  const [activeNav, setActiveNav] = useState<'overview' | 'pillars'>('overview');

  useEffect(() => {
    const onScroll = () => {
      const el = document.getElementById('pillars');
      if (!el) return;
      const top = el.getBoundingClientRect().top;
      setActiveNav(top <= 160 ? 'pillars' : 'overview');
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  if (loading) {
    return <IntroPortalSkeleton />;
  }

  if (user) {
    return <HomeRedirect />;
  }

  const scrollToPillars = () => {
    const el = document.getElementById('pillars');
    if (!el) return;
    smoothScrollToY(el.getBoundingClientRect().top + window.scrollY - 64, 460);
  };

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[var(--portal-bg)] text-[var(--ink-1)]">
      {/* 极简通透顶栏 */}
      <header className="sticky top-0 z-40 border-b border-[var(--border-hairline)]/60 bg-[var(--portal-bg)]/92 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1160px] items-center justify-between gap-4 px-5 sm:px-8">
          <div className="flex items-center gap-7">
            <Link
              href="/"
              onClick={(e) => {
                e.preventDefault();
                smoothScrollToY(0, 400);
              }}
              className="inline-flex shrink-0 items-center gap-2.5 text-[17px] font-medium tracking-[-0.01em] text-[var(--ink-1)]"
            >
              <BrandMark size={32} />
              <span>{brand_name}</span>
            </Link>

            <nav aria-label="主导航" className="hidden h-16 items-center gap-6 md:flex">
              <button
                type="button"
                onClick={() => smoothScrollToY(0, 400)}
                className={`relative inline-flex h-full cursor-pointer items-center text-[13.5px] transition-colors ${
                  activeNav === 'overview'
                    ? 'font-medium text-[var(--ink-1)]'
                    : 'text-[var(--ink-2)] hover:text-[var(--ink-1)]'
                }`}
              >
                <span>概览</span>
                {activeNav === 'overview' && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-0 right-0 h-[2.5px] rounded-t-full bg-[var(--accent)]"
                  />
                )}
              </button>
              <button
                type="button"
                onClick={scrollToPillars}
                className={`relative inline-flex h-full cursor-pointer items-center text-[13.5px] transition-colors ${
                  activeNav === 'pillars'
                    ? 'font-medium text-[var(--ink-1)]'
                    : 'text-[var(--ink-2)] hover:text-[var(--ink-1)]'
                }`}
              >
                <span>安全与隐私</span>
                {activeNav === 'pillars' && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-0 right-0 h-[2.5px] rounded-t-full bg-[var(--accent)]"
                  />
                )}
              </button>
              <Link
                href="/login"
                className="text-[13.5px] text-[var(--ink-2)] transition-colors hover:text-[var(--ink-1)]"
              >
                通行密钥
              </Link>
              <a
                href="/api/docs/ai"
                target="_blank"
                rel="noreferrer"
                className="text-[13.5px] text-[var(--ink-2)] transition-colors hover:text-[var(--ink-1)]"
              >
                接入文档
              </a>
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-4">
            <ThemeToggle buttonClassName="h-8 w-8 text-[var(--ink-2)] hover:bg-[var(--bg-sunken)] hover:text-[var(--ink-1)]" />
            <Link
              href="/register"
              className="hidden px-1 text-[13.5px] font-medium text-[var(--accent)] transition-opacity hover:opacity-80 sm:inline-flex"
            >
              创建账号
            </Link>
            <Link
              href="/login"
              className="inline-flex h-10 items-center justify-center rounded-full bg-[var(--ink-btn)] px-5 text-[13.5px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)] active:scale-[0.98]"
            >
              前往 SSO 账号
            </Link>
          </div>
        </div>
      </header>

      <main className="flex flex-1 flex-col">
        {needs_setup && (
          <div className="border-b border-[var(--accent)]/20 bg-[var(--accent)]/8 px-5 py-3 sm:px-8">
            <div className="mx-auto flex max-w-[1120px] flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-[13.5px] text-[var(--ink-1)]">
                <Icon icon="lucide:sparkles" width={16} height={16} className="shrink-0 text-[var(--accent)]" />
                <span>检测到这是首次启动的空白实例，请先完成超级管理员与站点初始化。</span>
              </div>
              <Link
                href="/setup"
                className="inline-flex h-8 items-center justify-center rounded-full bg-[var(--accent)] px-4 text-[12.5px] font-medium text-white transition hover:opacity-90"
              >
                立即初始化系统
              </Link>
            </div>
          </div>
        )}
        {/* 上半纯白极简双栏 Hero（严格复刻 Google 图 5 呼吸感） */}
        <section
          className="bg-[var(--portal-bg)] px-5 py-16 sm:px-8 sm:py-24 lg:py-28"
          aria-label="SSO 统一账号概览"
        >
          <div className="mx-auto grid max-w-[1120px] grid-cols-1 items-center gap-12 lg:grid-cols-[1.02fr_0.98fr] lg:gap-16">
            <div className="min-w-0">
              <h1 className="text-[clamp(36px,4.6vw,54px)] font-normal leading-[1.18] tracking-[-0.01em] text-[var(--ink-1)]">
                享用所有自托管
                <br />
                服务
              </h1>
              <p className="mt-6 max-w-[44ch] text-[15.5px] leading-[1.78] text-[var(--ink-2)]">
                登录 SSO 账号可让使用的各项应用与服务发挥最大协同效能。借助统一账号，您可以安全管理通行密钥、登录设备与跨应用账单，随时随地轻松访问所需服务。
              </p>
            </div>

            {/* 右侧对称极简图示：中央柔影圆徽 + 左右 4 枚无框轻盈图标（375px 自动收紧防溢出） */}
            <div
              className="flex flex-wrap items-center justify-center gap-4 py-4 sm:flex-nowrap sm:gap-10"
              aria-hidden="true"
            >
              <Icon
                icon="lucide:fingerprint"
                width={32}
                height={32}
                className="shrink-0 text-[#1a73e8] opacity-90 sm:h-[38px] sm:w-[38px] dark:text-[#8ab4f8]"
              />
              <Icon
                icon="lucide:shield-check"
                width={32}
                height={32}
                className="shrink-0 text-[#1e8e3e] opacity-90 sm:h-[40px] sm:w-[40px] dark:text-[#81c995]"
              />

              <div className="flex h-[96px] w-[96px] shrink-0 items-center justify-center rounded-full bg-[var(--bg-surface)] shadow-[0_12px_36px_rgb(15_23_42/0.09),0_0_0_1px_rgb(15_23_42/0.05)] sm:h-[124px] sm:w-[124px] dark:bg-[#1e2128] dark:shadow-[0_14px_40px_rgb(0_0_0/0.5),0_0_0_1px_rgb(255_255_255/0.08)]">
                <BrandMark size={46} className="sm:h-[58px] sm:w-[58px]" />
              </div>

              <Icon
                icon="lucide:layout-grid"
                width={32}
                height={32}
                className="shrink-0 text-[#8430ce] opacity-85 sm:h-[38px] sm:w-[38px] dark:text-[#c58af9]"
              />
              <Icon
                icon="lucide:wallet"
                width={32}
                height={32}
                className="shrink-0 text-[#e37400] opacity-90 sm:h-[38px] sm:w-[38px] dark:text-[#fdd663]"
              />
            </div>
          </div>
        </section>

        {/* 下半浅冷灰通栏：3 列无边框纯文字 + 28px 彩色短横线 */}
        <section
          id="pillars"
          className="flex-1 scroll-mt-16 bg-[var(--portal-band)] px-5 py-16 sm:px-8 sm:py-20"
          aria-label="核心服务优势"
        >
          <div className="mx-auto grid max-w-[1120px] grid-cols-1 gap-10 md:grid-cols-3 md:gap-12">
            {PILLARS.map((item) => (
              <div key={item.title} className="min-w-0">
                <h2 className="text-[20px] font-normal leading-[1.35] text-[var(--ink-1)]">
                  {item.title}
                </h2>
                <div className={`mt-2.5 h-[2.5px] w-7 rounded-full ${item.bar}`} aria-hidden="true" />
                <p className="mt-4 text-[14px] leading-[1.78] text-[var(--ink-2)]">
                  {item.desc}
                </p>
              </div>
            ))}
          </div>
        </section>
      </main>

      {/* 极简浅灰底栏（零敏感开放入口） */}
      <footer className="border-t border-[var(--border-hairline)]/60 bg-[var(--portal-band)] px-5 py-6 text-[12px] text-[var(--ink-3)] sm:px-8">
        <div className="mx-auto flex max-w-[1120px] flex-wrap items-center justify-between gap-4">
          <span className="tnum">
            {copyright_text}
            {site_subtitle ? ` · ${site_subtitle}` : ''}
          </span>
          <div className="flex flex-wrap items-center gap-5">
            <Link href="/login" className="transition-colors hover:text-[var(--ink-1)]">
              登录
            </Link>
            <Link href="/register" className="transition-colors hover:text-[var(--ink-1)]">
              创建账号
            </Link>
            <a
              href="/.well-known/openid-configuration"
              target="_blank"
              rel="noreferrer"
              className="transition-colors hover:text-[var(--ink-1)]"
            >
              OIDC 发现
            </a>
            <a
              href="/api/docs/ai"
              target="_blank"
              rel="noreferrer"
              className="transition-colors hover:text-[var(--ink-1)]"
            >
              AI 接入文档
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
