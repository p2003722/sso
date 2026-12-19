'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import Spinner from '@/components/ui/Spinner';
import Button from '@/components/ui/Button';
import ThemeToggle from '@/components/ui/ThemeToggle';
import IdentityConsolePreview from '@/components/home/IdentityConsolePreview';
import DeveloperIntegrationSection from '@/components/home/DeveloperIntegrationSection';

function HomeRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/profile');
  }, [router]);
  return (
    <div className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--bg-canvas)]">
      <Spinner size="lg" />
    </div>
  );
}

const FACT_ITEMS = [
  { label: '核心协议', value: 'OIDC + PKCE', note: 'RS256 公钥轮换与动态客户端注册' },
  { label: '多端无密', value: 'Passkey + TOTP', note: '支持硬件指纹钥匙与智能风险复核' },
  { label: '终端授权', value: 'RFC 8628', note: 'CLI、TV 与 AI Agent 短时人工确认' },
  { label: '审计口径', value: '全链路留痕', note: '登录 IP 归属、设备变更与会话强退' },
];

const SCOPE_IN = [
  '基于 Cookie 会话与标准 OIDC / OAuth 2.0 为自托管应用提供单点登录。',
  '支持 Passkey 通行密钥、TOTP 验证器与多渠道社交账号关联。',
  '为 CLI 工具（Device Flow）与 AI Agent 委托提供显式人工审批流。',
  '保留完整安全审计流、异常浏览器变更提示与一键下线所有设备能力。',
];

const SCOPE_OUT = [
  '不充当复杂商业计费、订阅配额或 CRM 客户资产系统。',
  '不将用户生物识别特征明文上传至服务端，仅保存公钥凭证。',
  '不隐藏异常状态或降级日志，所有会话限制与拒绝动作如实落库。',
  '不强制引入重型前端运行时或与业务无关的第三方分析埋点。',
];

