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

type DxTabId = 'oidc' | 'device' | 'agent' | 'miniapp';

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
  },
  {
    key: 'security',
    title: '登录与安全',
    desc: '管理账号密码、Passkey 通行密钥与两步验证策略。',
    icon: 'lucide:shield-check',
    target: '/profile#sec-login',
  },
  {
    key: 'orders',
    title: '付款与订单',
    desc: '统一查看各接入应用的支付记录、退款进度与待支付订单。',
    icon: 'lucide:receipt-text',
    target: '/orders',
  },
  {
    key: 'sessions',
    title: '设备与会话',
    desc: '查看电脑、手机与终端的活跃登录态，随时下线陌生设备。',
    icon: 'lucide:monitor-smartphone',
    target: '/sessions',
  },
  {
    key: 'apps',
    title: '第三方授权',
    desc: '透明查看已授权的自托管应用与资料范围，支持一键撤销。',
    icon: 'lucide:blocks',
    target: '/authorized-apps',
  },
  {
    key: 'logs',
    title: '安全日志',
    desc: '追溯每一次登录、授权与配置变更的时间、设备与归属地。',
    icon: 'lucide:scroll-text',
    target: '/logs',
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
    router.replace('/profile');
  }, [router]);
  return (
    <div className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--bg-rail)]">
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
      <div className="flex min-h-[100dvh] w-full items-center justify-center bg-[var(--bg-rail)]">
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
            <BrandMark size={26} />
            <span className="font-medium">SSO 账号中心</span>
          </>
        }
        nav={[
          { label: '账号管理', targetId: 'account-tiles' },
          { label: '安全承诺', targetId: 'security-promise' },
          { label: '开发者接入', targetId: 'labs-dx' },
        ]}
        actions={({ iconBtnClass }) => (
          <>
            <ThemeToggle buttonClassName={iconBtnClass} />
            <Link
              href="/register"
              className="hidden h-9 items-center rounded-full px-4 text-[13.5px] font-medium text-[var(--accent)] transition hover:bg-[var(--accent-soft)]/60 sm:inline-flex"
            >
              创建账号
            </Link>
            <Link
              href="/login"
              className="hidden h-9 items-center gap-1.5 rounded-full bg-[var(--ink-btn)] px-5 text-[13.5px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)] sm:inline-flex"
            >
              <span>登录</span>
            </Link>
          </>
        )}
        mobileActions={
          <>
            <Link
              href="/login"
              className="inline-flex h-10 w-full items-center justify-center rounded-full bg-[var(--ink-btn)] text-sm font-medium text-[var(--on-ink-btn)] hover:bg-[var(--accent-hover)]"
            >
              登录
            </Link>
            <Link
              href="/register"
              className="inline-flex h-10 w-full items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] text-sm font-medium text-[var(--accent)]"
            >
              创建账号
            </Link>
          </>
        }
      />

      <main>
        {/* 首屏：Google Sign-In v3 风格——浅冷蓝灰底上居中纯净大圆角白卡 */}
        <section
          id="stage-hero"
          className="px-4 pb-14 pt-22 sm:px-6 sm:pb-16 sm:pt-26 lg:px-8 lg:pt-28"
          aria-label="统一账号入口与登录"
        >
          <div className="mx-auto max-w-[1040px] rounded-[28px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-ambient)] sm:p-10 lg:p-12">
            <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[1fr_400px] lg:gap-14">
              <div className="flex min-w-0 flex-col justify-between lg:py-2">
                <div>
                  <BrandMark size={40} />
                  <h1 className="mt-6 text-[clamp(30px,3.2vw,38px)] font-normal leading-[1.2] tracking-normal text-[var(--ink-1)]">
                    登录
                  </h1>
                  <p className="mt-3 max-w-[36ch] text-[16px] leading-[1.6] text-[var(--ink-2)]">
                    使用你的统一账号，通行全部自托管服务与账单记录。
                  </p>
                </div>

                <ul className="mt-8 space-y-4 border-t border-[var(--border-hairline)] pt-6 text-[13.5px] text-[var(--ink-2)] lg:mt-14">
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Icon icon="lucide:fingerprint" className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="font-medium text-[var(--ink-1)]">通行密钥免密登录</div>
                      <div className="mt-0.5 text-[12.5px] text-[var(--ink-3)]">
                        使用指纹、面容或安全密钥快速认证，私钥不离开设备
                      </div>
                    </div>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Icon icon="lucide:shield-check" className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="font-medium text-[var(--ink-1)]">两步验证与设备风控</div>
                      <div className="mt-0.5 text-[12.5px] text-[var(--ink-3)]">
                        支持智能异地验证与活跃设备一键下线
                      </div>
                    </div>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Icon icon="lucide:receipt-text" className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="font-medium text-[var(--ink-1)]">统一付款与订单中心</div>
                      <div className="mt-0.5 text-[12.5px] text-[var(--ink-3)]">
                        聚合跨应用 PayGate 订单与退款状态，随时回溯
                      </div>
                    </div>
                  </li>
                </ul>
              </div>

              <div className="w-full min-w-0 lg:border-l lg:border-[var(--border-hairline)] lg:pl-10">
                <Suspense
                  fallback={
                    <div className="flex min-h-[300px] items-center justify-center">
                      <Spinner size="md" />
                    </div>
                  }
                >
                  <LoginForm embedded />
                </Suspense>

                <div className="mt-6 flex items-center justify-between border-t border-[var(--border-hairline)] pt-4 text-[13.5px] text-[var(--ink-2)]">
                  <span>还没有账号？</span>
                  <Link
                    href="/register"
                    className="rounded-full px-3 py-1.5 font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/60"
                  >
                    创建账号
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 管理分类磁贴区：Google Account 克制白底细描边 + 统一淡蓝圆形图标 */}
        <section
          id="account-tiles"
          className="scroll-mt-14 border-y border-[var(--border-hairline)] bg-[var(--bg-surface)] py-16 lg:py-20"
          aria-label="管理你的账号"
        >
          <div className="mx-auto max-w-[1040px] px-5 sm:px-8">
            <div className="max-w-xl">
              <h2 className="text-[clamp(22px,2.6vw,28px)] font-normal leading-[1.3] tracking-normal text-[var(--ink-1)]">
                管理你的账号
              </h2>
              <p className="mt-2 text-[14.5px] leading-[1.6] text-[var(--ink-2)]">
                选择任一项进入登录页，认证完成后将直接前往对应管理页面。
              </p>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {ACCOUNT_TILES.map((tile) => (
                <Link
                  key={tile.key}
                  href={`/login?redirect=${encodeURIComponent(tile.target)}`}
                  className="group flex flex-col justify-between rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 transition-colors duration-150 hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]/55"
                >
                  <div>
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Icon icon={tile.icon} className="h-5 w-5" />
                    </span>
                    <h3 className="mt-4 text-[16px] font-medium text-[var(--ink-1)]">
                      {tile.title}
                    </h3>
                    <p className="mt-1.5 text-[13.5px] leading-[1.6] text-[var(--ink-2)]">
                      {tile.desc}
                    </p>
                  </div>

                  <div className="mt-5 inline-flex items-center gap-1 text-[13px] font-medium text-[var(--accent)]">
                    <span>前往管理</span>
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

        {/* 安全承诺区 */}
        <section
          id="security-promise"
          className="scroll-mt-14 px-5 py-14 sm:px-8 lg:py-16"
          aria-label="安全与隐私承诺"
        >
          <div className="mx-auto max-w-[1040px]">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {SECURITY_COMMITMENTS.map((item) => (
                <div
                  key={item.title}
                  className="rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6"
                >
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                    <Icon icon={item.icon} className="h-5 w-5" />
                  </span>
                  <h3 className="mt-4 text-[15.5px] font-medium leading-snug text-[var(--ink-1)]">
                    {item.title}
                  </h3>
                  <p className="mt-2 text-[13.5px] leading-[1.65] text-[var(--ink-2)]">
                    {item.desc}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 开发者接入区 */}
        <section
          id="labs-dx"
          className="scroll-mt-14 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] py-16 lg:py-20"
          aria-label="开发者协议接入示例"
        >
          <div className="mx-auto grid max-w-[1040px] grid-cols-1 items-start gap-10 px-5 sm:px-8 lg:grid-cols-[0.82fr_1.18fr] lg:gap-12">
            <div className="min-w-0">
              <div className="text-[12px] font-medium text-[var(--accent)]">开发者接入</div>
              <h2 className="mt-2 text-[clamp(22px,2.5vw,28px)] font-normal leading-[1.3] tracking-normal text-[var(--ink-1)]">
                标准 OIDC 与多端协议，快速接入
              </h2>
              <p className="mt-3 text-[14px] leading-[1.7] text-[var(--ink-2)]">
                自托管应用可直接读取发现文档与 JWKS 公钥校验令牌；CLI 设备流与 Agent 委托授权页面按需由应用打开链接直达。
              </p>

              <div className="mt-6 flex flex-wrap items-center gap-4 text-[13.5px] font-medium">
                <a
                  href="/.well-known/openid-configuration"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-4 py-2 text-[var(--accent)] transition hover:opacity-90"
                >
                  <span>OIDC 发现文档</span>
                  <Icon icon="lucide:arrow-up-right" className="h-3.5 w-3.5" />
                </a>
                <a
                  href="/api/docs/ai"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] px-4 py-2 text-[var(--ink-1)] transition hover:bg-[var(--bg-hover)]"
                >
                  <span>AI 接入文档</span>
                  <Icon icon="lucide:arrow-up-right" className="h-3.5 w-3.5" />
                </a>
              </div>
            </div>

            <div className="min-w-0">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <div
                  className="inline-flex flex-wrap gap-0.5 rounded-full bg-[var(--bg-sunken)] p-1"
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
                            ? 'h-8 cursor-pointer rounded-full bg-[var(--bg-active)] px-3.5 text-xs font-medium whitespace-nowrap text-[var(--nav-active-ink)] transition-colors'
                            : 'h-8 cursor-pointer rounded-full px-3.5 text-xs font-medium whitespace-nowrap text-[var(--ink-2)] transition-colors hover:text-[var(--ink-1)]'
                        }
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mb-2 text-xs text-[var(--ink-3)]">{DX_SNIPPETS[dxTab].title}</div>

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

      {/* 简洁三列页脚（移除 /device 与 /agent-delegations 开放入口） */}
      <footer className="border-t border-[var(--border-hairline)] bg-[var(--bg-rail)] py-12 text-[var(--ink-2)]">
        <div className="mx-auto max-w-[1040px] px-5 sm:px-8">
          <div className="grid grid-cols-1 gap-8 sm:grid-cols-3">
            <div>
              <h3 className="text-[13px] font-medium text-[var(--ink-1)]">账号</h3>
              <ul className="mt-3 space-y-2 text-[13px]">
                <li>
                  <Link href="/login" className="transition-colors hover:text-[var(--ink-1)]">
                    登录
                  </Link>
                </li>
                <li>
                  <Link href="/register" className="transition-colors hover:text-[var(--ink-1)]">
                    创建账号
                  </Link>
                </li>
                <li>
                  <Link
                    href="/forgot-password"
                    className="transition-colors hover:text-[var(--ink-1)]"
                  >
                    找回密码
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="text-[13px] font-medium text-[var(--ink-1)]">安全与账单</h3>
              <ul className="mt-3 space-y-2 text-[13px]">
                <li>
                  <Link
                    href={`/login?redirect=${encodeURIComponent('/profile')}`}
                    className="transition-colors hover:text-[var(--ink-1)]"
                  >
                    个人信息与安全
                  </Link>
                </li>
                <li>
                  <Link
                    href={`/login?redirect=${encodeURIComponent('/orders')}`}
                    className="transition-colors hover:text-[var(--ink-1)]"
                  >
                    付款与订单
                  </Link>
                </li>
                <li>
                  <Link
                    href={`/login?redirect=${encodeURIComponent('/sessions')}`}
                    className="transition-colors hover:text-[var(--ink-1)]"
                  >
                    设备与会话
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="text-[13px] font-medium text-[var(--ink-1)]">开发者</h3>
              <ul className="mt-3 space-y-2 text-[13px]">
                <li>
                  <a
                    href="/.well-known/openid-configuration"
                    target="_blank"
                    rel="noreferrer"
                    className="transition-colors hover:text-[var(--ink-1)]"
                  >
                    OIDC 发现文档
                  </a>
                </li>
                <li>
                  <a
                    href="/api/docs/ai"
                    target="_blank"
                    rel="noreferrer"
                    className="transition-colors hover:text-[var(--ink-1)]"
                  >
                    AI 接入文档
                  </a>
                </li>
              </ul>
            </div>
          </div>

          <div className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-5 text-[12px] text-[var(--ink-3)]">
            <span className="tnum">{COPYRIGHT_TEXT}</span>
            <span>基于 OpenID Connect、WebAuthn 与 RFC 8628 构建</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
