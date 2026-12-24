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
import { LabsTopbar } from '@/components/labs/LabsTopbar';
import { GoogleMark } from '@/components/icons/BrandMarks';

type DxTabId = 'oidc' | 'device' | 'miniapp';

const SSO_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || 'https://sso.example.com').replace(
  /\/$/,
  '',
);

const AUTH_FLOW_STEPS = [
  {
    n: '01',
    title: '统一登录',
    desc: '通过密码、验证码、Passkey 或第三方渠道在单点入口完成身份识别。',
  },
  {
    n: '02',
    title: '二次校验',
    desc: '按策略触发通行密钥或 TOTP 动态码核验，抵御钓鱼与凭证撞库。',
  },
  {
    n: '03',
    title: '授权确认',
    desc: '基于 OAuth 2.0 + PKCE (S256) 签发短时授权码与 RS256 签名令牌。',
  },
  {
    n: '04',
    title: '单点登出与审计',
    desc: '完整留痕 IP 归属与设备变化，支持任意终端会话实时撤销强退。',
  },
] as const;

const CAPABILITY_ROWS = [
  {
    key: 'oidc-pkce',
    icon: 'lucide:globe',
    title: 'OIDC + PKCE (S256)',
    desc: '提供标准发现端点与 JWKS 公钥自动轮换，严格校验精确回调 URI 与挑战码。',
  },
  {
    key: 'device-flow',
    icon: 'lucide:terminal',
    title: 'RFC 8628 设备码',
    desc: '命令行与无屏终端发起短码授权，用户在浏览器 /device 完成人工确认后换取令牌。',
  },
  {
    key: 'miniapp-sdk',
    icon: 'lucide:smartphone',
    title: '微信小程序 SDK',
    desc: '零外部依赖的纯 JS/TS 小程序接入包，支持静默建号与 HMAC-SHA256 双向加签。',
  },
  {
    key: 'passkey',
    icon: 'lucide:fingerprint',
    title: 'Passkey 通行密钥',
    desc: '支持 Touch ID、Windows Hello 与硬件安全钥匙，生物特征仅留存设备本地。',
  },
  {
    key: 'totp',
    icon: 'lucide:shield-check',
    title: 'TOTP 双重验证',
    desc: '符合 RFC 6238 标准的动态验证器绑定，并提供一次性恢复码离线兜底。',
  },
  {
    key: 'agent-delegate',
    icon: 'lucide:bot',
    title: 'Agent 委托审批',
    desc: '智能体请求敏感操作时生成 180 秒短时确认单，经本人批准后单次领取即销毁。',
  },
  {
    key: 'session-revoke',
    icon: 'lucide:log-out',
    title: '全设备会话强退',
    desc: '按应用与终端展示活跃会话列表，支持单设备下线或一键踢出其他全部设备。',
  },
  {
    key: 'audit-log',
    icon: 'lucide:scroll-text',
    title: '全链路安全审计',
    desc: '只增不删记录登录、授权、轮换与拒绝动作，内置 ip2region 离线归属地解析。',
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

/**
 * 静态登录与授权确认双卡叠放切片（不旋转、无动画，仅作界面示意）。
 */
function AuthCardsPreview() {
  return (
    <div className="w-full min-w-0" aria-hidden="true">
      <div className="mb-2.5 flex items-center justify-end">
        <span className="inline-flex items-center rounded-full border border-white/15 bg-white/8 px-2.5 py-0.5 font-mono-cn text-[11px] text-white/75">
          界面示例
        </span>
      </div>

      <div className="relative sm:pb-8 sm:pt-14">
        {/* 后卡：授权确认（桌面偏右上，移动端隐藏） */}
        <div className="absolute right-0 top-0 hidden w-[300px] rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 text-[var(--ink-1)] shadow-[0_20px_50px_rgb(0_0_0/0.35)] sm:block">
          <div className="text-[11px] font-medium text-[var(--ink-3)]">OAuth 2.0 · 授权确认</div>
          <div className="mt-1 text-[14px] font-semibold leading-snug text-[var(--ink-1)]">
            运维平台 请求访问你的账号
          </div>

          <ul className="mt-4 space-y-2 border-t border-[var(--border-hairline)] pt-3.5 text-[12px] text-[var(--ink-2)]">
            {[
              { code: 'openid', label: '身份标识' },
              { code: 'profile', label: '基本资料' },
              { code: 'email', label: '邮箱地址' },
            ].map((scope) => (
              <li key={scope.code} className="flex items-center gap-2">
                <Icon
                  icon="lucide:check"
                  className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]"
                />
                <span className="font-mono-cn text-[11.5px] font-medium text-[var(--ink-1)]">
                  {scope.code}
                </span>
                <span className="text-[var(--ink-3)]">{scope.label}</span>
              </li>
            ))}
          </ul>

          <div className="mt-4 grid grid-cols-2 gap-2 text-center text-[12px] font-medium">
            <div className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-1.5 text-[var(--ink-1)]">
              拒绝
            </div>
            <div className="rounded-full bg-[var(--ink-btn)] py-1.5 text-[var(--on-ink-btn)]">
              允许
            </div>
          </div>
        </div>

        {/* 前卡：登录卡片（偏左下） */}
        <div className="relative z-10 w-full rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 text-[var(--ink-1)] shadow-[0_24px_60px_rgb(0_0_0/0.45)] sm:max-w-[348px] sm:p-6">
          <div className="flex items-center gap-2.5">
            <BrandMark size={26} />
            <span className="text-[15px] font-semibold tracking-tight text-[var(--ink-1)]">
              登录 SSO 账号中心
            </span>
          </div>

          {/* 静态三段页签 */}
          <div className="mt-5 grid grid-cols-3 rounded-full bg-[var(--bg-sunken)] p-0.5 text-center text-[12px] font-medium">
            <span className="rounded-full py-1.5 text-[var(--ink-3)]">密码</span>
            <span className="rounded-full py-1.5 text-[var(--ink-3)]">验证码</span>
            <span className="rounded-full bg-[var(--bg-surface)] py-1.5 text-[var(--ink-1)] shadow-[var(--shadow-control)]">
              通行密钥
            </span>
          </div>

          {/* 静态账号框 */}
          <div className="mt-4 flex h-10 items-center rounded-[var(--rad-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 text-[13px] text-[var(--ink-1)]">
            admin@company.com
          </div>

          {/* 静态主按钮 */}
          <div className="mt-3.5 flex h-10 items-center justify-center gap-2 rounded-full bg-[var(--ink-btn)] text-[13px] font-medium text-[var(--on-ink-btn)]">
            <Icon icon="lucide:fingerprint" className="h-4 w-4" />
            <span>使用通行密钥登录</span>
          </div>

          {/* 分隔线 */}
          <div className="my-4 flex items-center gap-3 text-[11px] text-[var(--ink-3)]">
            <span className="h-px flex-1 bg-[var(--border-hairline)]" />
            <span>或使用</span>
            <span className="h-px flex-1 bg-[var(--border-hairline)]" />
          </div>

          {/* 静态社交图标行 */}
          <div className="grid grid-cols-3 gap-2">
            <div className="flex h-9 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--brand-github)]">
              <Icon icon="simple-icons:github" className="h-4 w-4" />
            </div>
            <div className="flex h-9 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
              <GoogleMark size={16} />
            </div>
            <div
              className="flex h-9 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
              style={{ color: 'var(--brand-wechat)' }}
            >
              <Icon icon="simple-icons:wechat" className="h-4 w-4" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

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
        brand={
          <>
            <BrandMark size={24} className="ring-1 ring-white/15" />
            <span>SSO 账号中心</span>
          </>
        }
        nav={[
          { label: '认证链路', targetId: 'labs-flow' },
          { label: '核心能力', targetId: 'labs-capabilities' },
          { label: '协议接入', targetId: 'labs-dx' },
          { label: '设备码验证', href: '/device' },
        ]}
        actions={({ overHero, iconBtnClass }) => (
          <>
            <ThemeToggle buttonClassName={iconBtnClass} />
            <Link
              href="/register"
              className={
                overHero
                  ? 'hidden h-9 items-center rounded-full px-3.5 text-[13px] font-medium text-white/80 transition hover:bg-white/10 hover:text-white sm:inline-flex'
                  : 'hidden h-9 items-center rounded-full px-3.5 text-[13px] font-medium text-[var(--labs-text)] opacity-80 transition hover:bg-black/6 hover:opacity-100 dark:hover:bg-white/10 sm:inline-flex'
              }
            >
              创建账号
            </Link>
            <Link
              href="/login"
              className={
                overHero
                  ? 'hidden h-9 items-center gap-1.5 rounded-full bg-white px-4 text-[13px] font-medium text-[#060f0b] transition hover:bg-white/90 sm:inline-flex'
                  : 'hidden h-9 items-center gap-1.5 rounded-full bg-[var(--labs-pill-active-bg)] px-4 text-[13px] font-medium text-[var(--labs-pill-active-text)] transition hover:opacity-88 sm:inline-flex'
              }
            >
              <span>进入账号中心</span>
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
              <span>进入账号中心</span>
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
        {/* 首屏：墨绿舞台 + 登录与授权确认双卡切片 */}
        <section
          id="stage-hero"
          className="relative overflow-hidden pb-20 pt-28 text-white lg:pb-24 lg:pt-32"
          style={{
            background:
              'radial-gradient(70% 65% at 70% 40%, #114d39 0%, #0a1d16 55%, #060f0b 100%)',
          }}
          aria-label="SSO 统一身份认证中心概览"
        >
          <div
            className="labs-stage-dots pointer-events-none absolute inset-0 opacity-40"
            aria-hidden="true"
          />

          <div className="relative z-10 mx-auto grid max-w-7xl items-center gap-12 px-5 sm:px-8 lg:grid-cols-[1.05fr_0.95fr]">
            <div className="min-w-0">
              <span className="inline-flex items-center rounded-full border border-white/18 bg-white/8 px-3 py-1 font-mono-cn text-[11px] font-medium tracking-wide text-[#48f08b]">
                统一身份认证中心
              </span>

              <h1 className="mt-5 text-[clamp(2.1rem,4.2vw,3.5rem)] font-semibold leading-[1.15] tracking-[-0.01em] text-white">
                一个可验证的身份中枢，连接全部私有服务
              </h1>

              <p className="mt-5 max-w-[46ch] text-[15px] leading-[1.75] text-white/75 sm:text-[16px]">
                将 Git 仓库、知识库、云存储与 AI 智能体收敛至同一套身份与会话体系，用标准协议替代分散密码。
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link
                  href="/login"
                  className="inline-flex h-11 items-center gap-2 rounded-full bg-white px-6 text-sm font-medium text-[#060f0b] transition hover:bg-white/90"
                >
                  <span>进入账号中心</span>
                  <Icon icon="lucide:arrow-right" className="h-4 w-4" />
                </Link>
                <Link
                  href="/register"
                  className="inline-flex h-11 items-center gap-2 rounded-full border border-white/25 bg-white/8 px-6 text-sm font-medium text-white transition hover:bg-white/16"
                >
                  <span>创建账号</span>
                  <Icon icon="lucide:user-plus" className="h-4 w-4" />
                </Link>
              </div>

              <p className="mt-7 font-mono-cn text-[11.5px] text-white/60">
                OIDC + PKCE · WebAuthn 通行密钥 · RFC 8628 设备码
              </p>
            </div>

            <AuthCardsPreview />
          </div>
        </section>

        {/* 认证链路：横向 4 步时间线（移动端竖排） */}
        <section
          id="labs-flow"
          className="scroll-mt-14 py-20 lg:py-24"
          aria-label="一次登录的完整链路"
        >
          <div className="mx-auto max-w-7xl px-5 sm:px-8">
            <div className="max-w-2xl">
              <span
                className="font-mono-cn text-[11px] font-medium uppercase tracking-[0.08em]"
                style={{ color: 'var(--labs-accent)' }}
              >
                认证链路
              </span>
              <h2
                className="mt-2.5 text-[clamp(1.75rem,3vw,2.45rem)] font-semibold leading-[1.2] tracking-[-0.01em]"
                style={{ color: 'var(--labs-text)' }}
              >
                一次登录的完整链路
              </h2>
              <p
                className="mt-2.5 text-[14.5px] leading-[1.7]"
                style={{ color: 'var(--labs-muted)' }}
              >
                从身份核验、二次校验到令牌签发与单点登出，每一步均可验证、可审计、可随时撤销。
              </p>
            </div>

            <ol className="mt-12 grid gap-8 lg:grid-cols-4 lg:gap-6">
              {AUTH_FLOW_STEPS.map((step, idx) => (
                <li key={step.n} className="relative flex flex-col">
                  {/* 步骤间 hairline 连接线 */}
                  {idx < AUTH_FLOW_STEPS.length - 1 && (
                    <span
                      aria-hidden="true"
                      className="absolute left-4 top-9 bottom-[-1.75rem] w-px lg:bottom-auto lg:left-9 lg:right-[-1.25rem] lg:top-4 lg:h-px lg:w-auto"
                      style={{ backgroundColor: 'var(--labs-border)' }}
                    />
                  )}
                  <div className="relative z-10 flex items-start gap-4 lg:flex-col lg:gap-4">
                    <span
                      className="tnum inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border font-mono-cn text-xs font-semibold"
                      style={{
                        borderColor: 'var(--labs-border)',
                        backgroundColor: 'var(--labs-surface)',
                        color: 'var(--labs-text)',
                      }}
                    >
                      {step.n}
                    </span>
                    <div className="min-w-0">
                      <h3
                        className="text-[16px] font-semibold"
                        style={{ color: 'var(--labs-text)' }}
                      >
                        {step.title}
                      </h3>
                      <p
                        className="mt-1.5 text-[13.5px] leading-[1.7]"
                        style={{ color: 'var(--labs-muted)' }}
                      >
                        {step.desc}
                      </p>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* 核心能力：单张大卡片内的双列 hairline 列表 */}
        <section
          id="labs-capabilities"
          className="scroll-mt-14 border-t py-20 lg:py-24"
          style={{ borderColor: 'var(--labs-border)' }}
          aria-label="核心身份能力"
        >
          <div className="mx-auto max-w-7xl px-5 sm:px-8">
            <div className="max-w-2xl">
              <span
                className="font-mono-cn text-[11px] font-medium uppercase tracking-[0.08em]"
                style={{ color: 'var(--labs-accent)' }}
              >
                核心能力
              </span>
              <h2
                className="mt-2.5 text-[clamp(1.75rem,3vw,2.45rem)] font-semibold leading-[1.2] tracking-[-0.01em]"
                style={{ color: 'var(--labs-text)' }}
              >
                覆盖协议、无密验证与审计的 8 项基础能力
              </h2>
            </div>

            <div
              className="mt-10 overflow-hidden rounded-[24px] border"
              style={{
                borderColor: 'var(--labs-border)',
                backgroundColor: 'var(--labs-surface)',
              }}
            >
              <div
                className="grid gap-px md:grid-cols-2"
                style={{ backgroundColor: 'var(--labs-border)' }}
              >
                {CAPABILITY_ROWS.map((row) => (
                  <div
                    key={row.key}
                    className="flex items-start gap-4 p-6"
                    style={{ backgroundColor: 'var(--labs-surface)' }}
                  >
                    <div
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
                      style={{
                        backgroundColor: 'var(--labs-surface-soft)',
                        color: 'var(--labs-text)',
                      }}
                    >
                      <Icon icon={row.icon} className="h-[18px] w-[18px]" />
                    </div>
                    <div className="min-w-0">
                      <h3
                        className="text-[15px] font-semibold"
                        style={{ color: 'var(--labs-text)' }}
                      >
                        {row.title}
                      </h3>
                      <p
                        className="mt-1 text-[13.5px] leading-[1.7]"
                        style={{ color: 'var(--labs-muted)' }}
                      >
                        {row.desc}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* 开发者接入 DX 区 */}
        <section
          id="labs-dx"
          className="scroll-mt-14 border-t py-20 lg:py-24"
          style={{ borderColor: 'var(--labs-border)' }}
          aria-label="开发者协议接入示例"
        >
          <div className="mx-auto grid max-w-7xl items-center gap-10 px-5 sm:px-8 lg:grid-cols-[0.88fr_1.12fr] lg:gap-14">
            <div className="min-w-0">
              <span
                className="font-mono-cn text-[11px] font-medium uppercase tracking-[0.08em]"
                style={{ color: 'var(--labs-accent)' }}
              >
                标准协议接入 · QUICK START
              </span>
              <h2
                className="mt-3 text-[clamp(1.75rem,3vw,2.6rem)] font-semibold leading-[1.2] tracking-[-0.01em]"
                style={{ color: 'var(--labs-text)' }}
              >
                标准 OIDC 与多端 SDK，分钟级完成服务接入
              </h2>
              <p
                className="mt-3 text-sm leading-[1.7] sm:text-[15px]"
                style={{ color: 'var(--labs-muted)' }}
              >
                无需针对不同后端语言重复造轮子。自托管服务可直接读取标准发现文档与 JWKS 公钥完成校验，命令行与微信小程序亦可按规范接入设备流与双向加签 SDK。
              </p>

              <ol className="mt-7 space-y-4">
                {[
                  {
                    n: '01',
                    title: '在管理台登记应用',
                    desc: '配置精确回调 URI、授权作用域与客户端凭证轮换策略。',
                  },
                  {
                    n: '02',
                    title: '读取发现文档发起授权',
                    desc: '支持 Auth Code + PKCE (S256) 与 RFC 8628 设备码登录流。',
                  },
                  {
                    n: '03',
                    title: '验签换票并纳入审计',
                    desc: '基于 JWKS 公钥核验 ID Token，所有会话支持单点强退与审计追溯。',
                  },
                ].map((step) => (
                  <li
                    key={step.n}
                    style={{
                      borderColor: 'var(--labs-border)',
                      backgroundColor: 'var(--labs-surface)',
                    }}
                    className="flex items-start gap-3.5 rounded-[20px] border p-4"
                  >
                    <span
                      className="tnum inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full font-mono-cn text-xs font-semibold"
                      style={{
                        backgroundColor: 'var(--labs-surface-soft)',
                        color: 'var(--labs-text)',
                      }}
                    >
                      {step.n}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold" style={{ color: 'var(--labs-text)' }}>
                        {step.title}
                      </div>
                      <p
                        className="mt-0.5 text-[13px] leading-relaxed"
                        style={{ color: 'var(--labs-muted)' }}
                      >
                        {step.desc}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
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
                <Link
                  href="/login"
                  style={{ color: 'var(--labs-accent)' }}
                  className="inline-flex items-center gap-1 text-xs font-medium hover:opacity-80"
                >
                  <span>进入控制台管理应用</span>
                  <Icon icon="lucide:arrow-right" className="h-3.5 w-3.5" />
                </Link>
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

        {/* 收尾：暖米白底居中标题与双按钮（与 Pay 深色条区分） */}
        <section
          className="border-t py-20 lg:py-24"
          style={{ borderColor: 'var(--labs-border)' }}
          aria-label="开始使用 SSO 账号中心"
        >
          <div className="mx-auto max-w-3xl px-5 text-center sm:px-8">
            <h2
              className="text-[clamp(1.75rem,3.4vw,2.6rem)] font-semibold leading-[1.2] tracking-[-0.01em]"
              style={{ color: 'var(--labs-text)' }}
            >
              准备好管理你的统一账号了吗？
            </h2>
            <p
              className="mx-auto mt-3.5 max-w-[46ch] text-[14.5px] leading-[1.7]"
              style={{ color: 'var(--labs-muted)' }}
            >
              登录账号中心配置通行密钥、审阅活跃设备与已授权应用，让全部自托管服务共用同一套安全信任根。
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                href="/login"
                className="inline-flex h-11 items-center gap-2 rounded-full bg-[var(--ink-btn)] px-6 text-sm font-medium text-[var(--on-ink-btn)] transition hover:opacity-85"
              >
                <span>进入账号中心</span>
                <Icon icon="lucide:arrow-right" className="h-4 w-4" />
              </Link>
              <Link
                href="/register"
                style={{
                  borderColor: 'var(--labs-border)',
                  backgroundColor: 'var(--labs-surface)',
                  color: 'var(--labs-text)',
                }}
                className="inline-flex h-11 items-center gap-2 rounded-full border px-6 text-sm font-medium transition hover:opacity-85"
              >
                <span>创建账号</span>
              </Link>
            </div>
          </div>
        </section>
      </main>

      {/* 紧凑单行页脚 */}
      <footer
        className="border-t py-7"
        style={{ borderColor: 'var(--labs-border)', color: 'var(--labs-muted)' }}
      >
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 text-xs sm:px-8">
          <div className="flex flex-wrap items-center gap-2.5">
            <BrandMark size={20} />
            <span className="font-semibold" style={{ color: 'var(--labs-text)' }}>
              SSO 账号中心
            </span>
            <span aria-hidden="true" className="opacity-40">
              ·
            </span>
            <span>统一身份认证与标准 OIDC / Passkey / 委托审计中枢</span>
          </div>

          <div className="flex flex-wrap items-center gap-5">
            <Link
              href="/login"
              className="transition-opacity hover:opacity-75"
              style={{ color: 'var(--labs-text)' }}
            >
              账号登录
            </Link>
            <Link
              href="/register"
              className="transition-opacity hover:opacity-75"
              style={{ color: 'var(--labs-text)' }}
            >
              创建账号
            </Link>
            <Link
              href="/device"
              className="transition-opacity hover:opacity-75"
              style={{ color: 'var(--labs-text)' }}
            >
              设备码验证
            </Link>
            <Link
              href="/agent-delegations"
              className="transition-opacity hover:opacity-75"
              style={{ color: 'var(--labs-text)' }}
            >
              Agent 委托
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