export default function Home() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--bg-canvas)]">
        <Spinner size="lg" />
      </div>
    );
  }

  if (user) {
    return <HomeRedirect />;
  }

  return (
    <div className="min-h-[100dvh] bg-[var(--bg-canvas)] text-[var(--ink-2)]">
      {/* 56px Sticky 毛玻璃顶栏 */}
      <header className="sticky top-0 z-40 h-14 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/80 shadow-[inset_0_1px_0_var(--glass-line)] backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-[1200px] items-center justify-between gap-4 px-5 sm:px-8 lg:px-12">
          <Link
            href="/"
            className="flex shrink-0 items-center gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-[var(--ink-1)]"
          >
            <img
              src={process.env.NEXT_PUBLIC_LOGO_URL || '/logo.svg'}
              alt="Logo"
              className="h-7 w-7 rounded-[var(--rad-xs)] border border-[var(--border-hairline)] object-cover"
            />
            <span>账号中心</span>
          </Link>

          <div className="flex items-center gap-2">
            <ThemeToggle />
            <Link href="/register" className="hidden sm:inline-flex">
              <Button variant="ghost" size="sm">
                创建账号
              </Button>
            </Link>
            <Link href="/login">
              <Button variant="primary" size="sm">
                进入账号中心
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="anim-page-in">
        {/* 1. 产品即演示 Hero */}
        <section className="mx-auto flex min-h-[calc(100dvh-56px)] max-w-[1200px] items-center px-5 py-12 sm:px-8 lg:px-12 lg:py-16">
          <div className="grid w-full grid-cols-1 items-center gap-10 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] lg:gap-12">
            <div className="text-left">
              <div className="inline-flex items-center gap-2 rounded-[var(--rad-pill)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1 text-[12px] font-medium tracking-[0.02em] text-[var(--ink-2)]">
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                <span>统一身份底座 · OIDC / Passkey / Agent 委托</span>
              </div>

              <h1 className="mt-5 text-[clamp(30px,4vw,44px)] font-semibold leading-[1.22] tracking-[-0.01em] text-[var(--ink-1)]">
                一个可验证的身份中枢，连接全部私有服务
              </h1>

              <p className="mt-4 max-w-[490px] text-[15px] leading-[1.7] text-[var(--ink-2)]">
                将 Git 仓库、知识库、云存储与 AI 智能体收敛至同一套身份与会话体系。用本地通行密钥、标准 OIDC 协议与可追溯的授权审批，替代分散密码。
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-3">
                <Link href="/login">
                  <Button variant="primary" size="lg">
                    <span>前往账号中心</span>
                    <Icon icon="lucide:arrow-right" width={16} height={16} />
                  </Button>
                </Link>
                <Link href="/register">
                  <Button variant="secondary" size="lg">
                    创建账号
                  </Button>
                </Link>
              </div>
            </div>

            <div>
              <IdentityConsolePreview />
            </div>
          </div>
        </section>

        {/* 2. 内联工程事实条 */}
        <section className="border-y border-[var(--border-hairline)] bg-[var(--bg-surface)]">
          <div className="mx-auto max-w-[1200px] px-5 py-8 sm:px-8 lg:px-12">
            <div className="grid grid-cols-1 divide-y divide-[var(--border-hairline)] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
              {FACT_ITEMS.map((item) => (
                <div
                  key={item.label}
                  className="py-4 sm:px-4 lg:px-6 lg:py-1 first:lg:pl-0 last:lg:pr-0"
                >
                  <div className="text-[12px] font-medium text-[var(--ink-3)]">{item.label}</div>
                  <div className="tnum mt-1 font-mono text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-1)]">
                    {item.value}
                  </div>
                  <div className="mt-1 text-[12.5px] text-[var(--ink-2)]">{item.note}</div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 3. 双栏能力阐述 + DX 开发者集成区 */}
        <section className="mx-auto max-w-[1200px] px-5 py-16 sm:px-8 lg:px-12 lg:py-20">
          <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-12">
            <div>
              <div className="text-[12px] font-medium tracking-[0.02em] text-[var(--accent)]">
                标准协议接入
              </div>
              <h2 className="mt-2 text-[clamp(22px,2.4vw,28px)] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
                标准 OIDC 与多端 SDK，分钟级完成服务接入
              </h2>
              <p className="mt-3 text-[14.5px] leading-[1.7] text-[var(--ink-2)]">
                无需针对不同后端语言重复造轮子。自托管服务可直接读取标准发现文档与 JWKS 公钥完成校验，命令行与微信小程序亦可按规范接入设备流与双向加签 SDK。
              </p>
              <div className="mt-6 flex flex-col divide-y divide-[var(--border-hairline)] border-y border-[var(--border-hairline)]">
                <div className="flex items-center justify-between py-3 text-[13px]">
                  <span className="text-[var(--ink-2)]">支持授权模式</span>
                  <span className="font-mono text-[12.5px] text-[var(--ink-1)]">
                    Auth Code + PKCE / Device Flow
                  </span>
                </div>
                <div className="flex items-center justify-between py-3 text-[13px]">
                  <span className="text-[var(--ink-2)]">应用管理与凭证轮换</span>
                  <Link href="/login" className="font-medium text-[var(--accent)] hover:underline">
                    进入控制台查看 →
                  </Link>
                </div>
              </div>
            </div>

            <DeveloperIntegrationSection />
          </div>
        </section>

        {/* 4. 负向规格边界对比 */}
        <section className="border-t border-[var(--border-hairline)] bg-[var(--bg-sunken)]">
          <div className="mx-auto max-w-[1200px] px-5 py-16 sm:px-8 lg:px-12 lg:py-20">
            <div className="max-w-[540px]">
              <div className="text-[12px] font-medium tracking-[0.02em] text-[var(--ink-3)]">
                架构边界说明
              </div>
              <h2 className="mt-2 text-[clamp(22px,2.4vw,28px)] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
                只做边界清晰的身份与授权基础设施
              </h2>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2">
              <div className="rounded-[var(--rad-lg)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-ambient)]">
                <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-1)]">
                  <Icon icon="lucide:check-circle-2" width={16} height={16} className="text-[var(--ok)]" />
                  <span>我们专注做好的能力</span>
                </div>
                <ul className="mt-4 flex flex-col divide-y divide-[var(--border-hairline)]">
                  {SCOPE_IN.map((line) => (
                    <li key={line} className="py-3 first:pt-0 last:pb-0 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                      {line}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-[var(--rad-lg)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-ambient)]">
                <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-1)]">
                  <Icon icon="lucide:minus-circle" width={16} height={16} className="text-[var(--ink-3)]" />
                  <span>明确不引入的复杂度</span>
                </div>
                <ul className="mt-4 flex flex-col divide-y divide-[var(--border-hairline)]">
                  {SCOPE_OUT.map((line) => (
                    <li key={line} className="py-3 first:pt-0 last:pb-0 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                      {line}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* 5. 克制左对齐收尾 CTA */}
        <section className="border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
          <div className="mx-auto flex max-w-[1200px] flex-col items-start justify-between gap-6 px-5 py-14 sm:flex-row sm:items-center sm:px-8 lg:px-12">
            <div>
              <h2 className="text-[22px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
                准备好管理您的统一账号了吗？
              </h2>
              <p className="mt-1.5 text-[14px] text-[var(--ink-2)]">
                登录工作台配置通行密钥、审阅活跃设备与已授权应用。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Link href="/login">
                <Button variant="primary" size="lg">
                  前往登录
                </Button>
              </Link>
              <Link href="/register">
                <Button variant="secondary" size="lg">
                  创建账号
                </Button>
              </Link>
            </div>
          </div>
        </section>
      </main>

      {/* 规整页脚 */}
      <footer className="border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
        <div className="mx-auto grid max-w-[1200px] grid-cols-2 gap-8 px-5 py-10 text-[13px] sm:grid-cols-4 sm:px-8 lg:px-12">
          <div className="col-span-2 sm:col-span-1">
            <div className="flex items-center gap-2 font-semibold text-[var(--ink-1)]">
              <img
                src={process.env.NEXT_PUBLIC_LOGO_URL || '/logo.svg'}
                alt="Logo"
                className="h-5 w-5 rounded-[4px] border border-[var(--border-hairline)] object-cover"
              />
              <span>账号中心</span>
            </div>
            <p className="mt-2.5 text-[12px] leading-relaxed text-[var(--ink-3)]">
              统一身份认证、Passkey 通行密钥与 OIDC 授权控制中枢。
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-[12px] font-semibold text-[var(--ink-1)]">账号入口</span>
            <Link href="/login" className="text-[var(--ink-2)] hover:text-[var(--ink-1)]">账号登录</Link>
            <Link href="/register" className="text-[var(--ink-2)] hover:text-[var(--ink-1)]">创建账号</Link>
            <Link href="/forgot-password" className="text-[var(--ink-2)] hover:text-[var(--ink-1)]">忘记密码</Link>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-[12px] font-semibold text-[var(--ink-1)]">控制台</span>
            <Link href="/profile" className="text-[var(--ink-2)] hover:text-[var(--ink-1)]">个人信息</Link>
            <Link href="/sessions" className="text-[var(--ink-2)] hover:text-[var(--ink-1)]">会话管理</Link>
            <Link href="/authorized-apps" className="text-[var(--ink-2)] hover:text-[var(--ink-1)]">应用授权</Link>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-[12px] font-semibold text-[var(--ink-1)]">授权流</span>
            <Link href="/device" className="text-[var(--ink-2)] hover:text-[var(--ink-1)]">设备码验证</Link>
            <Link href="/agent-delegations" className="text-[var(--ink-2)] hover:text-[var(--ink-1)]">Agent 委托</Link>
            <span className="pt-2 text-[12px] text-[var(--ink-3)]">{process.env.NEXT_PUBLIC_COPYRIGHT || '© 2026 SSO Portal'}</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
