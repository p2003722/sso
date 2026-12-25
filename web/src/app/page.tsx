'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import { BrandMark } from '@/components/ui/BrandMark';
import { CodeBlock } from '@/components/ui/CodeBlock';
import Spinner from '@/components/ui/Spinner';
import ThemeToggle from '@/components/ui/ThemeToggle';
import Toast from '@/components/ui/Toast';
import LoginForm from '@/components/auth/LoginForm';
import { LabsTopbar } from '@/components/labs/LabsTopbar';
import { AccountGallery } from '@/components/home/AccountGallery';

type DxTabId = 'oidc' | 'device' | 'miniapp';

const SSO_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || 'https://sso.example.com').replace(
  /\/$/,
  '',
);

const COPYRIGHT_TEXT = process.env.NEXT_PUBLIC_COPYRIGHT || '© 2026 SSO Portal';

const ACCOUNT_TILES = [
  {
    key: 'profile',
    title: '个人信息',
    desc: '维护头像、昵称、唯一用户名以及已验证的邮箱与手机号。',
    icon: 'lucide:user-round',
    target: '/profile',
    iconBg: 'var(--accent-soft)',
    iconColor: 'var(--accent)',
  },
  {
    key: 'security',
    title: '登录与安全',
    desc: '管理账号密码、Passkey 通行密钥与两步验证策略。',
    icon: 'lucide:shield-check',
    target: '/profile',
    iconBg: 'var(--ok-soft)',
    iconColor: 'var(--ok)',
  },
  {
    key: 'sessions',
    title: '设备与会话',
    desc: '查看电脑、手机与终端的活跃登录态，随时下线陌生设备。',
    icon: 'lucide:monitor-smartphone',
    target: '/sessions',
    iconBg: 'var(--warn-soft)',
    iconColor: 'var(--warn)',
  },
  {
    key: 'apps',
    title: '第三方授权',
    desc: '透明查看已授权的自托管应用与资料范围，支持一键撤销。',
    icon: 'lucide:blocks',
    target: '/authorized-apps',
    iconBg: 'var(--bg-sunken)',
    iconColor: 'var(--ink-1)',
  },
  {
    key: 'delegations',
    title: 'Agent 委托',
    desc: '审批智能体发起的短时委托请求，敏感操作须经本人确认。',
    icon: 'lucide:bot',
    target: '/agent-delegations',
    iconBg: 'var(--accent-soft)',
    iconColor: 'var(--accent)',
  },
  {
    key: 'logs',
    title: '安全日志',
    desc: '追溯每一次登录、授权与配置变更的时间、设备与归属地。',
    icon: 'lucide:scroll-text',
    target: '/logs',
    iconBg: 'var(--ok-soft)',
    iconColor: 'var(--ok)',
  },
] as const;

