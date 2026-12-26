'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import { BrandMark } from '@/components/ui/BrandMark';
import { CodeBlock } from '@/components/ui/CodeBlock';
import Spinner from '@/components/ui/Spinner';
import ThemeToggle from '@/components/ui/ThemeToggle';
import Toast from '@/components/ui/Toast';
import { smoothScrollToY } from '@/lib/usePinScroll';
import { cn } from '@/lib/utils';

type DxTabId = 'oidc' | 'device' | 'agent' | 'miniapp';
type PreviewTabId = 'passkey' | 'security' | 'billing';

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
  {
    q: '接入新应用需要自行维护私钥或用户表吗？',
    a: '不需要。业务应用仅需配置标准 OIDC 发现地址与客户端凭证即可完成 PKCE 登录，RS256 签名私钥始终隔离在认证中心服务端，并通过 JWKS 公钥端点对外验签。',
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

const ENDPOINTS = [
  {
    icon: 'lucide:globe',
    title: 'Web OIDC',
    tag: 'PKCE · S256',
    desc: '浏览器单点登录与静默续期',
  },
  {
    icon: 'lucide:smartphone',
    title: '微信小程序',
    tag: '双向签名',
    desc: '静默建号与主站身份互通',
  },
  {
    icon: 'lucide:terminal',
    title: 'CLI 设备码',
    tag: 'RFC 8628',
    desc: '无浏览器终端按需拉起授权',
  },
  {
    icon: 'lucide:shield-alert',
    title: 'AI Agent 委托',
    tag: '人工批准',
    desc: '高敏操作下发 6 位确认码',
  },
] as const;

const SECURITY_ITEMS = [
  {
    icon: 'lucide:fingerprint',
    title: 'FIDO2 Passkey 通行密钥',
    desc: '私钥保存在本地设备安全芯片',
    badge: '免密认证',
  },
  {
    icon: 'lucide:key-round',
    title: 'TOTP 动态口令与恢复码',
    desc: '兼容主流验证器 App 离线校验',
    badge: '两步验证',
  },
  {
    icon: 'lucide:radar',
    title: '异地与新设备风险识别',
    desc: '异常登录自动提升二次验证等级',
    badge: '策略管控',
  },
] as const;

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

/**
 * 首屏右侧可交互「统一身份演示工作台」切片：
 * 纯前端确定性演示状态，无假实时脉冲或后端心跳伪装。
 */
function IdentityWorkbenchPreview() {
  const [tab, setTab] = useState<PreviewTabId>('passkey');
  const [verified, setVerified] = useState(false);

  return (
    <div className="w-full overflow-hidden rounded-[24px] bg-[var(--bg-surface)] shadow-[var(--shadow-card-float)]">
      {/* 极简窗口顶栏 + 三项真实视图切换 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--portal-band)] px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-1.5" aria-hidden="true">
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--border-default)]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--border-default)]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--border-default)]" />
          </div>
          <span className="font-mono-cn text-[11.5px] text-[var(--ink-3)]">sso.pengyg.top</span>
        </div>

        <div
          role="tablist"
          aria-label="切换身份工作台演示视图"
          className="inline-flex items-center gap-0.5 rounded-full bg-[var(--bg-sunken)] p-1"
        >
          {(
            [
              { id: 'passkey', label: '通行密钥' },
              { id: 'security', label: '安全中枢' },
              { id: 'billing', label: '跨应用账单' },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={cn(
                  'h-7 cursor-pointer rounded-full px-3 text-[12px] whitespace-nowrap transition-all duration-150',
                  active
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--ink-1)] shadow-[var(--shadow-control)]'
                    : 'text-[var(--ink-2)] hover:text-[var(--ink-1)]',
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 内容舞台（定高防止切换跳动，flex 贴齐底栏） */}
      <div className="flex min-h-[324px] flex-col p-5 sm:p-6">
        {tab === 'passkey' && (
          <div className="flex flex-1 flex-col justify-between gap-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--bg-sunken)] text-[14px] font-semibold text-[var(--ink-1)]">
                  AX
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[14.5px] font-semibold text-[var(--ink-1)]">
                    alex@workspace.local
                  </div>
                  <div className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                    标准身份会话 · 演示账户
                  </div>
                </div>
              </div>
              <span className="shrink-0 rounded-full border border-[var(--border-hairline)] bg-[var(--portal-band)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-2)]">
                WebAuthn
              </span>
            </div>

            {!verified ? (
              <div className="space-y-4">
                <div className="rounded-[16px] bg-[var(--portal-band)] p-4">
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="text-[var(--ink-2)]">登录凭据摘要</span>
                    <span className="font-mono-cn text-[var(--ink-3)]">ES256 · 本地安全芯片</span>
                  </div>
                  <div className="mt-2.5 flex items-center gap-2.5 text-[13px] text-[var(--ink-1)]">
                    <Icon
                      icon="lucide:fingerprint"
                      width={18}
                      height={18}
                      className="shrink-0 text-[var(--accent)]"
                    />
                    <span>无需输入密码，点击下方按钮体验 FIDO2 断言验证流程。</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <Link
                    href="/login"
                    className="inline-flex h-10 items-center justify-center rounded-full bg-[var(--ink-btn)] px-4 text-[13px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)]"
                  >
                    前往真实登录
                  </Link>
                  <button
                    type="button"
                    onClick={() => setVerified(true)}
                    className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[var(--contrast-btn)] px-4 text-[13px] font-medium text-[var(--on-contrast-btn)] transition hover:opacity-90 active:scale-[0.98]"
                  >
                    <Icon icon="lucide:fingerprint" width={15} height={15} />
                    <span>体验 Passkey 验证</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3.5">
                <div className="rounded-[16px] border border-[var(--ok)]/25 bg-[var(--ok-soft)] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--ok)]">
                      <Icon icon="lucide:shield-check" width={17} height={17} />
                      <span>FIDO2 断言验证通过</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setVerified(false)}
                      className="cursor-pointer text-[12px] font-medium text-[var(--ink-2)] transition-colors hover:text-[var(--ink-1)]"
                    >
                      重置演示
                    </button>
                  </div>
                  <p className="mt-1.5 text-[12px] text-[var(--ink-2)]">
                    已模拟签发 RS256 ID Token，私钥全程未离开用户设备。
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-2 rounded-[16px] bg-[var(--portal-band)] p-3.5 font-mono-cn text-[12px] sm:grid-cols-2">
                  <div className="flex items-center justify-between gap-2 sm:block">
                    <span className="text-[var(--ink-3)]">iss</span>
                    <div className="truncate font-medium text-[var(--ink-1)]">sso.pengyg.top</div>
                  </div>
                  <div className="flex items-center justify-between gap-2 sm:block">
                    <span className="text-[var(--ink-3)]">alg</span>
                    <div className="font-medium text-[var(--ink-1)]">RS256</div>
                  </div>
                  <div className="flex items-center justify-between gap-2 sm:block">
                    <span className="text-[var(--ink-3)]">sub</span>
                    <div className="tnum truncate font-medium text-[var(--ink-1)]">usr_9f3a…4c21</div>
                  </div>
                  <div className="flex items-center justify-between gap-2 sm:block">
                    <span className="text-[var(--ink-3)]">exp</span>
                    <div className="tnum font-medium text-[var(--ink-1)]">+3600s</div>
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3.5 text-[11.5px] text-[var(--ink-3)]">
              <span>示例界面 · 非真实用户数据</span>
              <span className="font-mono-cn">OAuth 2.0 + OIDC</span>
            </div>
          </div>
        )}

        {tab === 'security' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[14px] font-semibold text-[var(--ink-1)]">安全性与登录选项</div>
                <div className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                  登录后在「安全性与登录」页统一管理
                </div>
              </div>
              <span className="rounded-full bg-[var(--ok-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--ok)]">
                基础项完备
              </span>
            </div>

            <div className="m3-seg-list">
              {[
                { icon: 'lucide:shield-check', label: '两步验证 (TOTP)', value: '已启用' },
                { icon: 'lucide:fingerprint', label: '通行密钥和安全密钥', value: '2 把已绑定' },
                { icon: 'lucide:laptop', label: '活跃设备与会话', value: '3 台设备' },
                { icon: 'lucide:radar', label: '异地登录风险拦截', value: '策略开启' },
              ].map((row) => (
                <div
                  key={row.label}
                  className="m3-seg-item flex items-center justify-between gap-3 bg-[var(--portal-band)] px-4 py-3"
                >
                  <div className="flex min-w-0 items-center gap-2.5 text-[13px] text-[var(--ink-1)]">
                    <Icon
                      icon={row.icon}
                      width={16}
                      height={16}
                      className="shrink-0 text-[var(--accent)]"
                    />
                    <span className="truncate">{row.label}</span>
                  </div>
                  <span className="tnum shrink-0 text-[12px] font-medium text-[var(--ink-2)]">
                    {row.value}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'billing' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3 rounded-[16px] bg-[var(--portal-band)] p-4">
              <div className="min-w-0">
                <div className="truncate text-[13.5px] font-semibold text-[var(--ink-1)]">
                  演示商城 · 专业版订阅月卡
                </div>
                <div className="tnum mt-0.5 font-mono-cn text-[11.5px] text-[var(--ink-3)]">
                  PG261226040720660224
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="tnum text-[18px] font-semibold leading-none text-[var(--ink-1)]">
                  ¥49.00
                </div>
                <span className="mt-1.5 inline-flex rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
                  部分退款
                </span>
              </div>
            </div>

            <div className="space-y-3 pl-1">
              <div className="text-[12px] font-medium text-[var(--ink-3)]">资金事件时间轴</div>
              <ol className="relative space-y-3.5 border-l border-[var(--border-hairline)] pl-4">
                <li className="relative">
                  <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-[var(--border-strong)] ring-4 ring-[var(--bg-surface)]" />
                  <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
                    <span className="font-medium text-[var(--ink-1)]">订单创建</span>
                    <span className="tnum font-mono-cn text-[11px] text-[var(--ink-3)]">12/26 04:07</span>
                  </div>
                  <div className="mt-0.5 text-[12px] text-[var(--ink-2)]">应付金额 ¥49.00 · 网页扫码</div>
                </li>
                <li className="relative">
                  <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-[var(--ok)] ring-4 ring-[var(--bg-surface)]" />
                  <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
                    <span className="font-medium text-[var(--ink-1)]">微信扫码支付成功</span>
                    <span className="tnum font-mono-cn text-[11px] text-[var(--ink-3)]">12/26 04:07</span>
                  </div>
                  <div className="mt-0.5 text-[12px] text-[var(--ink-2)]">PayGate 验签入账完成</div>
                </li>
                <li className="relative">
                  <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-[var(--accent)] ring-4 ring-[var(--bg-surface)]" />
                  <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
                    <span className="font-medium text-[var(--ink-1)]">原路退款 ¥10.00</span>
                    <span className="tnum font-mono-cn text-[11px] text-[var(--ink-3)]">12/26 04:07</span>
                  </div>
                  <div className="mt-0.5 text-[12px] text-[var(--ink-2)]">体验券抵扣 · 已退回原渠道</div>
                </li>
              </ol>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function Home() {
  const { user, loading } = useAuth();
  const [dxTab, setDxTab] = useState<DxTabId>('oidc');
  const [openFaq, setOpenFaq] = useState<number>(0);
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
    smoothScrollToY(el.getBoundingClientRect().top + window.scrollY - 64, 460);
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
    <div className="min-h-[100dvh] overflow-x-clip bg-[var(--portal-bg)] text-[var(--ink-1)]">
      {toastMsg && (
        <Toast
          message={toastMsg.text}
          type={toastMsg.type}
          onClose={() => setToastMsg(null)}
        />
      )}

      {/* 通透单层吸顶导航（h-14） */}
      <header className="sticky top-0 z-40 border-b border-[var(--border-hairline)]/70 bg-[var(--portal-bg)]/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1160px] items-center justify-between gap-4 px-5 sm:px-8">
          <Link
            href="/"
            onClick={(e) => {
              e.preventDefault();
              smoothScrollToY(0, 400);
            }}
            className="inline-flex shrink-0 items-center gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-[var(--ink-1)]"
          >
            <BrandMark
              size={26}
              className="rounded-[8px] !bg-[var(--contrast-btn)] !text-[var(--on-contrast-btn)]"
            />
            <span>SSO 账号中心</span>
          </Link>

          <nav aria-label="主导航" className="hidden items-center gap-6 md:flex">
            {[
              { id: 'demo', label: '产品演示' },
              { id: 'bento', label: '能力矩阵' },
              { id: 'dx', label: '开发者接入' },
              { id: 'faq', label: '常见问题' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => scrollTo(item.id)}
                className="cursor-pointer text-[13px] text-[var(--ink-2)] transition-colors hover:text-[var(--ink-1)]"
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <ThemeToggle buttonClassName="h-8 w-8 text-[var(--ink-2)] hover:bg-[var(--bg-sunken)] hover:text-[var(--ink-1)]" />
            <Link
              href="/register"
              className="hidden px-1 text-[13px] font-medium text-[var(--ink-2)] transition-colors hover:text-[var(--ink-1)] sm:inline-flex"
            >
              创建账号
            </Link>
            <Link
              href="/login"
              className="inline-flex h-8 items-center justify-center rounded-full bg-[var(--ink-btn)] px-4 text-[13px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)] active:scale-[0.98]"
            >
              登录
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* 首屏 Hero：左 45% / 右 55% 非对称「产品即演示」双栏 */}
        <section
          id="demo"
          className="relative overflow-hidden bg-[var(--portal-bg)] px-5 pb-16 pt-12 sm:px-8 sm:pb-24 sm:pt-16 lg:pt-20"
          aria-label="SSO 统一账号产品演示"
        >
          {/* 克制晴蓝雾径向光 + 极浅点阵网格背景 */}
          <div
            className="pointer-events-none absolute inset-0"
            aria-hidden="true"
            style={{
              background:
                'radial-gradient(64% 58% at 74% 30%, color-mix(in srgb, var(--accent) 8%, transparent) 0%, transparent 72%)',
            }}
          />
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.55]"
            aria-hidden="true"
            style={{
              backgroundImage: 'radial-gradient(var(--portal-grid) 1px, transparent 1px)',
              backgroundSize: '24px 24px',
              maskImage: 'radial-gradient(ellipse 80% 72% at 50% 36%, black 35%, transparent 100%)',
              WebkitMaskImage:
                'radial-gradient(ellipse 80% 72% at 50% 36%, black 35%, transparent 100%)',
            }}
          />

          <div className="relative mx-auto grid max-w-[1160px] grid-cols-1 items-center gap-10 lg:grid-cols-[0.88fr_1.12fr] lg:gap-14">
            <div className="min-w-0">
              <div className="inline-flex items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1 font-mono-cn text-[11.5px] text-[var(--ink-2)]">
                OpenID Connect · WebAuthn · OAuth 2.0
              </div>

              <h1 className="mt-6 text-[clamp(32px,3.8vw,48px)] leading-[1.18] tracking-[-0.01em]">
                <span className="block font-semibold text-[var(--ink-1)]">一个统一账号</span>
                <span className="mt-1 block font-medium text-[var(--ink-2)]">
                  通行全部自托管服务
                </span>
              </h1>

              <p className="mt-5 max-w-[46ch] text-[15.5px] leading-[1.72] text-[var(--ink-2)]">
                集中管理登录凭证、硬件通行密钥、两步验证与跨应用消费账单，一次认证即可安全漫游所有自研与开源服务。
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link
                  href="/login"
                  className="inline-flex h-11 items-center justify-center rounded-full bg-[var(--ink-btn)] px-6 text-[14.5px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)] active:scale-[0.98]"
                >
                  登录账号
                </Link>
                <Link
                  href="/register"
                  className="inline-flex h-11 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-6 text-[14.5px] font-medium text-[var(--ink-1)] transition hover:bg-[var(--bg-sunken)] active:scale-[0.98]"
                >
                  创建账号
                </Link>
              </div>

              <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--border-hairline)] pt-5 text-[12.5px] text-[var(--ink-3)]">
                <span>RS256 非对称签名</span>
                <span aria-hidden="true">·</span>
                <span>Passkey 无密码认证</span>
                <span aria-hidden="true">·</span>
                <span>PayGate 账单直连</span>
              </div>
            </div>

            <div className="min-w-0">
              <IdentityWorkbenchPreview />
            </div>
          </div>
        </section>

        {/* 第 2 幕：非对称 12 列精工 Bento 能力矩阵 */}
        <section
          id="bento"
          className="scroll-mt-14 border-y border-[var(--border-hairline)]/70 bg-[var(--portal-band)] px-5 py-16 sm:px-8 lg:py-22"
          aria-label="核心身份与集成能力"
        >
          <div className="mx-auto max-w-[1160px]">
            <div className="max-w-2xl">
              <div className="text-[12px] font-medium text-[var(--accent)]">能力矩阵</div>
              <h2 className="mt-2 text-[clamp(24px,2.8vw,34px)] font-semibold leading-[1.24] tracking-[-0.01em] text-[var(--ink-1)]">
                围绕身份与资金，收敛为一套底座
              </h2>
              <p className="mt-3 text-[15px] leading-[1.7] text-[var(--ink-2)]">
                无需在每个应用里重复实现登录态、双因素校验、异常风控或账单查询接口。
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 gap-5 lg:grid-cols-12">
              {/* 卡 1：多端安全漫游 */}
              <article className="flex flex-col justify-between gap-6 rounded-[22px] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-card-crisp)] sm:p-8 lg:col-span-7">
                <div className="max-w-lg">
                  <h3 className="text-[20px] font-semibold leading-[1.3] text-[var(--ink-1)]">
                    一次认证，多端安全漫游
                  </h3>
                  <p className="mt-2 text-[14px] leading-[1.7] text-[var(--ink-2)]">
                    覆盖浏览器、微信小程序、无界面终端与自动化 Agent，全部遵循标准授权流并在用户确认后签发短期令牌。
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {ENDPOINTS.map((ep) => (
                    <div
                      key={ep.title}
                      className="rounded-[14px] border border-[var(--border-hairline)] bg-[var(--portal-band)] p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] bg-[var(--bg-surface)] text-[var(--accent)] shadow-[var(--shadow-control)]">
                          <Icon icon={ep.icon} width={16} height={16} />
                        </span>
                        <span className="font-mono-cn text-[11px] text-[var(--ink-3)]">
                          {ep.tag}
                        </span>
                      </div>
                      <div className="mt-3 text-[14px] font-semibold text-[var(--ink-1)]">
                        {ep.title}
                      </div>
                      <div className="mt-1 text-[12.5px] text-[var(--ink-2)]">{ep.desc}</div>
                    </div>
                  ))}
                </div>
              </article>

              {/* 卡 2：硬件通行密钥与风控防线 */}
              <article className="flex flex-col justify-between gap-5 rounded-[22px] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-card-crisp)] sm:p-8 lg:col-span-5">
                <div>
                  <h3 className="text-[20px] font-semibold leading-[1.3] text-[var(--ink-1)]">
                    硬件通行密钥与风控防线
                  </h3>
                  <p className="mt-2 text-[14px] leading-[1.7] text-[var(--ink-2)]">
                    以本地安全芯片私钥替代脆弱口令，配合细粒度两步验证与设备会话撤销能力。
                  </p>
                </div>

                <div className="m3-seg-list">
                  {SECURITY_ITEMS.map((item) => (
                    <div
                      key={item.title}
                      className="m3-seg-item flex items-center justify-between gap-3 bg-[var(--portal-band)] px-4 py-3.5"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Icon
                          icon={item.icon}
                          width={17}
                          height={17}
                          className="shrink-0 text-[var(--accent)]"
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium text-[var(--ink-1)]">
                            {item.title}
                          </div>
                          <div className="truncate text-[11.5px] text-[var(--ink-3)]">
                            {item.desc}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 rounded-full bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-2)] shadow-[var(--shadow-control)]">
                        {item.badge}
                      </span>
                    </div>
                  ))}
                </div>
              </article>

              {/* 卡 3：账单与退款全程可追溯 */}
              <article className="flex flex-col justify-between gap-5 rounded-[22px] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-card-crisp)] sm:p-8 lg:col-span-5">
                <div>
                  <h3 className="text-[20px] font-semibold leading-[1.3] text-[var(--ink-1)]">
                    账单与退款全程可追溯
                  </h3>
                  <p className="mt-2 text-[14px] leading-[1.7] text-[var(--ink-2)]">
                    通过 OIDC sub 主键直连 PayGate 网关签名查询，跨应用订单状态、渠道交易单号与退款轨迹一目了然。
                  </p>
                </div>

                <ol className="relative space-y-3 border-l border-[var(--border-hairline)] pl-4">
                  {[
                    { dot: 'bg-[var(--border-strong)]', title: '订单创建', detail: '绑定 buyer_sub 与应付金额' },
                    { dot: 'bg-[var(--ok)]', title: '验签入账', detail: '记录支付渠道与外部交易号' },
                    { dot: 'bg-[var(--accent)]', title: '退款追踪', detail: '展示部分或全额退款进度' },
                  ].map((node) => (
                    <li key={node.title} className="relative">
                      <span
                        className={cn(
                          'absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-[var(--bg-surface)]',
                          node.dot,
                        )}
                      />
                      <div className="text-[13px] font-medium text-[var(--ink-1)]">{node.title}</div>
                      <div className="text-[12px] text-[var(--ink-3)]">{node.detail}</div>
                    </li>
                  ))}
                </ol>

                <div>
                  <Link
                    href="/login?redirect=%2Forders"
                    className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--accent)] transition-opacity hover:opacity-80"
                  >
                    <span>登录查看我的订单</span>
                    <Icon icon="lucide:arrow-right" width={14} height={14} />
                  </Link>
                </div>
              </article>

              {/* 卡 4：标准协议，即刻集成 */}
              <article
                id="dx"
                className="flex min-w-0 scroll-mt-20 flex-col justify-between gap-5 rounded-[22px] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-card-crisp)] sm:p-8 lg:col-span-7"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h3 className="text-[20px] font-semibold leading-[1.3] text-[var(--ink-1)]">
                      标准协议，即刻集成
                    </h3>
                    <p className="mt-1.5 text-[14px] leading-[1.65] text-[var(--ink-2)]">
                      标准发现端点与多语言示例开箱即用，支持一键复制接入片段。
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-[12.5px] font-medium">
                    <a
                      href="/.well-known/openid-configuration"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[var(--ink-2)] transition-colors hover:text-[var(--accent)]"
                    >
                      <span>OIDC 发现</span>
                      <Icon icon="lucide:arrow-up-right" width={13} height={13} />
                    </a>
                    <a
                      href="/api/docs/ai"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[var(--ink-2)] transition-colors hover:text-[var(--accent)]"
                    >
                      <span>AI 文档</span>
                      <Icon icon="lucide:arrow-up-right" width={13} height={13} />
                    </a>
                  </div>
                </div>

                <div className="min-w-0">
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
                          className={cn(
                            'h-7 cursor-pointer rounded-full px-3 text-[12px] whitespace-nowrap transition-colors',
                            active
                              ? 'bg-[var(--bg-surface)] font-medium text-[var(--ink-1)] shadow-[var(--shadow-control)]'
                              : 'text-[var(--ink-2)] hover:text-[var(--ink-1)]',
                          )}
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
              </article>
            </div>
          </div>
        </section>

        {/* 第 3 幕：双栏克制手风琴 FAQ */}
        <section
          id="faq"
          className="scroll-mt-14 bg-[var(--portal-bg)] px-5 py-16 sm:px-8 lg:py-22"
          aria-label="常见问题解答"
        >
          <div className="mx-auto grid max-w-[1160px] grid-cols-1 gap-10 lg:grid-cols-[0.72fr_1.28fr] lg:gap-16">
            <div className="lg:sticky lg:top-20 lg:self-start">
              <div className="text-[12px] font-medium text-[var(--accent)]">常见问题</div>
              <h2 className="mt-2 text-[clamp(24px,2.8vw,32px)] font-semibold leading-[1.24] tracking-[-0.01em] text-[var(--ink-1)]">
                关于统一账号的说明
              </h2>
              <p className="mt-3 max-w-[36ch] text-[14.5px] leading-[1.7] text-[var(--ink-2)]">
                找不到需要的信息？登录账号中心查看安全设置，或直接查阅公开协议文档。
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <Link
                  href="/login"
                  className="inline-flex h-9 items-center justify-center rounded-full bg-[var(--ink-btn)] px-5 text-[13px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)]"
                >
                  登录账号
                </Link>
                <a
                  href="/api/docs/ai"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-9 items-center justify-center gap-1 rounded-full border border-[var(--border-default)] px-4 text-[13px] font-medium text-[var(--ink-1)] transition hover:bg-[var(--bg-sunken)]"
                >
                  <span>查阅接入文档</span>
                  <Icon icon="lucide:arrow-up-right" width={13} height={13} />
                </a>
              </div>
            </div>

            <div className="divide-y divide-[var(--border-hairline)] border-y border-[var(--border-hairline)]">
              {FAQS.map((item, idx) => {
                const expanded = openFaq === idx;
                return (
                  <div key={item.q}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => setOpenFaq(expanded ? -1 : idx)}
                      className="flex w-full cursor-pointer items-center justify-between gap-4 py-5 text-left text-[15.5px] font-medium text-[var(--ink-1)] transition-colors hover:text-[var(--accent)]"
                    >
                      <span>{item.q}</span>
                      <Icon
                        icon="lucide:chevron-down"
                        width={17}
                        height={17}
                        className={cn(
                          'shrink-0 text-[var(--ink-3)] transition-transform duration-200',
                          expanded && 'rotate-180 text-[var(--accent)]',
                        )}
                      />
                    </button>
                    <div
                      className={cn(
                        'grid transition-[grid-template-rows,opacity] duration-200 ease-out',
                        expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
                      )}
                      aria-hidden={!expanded}
                    >
                      <div className="overflow-hidden">
                        <p className="pb-5 pr-8 text-[14px] leading-[1.75] text-[var(--ink-2)]">
                          {item.a}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {/* 极简页脚（零 /device 与 /agent-delegations 开放入口） */}
      <footer className="border-t border-[var(--border-hairline)]/70 bg-[var(--portal-band)] px-5 py-7 text-[12px] text-[var(--ink-3)] sm:px-8">
        <div className="mx-auto flex max-w-[1160px] flex-wrap items-center justify-between gap-4">
          <span className="tnum">
            {COPYRIGHT_TEXT} · 基于 OpenID Connect、WebAuthn 与 RFC 8628 构建
          </span>
          <div className="flex flex-wrap items-center gap-5">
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
      </footer>
    </div>
  );
}
