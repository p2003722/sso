'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import { BrandMark } from '@/components/ui/BrandMark';
import { CodeBlock } from '@/components/ui/CodeBlock';
import { SpectrumHalo } from '@/components/ui/SpectrumHalo';
import Spinner from '@/components/ui/Spinner';
import ThemeToggle from '@/components/ui/ThemeToggle';
import Toast from '@/components/ui/Toast';
import { smoothScrollToY } from '@/lib/usePinScroll';

type DxTabId = 'oidc' | 'device' | 'agent' | 'miniapp';

const SSO_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || 'https://sso.example.com').replace(
  /\/$/,
  '',
);

const COPYRIGHT_TEXT = process.env.NEXT_PUBLIC_COPYRIGHT || '© 2026 SSO Portal';

const FAQS = [
  {
    q: '什么是 SSO 统一账号中心？',
    a: 'SSO 账号中心是你访问全部自托管服务与应用的单一身份入口。在这里统一维护个人资料、登录凭证、授权应用、活跃设备与跨应用付款订单。',
  },
  {
    q: '支持哪些免密与安全验证方式？',
    a: '支持通行密钥（WebAuthn / 指纹 / 面容）、验证器 App (TOTP)、邮箱与短信验证码登录，并内置智能异地风控与两步验证策略。生物特征与私钥始终留在你的本地设备安全芯片中。',
  },
  {
    q: '如何在个人中心统一查看付款与订单？',
    a: '下游应用对接 PayGate 支付网关时传入用户的 OIDC sub 主键，登录账号中心后即可在「付款与订单」页面查看跨应用交易状态、渠道单号与退款进度，并对临近过期的待支付订单继续付款。',
  },
] as const;

const DX_SNIPPETS: Record<DxTabId, { lang: string; title: string; code: string }> = {
  oidc: {
    lang: 'json',
    title: '标准 OpenID Connect 发现与 PKCE 授权',
    code: `GET /.well-known/openid-configuration HTTP/1.1

{
  "issuer": "${SSO_BASE_URL}",
  "authorization_endpoint": "${SSO_BASE_URL}/api/oauth/authorize",
  "token_endpoint": "${SSO_BASE_URL}/api/oauth/token",
  "device_authorization_endpoint": "${SSO_BASE_URL}/api/oauth/device_authorization",
  "jwks_uri": "${SSO_BASE_URL}/.well-known/jwks.json",
  "code_challenge_methods_supported": ["S256"]
}`,
  },
  device: {
    lang: 'bash',
    title: 'RFC 8628 设备授权（由应用引导用户打开 verification_uri_complete）',
    code: `curl -X POST ${SSO_BASE_URL}/api/oauth/device_authorization \\
  -H "Content-Type: application/x-www-form-urlencoded" \\
  -d "client_id=cli_deploy_tool" \\
  -d "scope=openid profile email"

# 响应返回 user_code 与 verification_uri_complete
# 引导用户在浏览器打开 verification_uri_complete 确认后，轮询 /api/oauth/token 领取令牌`,
  },
  agent: {
    lang: 'bash',
    title: 'Agent 委托授权（机密客户端须使用 HTTP Basic Auth，并引导打开 verification_uri）',
    code: `curl -X POST ${SSO_BASE_URL}/api/agent-auth/request \\
  -u "YOUR_CLIENT_ID:YOUR_CLIENT_SECRET" \\
  -H "Content-Type: application/json" \\
  -d '{
    "target_email": "user@example.com",
    "action": "代表用户提交审批单 #1024",
    "scopes": "approval.execute"
  }'

# 响应返回 delegation_id 与 verification_uri（{BASE_URL}/agent-delegations）
# 系统下发 6 位确认码，用户打开 verification_uri 批准后，调用 /api/agent-auth/poll 领取令牌`,
  },
  miniapp: {
    lang: 'typescript',
    title: '微信小程序静默建号与双向签名接入',
    code: `import { createSsoClient } from 'sso-miniapp-sdk';

const sso = createSsoClient({
  baseUrl: '${SSO_BASE_URL}',
  appId: 'wx_app_client_id',
});

const session = await sso.loginWithWeChatCode();`,
  },
};

function HomeRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/home');
  }, [router]);
  return (
    <div className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--bg-canvas)]">
      <Spinner size="lg" />
    </div>
  );
}