const SECURITY_COMMITMENTS = [
  {
    icon: 'lucide:lock-keyhole',
    title: '私钥与令牌签名只在服务端完成',
    desc: 'RS256 签名密钥与会话凭据均受服务端隔离保护，浏览器端不留存长期秘密。',
  },
  {
    icon: 'lucide:fingerprint',
    title: '生物特征永远留在你的设备上',
    desc: '通行密钥基于 WebAuthn 标准，指纹与面容信息仅在本地安全芯片完成校验。',
  },
  {
    icon: 'lucide:history',
    title: '每一次登录与授权都可追溯可撤销',
    desc: '全链路留痕设备变化与访问地点，发现异常可立即下线会话或收回应用权限。',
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
  "jwks_uri": "${SSO_BASE_URL}/.well-known/jwks.json",
  "code_challenge_methods_supported": ["S256"]
}`,
  },
  device: {
    lang: 'bash',
    title: 'RFC 8628 终端与无屏设备授权流',
    code: `curl -X POST ${SSO_BASE_URL}/api/oauth/device/code \\
  -d "client_id=cli_deploy_tool" \\
  -d "scope=openid profile email"

# 响应返回 user_code 与 verification_uri
# 用户在 /device 完成确认后轮询 token 端点即可签发`,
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
    router.replace('/profile');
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

  const handleCopyText = async (text: string, tip: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setToastMsg({ text: tip, type: 'success' });
    } catch {
      setToastMsg({ text: '当前环境不支持自动复制，请手动选择内容', type: 'error' });
    }
  };

  return (
    <div className="labs-canvas labs-theme-all min-h-[100dvh]">
      {toastMsg && (
        <Toast
          message={toastMsg.text}
          type={toastMsg.type}
          onClose={() => setToastMsg(null)}
        />
      )}

      <LabsTopbar
        tone="light"
        brand={
          <>
            <BrandMark size={24} />
            <span>SSO 账号中心</span>
          </>
        }
        nav={[
          { label: '账号管理', targetId: 'account-tiles' },
          { label: '账号中心一览', targetId: 'account-gallery' },
          { label: '开发者接入', targetId: 'labs-dx' },
          { label: '设备码验证', href: '/device' },
        ]}
        actions={({ iconBtnClass }) => (
          <>
            <ThemeToggle buttonClassName={iconBtnClass} />
            <Link
              href="/register"
              className="hidden h-9 items-center rounded-full px-3.5 text-[13px] font-medium text-[var(--labs-text)] opacity-80 transition hover:bg-black/6 hover:opacity-100 dark:hover:bg-white/10 sm:inline-flex"
            >
              创建账号
            </Link>
            <Link
              href="/login"
              className="hidden h-9 items-center gap-1.5 rounded-full bg-[var(--labs-pill-active-bg)] px-4 text-[13px] font-medium text-[var(--labs-pill-active-text)] transition hover:opacity-88 sm:inline-flex"
            >
              <span>登录</span>
              <Icon icon="lucide:arrow-right" className="h-3.5 w-3.5" />
            </Link>
          </>
        )}
        mobileActions={
          <>
            <Link
              href="/login"
              className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-full bg-[var(--ink-btn)] text-sm font-medium text-[var(--on-ink-btn)]"
            >
              <span>登录</span>
              <Icon icon="lucide:arrow-right" className="h-4 w-4" />
            </Link>
            <Link
              href="/register"
              className="inline-flex h-10 w-full items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-sm font-medium text-[var(--ink-1)]"
            >
              创建账号
            </Link>
          </>
        }
      />

      <main>
        {/* 首屏：暖米白底 + 极淡绿色径向晕染 + 左侧说明与右侧真实登录卡 */}
        <section
          id="stage-hero"
          className="relative overflow-hidden pb-16 pt-24 lg:pb-20 lg:pt-28"
          aria-label="统一账号入口与登录"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-100 dark:opacity-60"
            style={{
              background:
                'radial-gradient(60% 55% at 85% 20%, rgb(72 240 139 / 0.10), transparent 70%)',
            }}
          />

          <div className="relative z-10 mx-auto grid max-w-7xl grid-cols-1 items-center gap-12 px-5 sm:px-8 lg:grid-cols-[1.1fr_0.9fr]">
            <div className="min-w-0">
              <span
                className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono-cn text-[11px] font-medium tracking-wide"
                style={{
                  borderColor: 'var(--labs-border)',
                  backgroundColor: 'var(--labs-surface)',
                  color: 'var(--labs-text)',
                }}
              >
                <Icon icon="lucide:shield-check" className="h-3.5 w-3.5 text-[var(--ok)]" />
                <span>SSO 账号</span>
              </span>

              <h1
                className="mt-5 text-[clamp(2rem,4vw,3.25rem)] font-semibold leading-[1.15] tracking-[-0.01em]"
                style={{ color: 'var(--labs-text)' }}
              >
                一个账号，通行全部自托管服务
              </h1>

              <p
                className="mt-4 max-w-[44ch] text-[15.5px] leading-[1.75]"
                style={{ color: 'var(--labs-muted)' }}
              >
                在这里管理你的个人资料、登录方式、设备与第三方授权。你的账号安全，由你掌控。
              </p>

              <ul
                className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3 text-[13.5px] font-medium"
                style={{ color: 'var(--labs-text)' }}
              >
                <li className="inline-flex items-center gap-2">
                  <Icon icon="lucide:fingerprint" className="h-4 w-4 text-[var(--ok)]" />
                  <span>通行密钥免密登录</span>
                </li>
                <li className="inline-flex items-center gap-2">
                  <Icon icon="lucide:shield" className="h-4 w-4 text-[var(--accent)]" />
                  <span>两步验证</span>
                </li>
                <li className="inline-flex items-center gap-2">
                  <Icon icon="lucide:monitor-x" className="h-4 w-4 text-[var(--warn)]" />
                  <span>随时下线陌生设备</span>
                </li>
              </ul>
            </div>

            <div className="mx-auto w-full min-w-0 max-w-[440px] rounded-[28px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-overlay)] sm:p-8 lg:mx-0 lg:justify-self-end">
              <Suspense
                fallback={
                  <div className="flex min-h-[300px] items-center justify-center">
                    <Spinner size="md" />
                  </div>
                }
              >
                <LoginForm embedded />
              </Suspense>

              <div className="mt-6 border-t border-[var(--border-hairline)] pt-4 text-center text-[13.5px] text-[var(--ink-2)]">
                还没有账号？{' '}
                <Link
                  href="/register"
                  className="font-medium text-[var(--accent)] hover:underline"
                >
                  创建账号
                </Link>
              </div>
            </div>
          </div>
        </section>

        {/* 管理分类磁贴区 */}
        <section
          id="account-tiles"
          className="scroll-mt-14 border-y py-20 lg:py-24"
          style={{
            borderColor: 'var(--labs-border)',
            backgroundColor: 'var(--labs-surface)',
          }}
          aria-label="在账号中心，你可以管理"
        >
          <div className="mx-auto max-w-7xl px-5 sm:px-8">
            <div className="max-w-2xl">
              <span
                className="font-mono-cn text-[11px] font-medium uppercase tracking-[0.08em]"
                style={{ color: 'var(--labs-accent)' }}
              >
                账号管理
              </span>
              <h2
                className="mt-2.5 text-[clamp(1.75rem,3vw,2.45rem)] font-semibold leading-[1.2] tracking-[-0.01em]"
                style={{ color: 'var(--labs-text)' }}
              >
                在账号中心，你可以管理
              </h2>
              <p
                className="mt-2.5 text-[14.5px] leading-[1.7]"
                style={{ color: 'var(--labs-muted)' }}
              >
                选择任一项进入登录页，认证完成后将直接带你前往对应管理页面。
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {ACCOUNT_TILES.map((tile) => (
                <Link
                  key={tile.key}
                  href={`/login?redirect=${encodeURIComponent(tile.target)}`}
                  style={{
                    borderColor: 'var(--labs-border)',
                    backgroundColor: 'var(--labs-bg)',
                  }}
                  className="group flex flex-col justify-between rounded-[24px] border p-6 transition duration-200 hover:-translate-y-0.5 hover:shadow-[var(--shadow-ambient)]"
                >
                  <div>
                    <span
                      className="inline-flex h-11 w-11 items-center justify-center rounded-full"
                      style={{ backgroundColor: tile.iconBg, color: tile.iconColor }}
                    >
                      <Icon icon={tile.icon} className="h-5 w-5" />
                    </span>
                    <h3
                      className="mt-4 text-[17px] font-semibold"
                      style={{ color: 'var(--labs-text)' }}
                    >
                      {tile.title}
                    </h3>
                    <p
                      className="mt-1.5 text-[13.5px] leading-[1.65]"
                      style={{ color: 'var(--labs-muted)' }}
                    >
                      {tile.desc}
                    </p>
                  </div>

                  <div
                    className="mt-6 inline-flex items-center gap-1 text-[13px] font-medium"
                    style={{ color: 'var(--labs-accent)' }}
                  >
                    <span>登录后管理</span>
                    <Icon
                      icon="lucide:arrow-right"
                      className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5"
                    />
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </section>

        {/* 桌面端 1:1 钉住横向画廊：账号中心一览 */}
        <AccountGallery />

        {/* 安全承诺条 */}
        <section className="px-5 py-10 sm:px-8 lg:py-14" aria-label="安全与隐私承诺">
          <div className="mx-auto max-w-7xl">
            <div
              className="grid grid-cols-1 gap-8 rounded-[28px] p-8 md:grid-cols-3"
              style={{ backgroundColor: 'var(--labs-surface-soft)' }}
            >
              {SECURITY_COMMITMENTS.map((item) => (
                <div key={item.title} className="flex flex-col gap-3">
                  <span
                    className="inline-flex h-10 w-10 items-center justify-center rounded-full"
                    style={{
                      backgroundColor: 'var(--labs-surface)',
                      color: 'var(--labs-text)',
                    }}
                  >
                    <Icon icon={item.icon} className="h-5 w-5" />
                  </span>
                  <h3
                    className="text-[16px] font-semibold leading-snug"
                    style={{ color: 'var(--labs-text)' }}
                  >
                    {item.title}
                  </h3>
                  <p
                    className="text-[13.5px] leading-[1.7]"
                    style={{ color: 'var(--labs-muted)' }}
                  >
                    {item.desc}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 精简开发者接入区 */}
        <section
          id="labs-dx"
          className="scroll-mt-14 py-16 lg:py-24"
          aria-label="开发者协议接入示例"
        >
          <div className="mx-auto grid max-w-7xl grid-cols-1 items-center gap-10 px-5 sm:px-8 lg:grid-cols-[0.82fr_1.18fr] lg:gap-14">
            <div className="min-w-0">
              <span
                className="font-mono-cn text-[11px] font-medium uppercase tracking-[0.08em]"
                style={{ color: 'var(--labs-accent)' }}
              >
                开发者接入
              </span>
              <h2
                className="mt-2.5 text-[clamp(1.75rem,3vw,2.45rem)] font-semibold leading-[1.2] tracking-[-0.01em]"
                style={{ color: 'var(--labs-text)' }}
              >
                标准 OIDC 与多端 SDK，分钟级完成服务接入
              </h2>
              <p
                className="mt-3 text-[14.5px] leading-[1.75]"
                style={{ color: 'var(--labs-muted)' }}
              >
                自托管应用可直接读取发现文档与 JWKS 公钥校验令牌，命令行与微信小程序亦可按规范接入设备流与双向加签 SDK。
              </p>

              <div className="mt-6 flex flex-wrap items-center gap-5 text-[13.5px] font-medium">
                <a
                  href="/.well-known/openid-configuration"
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: 'var(--labs-accent)' }}
                  className="inline-flex items-center gap-1 hover:underline"
                >
                  <span>OIDC 发现文档</span>
                  <Icon icon="lucide:arrow-up-right" className="h-3.5 w-3.5" />
                </a>
                <a
                  href="/api/docs/ai"
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: 'var(--labs-accent)' }}
                  className="inline-flex items-center gap-1 hover:underline"
                >
                  <span>AI 接入文档</span>
                  <Icon icon="lucide:arrow-up-right" className="h-3.5 w-3.5" />
                </a>
              </div>
            </div>

            <div className="min-w-0">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div
                  className="inline-flex rounded-full p-1"
                  style={{ backgroundColor: 'var(--labs-pill-bg)' }}
                  role="tablist"
                  aria-label="选择接入示例"
                >
                  {(
                    [
                      { k: 'oidc', label: 'OIDC 发现端点' },
                      { k: 'device', label: 'CLI 设备码' },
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
                        style={{
                          backgroundColor: active ? 'var(--labs-pill-active-bg)' : 'transparent',
                          color: active ? 'var(--labs-pill-active-text)' : 'var(--labs-pill-text)',
                        }}
                        className="h-8 cursor-pointer rounded-full px-4 text-xs font-medium whitespace-nowrap transition-colors"
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mb-2.5 text-xs" style={{ color: 'var(--labs-muted)' }}>
                {DX_SNIPPETS[dxTab].title}
              </div>

              <CodeBlock
                tone="dark"
                language={DX_SNIPPETS[dxTab].lang}
                code={DX_SNIPPETS[dxTab].code}
                onCopy={(c) => void handleCopyText(c, '已复制接入示例代码')}
              />
            </div>
          </div>
        </section>
      </main>

      {/* 四列页脚 */}
      <footer
        className="border-t py-14"
        style={{ borderColor: 'var(--labs-border)', color: 'var(--labs-muted)' }}
      >
        <div className="mx-auto max-w-7xl px-5 sm:px-8">
          <div className="grid grid-cols-1 gap-10 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <h3
                className="text-[13px] font-semibold"
                style={{ color: 'var(--labs-text)' }}
              >
                账号
              </h3>
              <ul className="mt-3.5 space-y-2.5 text-[13px]">
                <li>
                  <Link href="/login" className="transition-colors hover:text-[var(--labs-text)]">
                    登录
                  </Link>
                </li>
                <li>
                  <Link href="/register" className="transition-colors hover:text-[var(--labs-text)]">
                    创建账号
                  </Link>
                </li>
                <li>
                  <Link
                    href="/forgot-password"
                    className="transition-colors hover:text-[var(--labs-text)]"
                  >
                    找回密码
                  </Link>
                </li>
                <li>
                  <Link href="/device" className="transition-colors hover:text-[var(--labs-text)]">
                    设备码验证
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <h3
                className="text-[13px] font-semibold"
                style={{ color: 'var(--labs-text)' }}
              >
                安全
              </h3>
              <ul className="mt-3.5 space-y-2.5 text-[13px]">
                <li>
                  <Link
                    href={`/login?redirect=${encodeURIComponent('/profile')}`}
                    className="transition-colors hover:text-[var(--labs-text)]"
                  >
                    通行密钥
                  </Link>
                </li>
                <li>
                  <Link
                    href={`/login?redirect=${encodeURIComponent('/profile')}`}
                    className="transition-colors hover:text-[var(--labs-text)]"
                  >
                    两步验证
                  </Link>
                </li>
                <li>
                  <Link
                    href={`/login?redirect=${encodeURIComponent('/sessions')}`}
                    className="transition-colors hover:text-[var(--labs-text)]"
                  >
                    设备与会话
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <h3
                className="text-[13px] font-semibold"
                style={{ color: 'var(--labs-text)' }}
              >
                开发者
              </h3>
              <ul className="mt-3.5 space-y-2.5 text-[13px]">
                <li>
                  <a
                    href="/.well-known/openid-configuration"
                    target="_blank"
                    rel="noreferrer"
                    className="transition-colors hover:text-[var(--labs-text)]"
                  >
                    OIDC 发现文档
                  </a>
                </li>
                <li>
                  <a
                    href="/api/docs/ai"
                    target="_blank"
                    rel="noreferrer"
                    className="transition-colors hover:text-[var(--labs-text)]"
                  >
                    AI 接入文档
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <div className="flex items-center gap-2.5">
                <BrandMark size={24} />
                <span
                  className="text-[14px] font-semibold"
                  style={{ color: 'var(--labs-text)' }}
                >
                  SSO 账号中心
                </span>
              </div>
              <p className="mt-3 text-[13px] leading-[1.7]">
                统一身份认证与账号安全中心，连接全部自托管服务与标准 OIDC 应用。
              </p>
            </div>
          </div>

          <div
            className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t pt-6 text-[12px]"
            style={{ borderColor: 'var(--labs-border)' }}
          >
            <span className="tnum">{COPYRIGHT_TEXT}</span>
            <span>基于 OpenID Connect、WebAuthn 与 RFC 8628 构建</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