export default function Home() {
  const { user, loading } = useAuth();
  const [dxTab, setDxTab] = useState<DxTabId>('oidc');
  const [dxOpen, setDxOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<{
    text: string;
    type: 'success' | 'error' | 'info';
  } | null>(null);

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

  const scrollTo = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    smoothScrollToY(el.getBoundingClientRect().top + window.scrollY - 56, 460);
  };

  const handleCopyText = async (text: string, tip: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setToastMsg({ text: tip, type: 'success' });
    } catch {
      setToastMsg({ text: '当前环境不支持自动复制，请手动选择内容', type: 'error' });
    }
  };

  return (
    <div className="min-h-[100dvh] overflow-x-clip bg-[var(--bg-surface)] text-[var(--ink-1)]">
      {toastMsg && (
        <Toast
          message={toastMsg.text}
          type={toastMsg.type}
          onClose={() => setToastMsg(null)}
        />
      )}

      {/* Apple 式极轻单层吸顶导航（零阴影、仅 3 个纯文字入口，不含 /device 与 /agent-delegations） */}
      <header className="sticky top-0 z-40 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]/86 backdrop-blur-md">
        <div className="mx-auto flex h-13 max-w-[1024px] items-center justify-between gap-4 px-5 sm:px-8">
          <Link
            href="/"
            onClick={(e) => {
              e.preventDefault();
              smoothScrollToY(0, 400);
            }}
            className="inline-flex shrink-0 items-center gap-2 text-[17px] font-medium tracking-[-0.01em] text-[var(--ink-1)]"
          >
            <BrandMark
              size={22}
              className="rounded-[6px] !bg-[var(--contrast-btn)] !text-[var(--on-contrast-btn)]"
            />
            <span>SSO 账号中心</span>
          </Link>

          <nav aria-label="主导航" className="flex items-center gap-1 sm:gap-5">
            <Link
              href="/login"
              className="rounded-full px-2.5 py-1 text-[12.5px] font-normal text-[var(--ink-1)] transition-colors hover:text-[var(--accent)] sm:px-0"
            >
              登录
            </Link>
            <Link
              href="/register"
              className="hidden rounded-full px-2.5 py-1 text-[12.5px] font-normal text-[var(--ink-2)] transition-colors hover:text-[var(--ink-1)] sm:inline-flex sm:px-0"
            >
              创建账号
            </Link>
            <button
              type="button"
              onClick={() => scrollTo('faq')}
              className="hidden cursor-pointer text-[12.5px] font-normal text-[var(--ink-2)] transition-colors hover:text-[var(--ink-1)] sm:inline-flex"
            >
              常见问题解答
            </button>
            <ThemeToggle buttonClassName="text-[var(--ink-2)] hover:text-[var(--ink-1)] hover:bg-[var(--bg-sunken)] h-8 w-8" />
          </nav>
        </div>
      </header>

      <main>
        {/* 首屏 Hero：Apple 图 1 居中视觉图腾 + 大标题 + 唯一蓝色胶囊 */}
        <section
          className="relative px-5 pb-16 pt-14 text-center sm:px-8 sm:pb-20 sm:pt-18"
          style={{
            background:
              'radial-gradient(65% 58% at 50% 34%, var(--bg-surface) 0%, var(--bg-canvas) 100%)',
          }}
          aria-label="SSO 统一账号概览"
        >
          <div className="mx-auto flex max-w-[720px] flex-col items-center">
            <SpectrumHalo size={172} />

            <h1 className="mt-7 text-[clamp(32px,4.5vw,48px)] font-semibold leading-[1.16] tracking-[-0.01em] text-[var(--ink-1)]">
              一个账号，尽享全部自托管服务
            </h1>

            <p className="mt-4 max-w-[540px] text-[16px] leading-[1.6] text-[var(--ink-2)] sm:text-[18px]">
              只需一个统一账号，即可访问所有自托管服务与账单记录。
              <br className="hidden sm:inline" />
              登录以管理你的账号。
            </p>

            <div className="mt-8">
              <Link
                href="/login"
                className="inline-flex h-10 items-center justify-center rounded-full bg-[var(--ink-btn)] px-7 text-[14.5px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)] active:scale-[0.98]"
              >
                登录
              </Link>
            </div>
          </div>

          {/* 双列无边价值白卡（Apple 图 1 底部羽化过渡） */}
          <div className="mx-auto mt-16 grid max-w-[920px] grid-cols-1 gap-6 text-left md:mt-20 md:grid-cols-2">
            <article className="rounded-[24px] bg-[var(--bg-surface)] p-8 shadow-[0_1px_2px_rgb(15_23_42/0.03)] sm:p-10">
              <Icon
                icon="lucide:sliders-horizontal"
                width={28}
                height={28}
                className="text-[var(--accent)]"
                aria-hidden="true"
              />
              <h2 className="mt-5 text-[24px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
                一切尽在掌握
              </h2>
              <p className="mt-3 text-[15px] leading-[1.7] text-[var(--ink-2)]">
                查看或更新昵称、密码和安全设置等重要信息，以及联系方式、跨应用付款与订单，并随时管理连接账号的所有活跃设备。
              </p>
            </article>

            <article className="rounded-[24px] bg-[var(--bg-surface)] p-8 shadow-[0_1px_2px_rgb(15_23_42/0.03)] sm:p-10">
              <Icon
                icon="lucide:shield-check"
                width={28}
                height={28}
                className="text-[var(--accent)]"
                aria-hidden="true"
              />
              <h2 className="mt-5 text-[24px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
                隐私和安全性
              </h2>
              <p className="mt-3 text-[15px] leading-[1.7] text-[var(--ink-2)]">
                通过通行密钥、两步验证与智能异地风控保护账号安全。RS256 签名私钥仅留存在服务端隔离环境中，让你始终掌握自己的数据与授权。
              </p>
            </article>
          </div>
        </section>

        {/* 纯白 FAQ 与精简开发者接入区（居中窄阅读栏） */}
        <section
          id="faq"
          className="scroll-mt-14 bg-[var(--bg-surface)] px-5 py-16 sm:px-8 sm:py-20"
          aria-label="常见问题解答"
        >
          <div className="mx-auto max-w-[680px]">
            <Icon
              icon="lucide:message-square-text"
              width={28}
              height={28}
              className="text-[var(--accent)]"
              aria-hidden="true"
            />

            <div className="mt-6 space-y-8">
              {FAQS.map((item) => (
                <div key={item.q}>
                  <h2 className="text-[18px] font-semibold leading-[1.35] text-[var(--ink-1)]">
                    {item.q}
                  </h2>
                  <p className="mt-2 text-[14.5px] leading-[1.75] text-[var(--ink-2)]">
                    {item.a}
                  </p>
                </div>
              ))}
            </div>

            {/* 开发者协议接入（Vercel Geist 极简折叠区） */}
            <div id="dx" className="mt-12 scroll-mt-14 border-t border-[var(--border-hairline)] pt-8">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setDxOpen((v) => !v)}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-[14px] font-medium text-[var(--accent)] hover:underline"
                >
                  <span>{dxOpen ? '收起开发者接入示例' : '查看开发者接入示例'}</span>
                  <Icon
                    icon={dxOpen ? 'lucide:chevron-up' : 'lucide:chevron-down'}
                    width={15}
                    height={15}
                  />
                </button>

                <div className="flex flex-wrap items-center gap-4 text-[13px] font-medium">
                  <a
                    href="/.well-known/openid-configuration"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[var(--ink-2)] transition-colors hover:text-[var(--accent)]"
                  >
                    <span>OIDC 发现文档</span>
                    <Icon icon="lucide:arrow-up-right" width={13} height={13} />
                  </a>
                  <a
                    href="/api/docs/ai"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[var(--ink-2)] transition-colors hover:text-[var(--accent)]"
                  >
                    <span>AI 接入文档</span>
                    <Icon icon="lucide:arrow-up-right" width={13} height={13} />
                  </a>
                </div>
              </div>

              {dxOpen && (
                <div className="mt-6">
                  <div
                    className="mb-3 inline-flex flex-wrap gap-0.5 rounded-full bg-[var(--bg-sunken)] p-1"
                    role="tablist"
                    aria-label="选择接入示例"
                  >
                    {(
                      [
                        { k: 'oidc', label: 'OIDC 发现' },
                        { k: 'device', label: '设备授权' },
                        { k: 'agent', label: 'Agent 委托' },
                        { k: 'miniapp', label: '小程序 SDK' },
                      ] as const
                    ).map((item) => {
                      const active = dxTab === item.k;
                      return (
                        <button
                          key={item.k}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setDxTab(item.k)}
                          className={
                            active
                              ? 'h-8 cursor-pointer rounded-full bg-[var(--bg-surface)] px-3.5 text-xs font-medium whitespace-nowrap text-[var(--ink-1)] shadow-[var(--shadow-control)]'
                              : 'h-8 cursor-pointer rounded-full px-3.5 text-xs font-medium whitespace-nowrap text-[var(--ink-2)] transition-colors hover:text-[var(--ink-1)]'
                          }
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>

                  <p className="mb-2 text-[12px] text-[var(--ink-3)]">{DX_SNIPPETS[dxTab].title}</p>

                  <CodeBlock
                    tone="dark"
                    language={DX_SNIPPETS[dxTab].lang}
                    code={DX_SNIPPETS[dxTab].code}
                    onCopy={(c) => void handleCopyText(c, '已复制接入示例代码')}
                  />
                </div>
              )}
            </div>
          </div>
        </section>
      </main>

      {/* 极简浅灰页脚（零 /device 与 /agent-delegations 开放入口） */}
      <footer className="bg-[var(--bg-canvas)] px-5 py-8 text-[12px] text-[var(--ink-3)] sm:px-8">
        <div className="mx-auto max-w-[920px]">
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border-hairline)] pt-5">
            <span className="tnum">{COPYRIGHT_TEXT} · 基于 OpenID Connect、WebAuthn 与 RFC 8628 构建</span>
            <div className="flex flex-wrap items-center gap-4">
              <Link href="/login" className="transition-colors hover:text-[var(--ink-1)]">
                登录
              </Link>
              <Link href="/register" className="transition-colors hover:text-[var(--ink-1)]">
                创建账号
              </Link>
              <Link href="/forgot-password" className="transition-colors hover:text-[var(--ink-1)]">
                找回密码
              </Link>
              <a
                href="/.well-known/openid-configuration"
                target="_blank"
                rel="noreferrer"
                className="transition-colors hover:text-[var(--ink-1)]"
              >
                OIDC 发现文档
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
        </div>
      </footer>
    </div>
  );
}
