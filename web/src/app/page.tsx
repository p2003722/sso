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
import {
  LabsHero,
  PlayableHeroCard,
  type LabsHeroSlide,
  type LabsMotionState,
} from '@/components/labs/LabsHero';
import { LabsManifesto, type LabsManifestoSegment } from '@/components/labs/LabsManifesto';
import {
  LabsShowcase,
  type LabsShowcaseCard,
  type LabsShowcaseCategory,
} from '@/components/labs/LabsShowcase';
import { LiquidPill } from '@/components/labs/LiquidPill';
import { LabsFooter } from '@/components/labs/LabsFooter';

type CategoryId = 'all' | 'billing' | 'develop' | 'explore';
type DxTabId = 'oidc' | 'device' | 'miniapp';

const SSO_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || 'https://sso.example.com').replace(/\/$/, '');

const HERO_SLIDES: readonly LabsHeroSlide[] = [
  {
    id: 'auth',
    eyebrow: 'SCENE 01 · 集中式认证',
    title: '一个可验证的身份中枢，连接全部私有服务',
    subtitle:
      '将 Git 仓库、知识库、云存储与 AI 智能体收敛至同一套身份与会话体系，用标准协议替代分散密码。',
    bg: 'radial-gradient(68% 62% at 50% 44%, #163a68 0%, #091321 58%, #060a11 100%)',
    accent: '#5e9bff',
    icon: 'lucide:shield-check',
    primaryLabel: '进入账号中心',
    primaryHref: '/login',
    secondaryLabel: '浏览核心能力',
    secondaryTargetId: 'labs-showcase',
  },
  {
    id: 'oidc',
    eyebrow: 'SCENE 02 · OIDC 与 OAuth 2.0',
    title: '标准发现端点与 PKCE，分钟级接入多端应用',
    subtitle:
      '自托管服务可直接读取标准发现文档与 JWKS 公钥完成校验，命令行与小程序亦可按规范接入设备流。',
    bg: 'radial-gradient(68% 62% at 50% 44%, #114d39 0%, #091d17 58%, #06100d 100%)',
    accent: '#48f08b',
    icon: 'lucide:globe',
    primaryLabel: '查看接入示例',
    primaryTargetId: 'labs-dx',
    secondaryLabel: '创建账号',
    secondaryHref: '/register',
    secondaryIcon: 'lucide:user-plus',
  },
  {
    id: 'passkey',
    eyebrow: 'SCENE 03 · Passkey 与风控',
    title: '硬件通行密钥与动态核验，告别弱口令风险',
    subtitle:
      '支持 WebAuthn / FIDO2 本地生物识别、TOTP 验证器与多渠道社交绑定，生物特征永不离开您的设备。',
    bg: 'radial-gradient(68% 62% at 50% 44%, #521f5e 0%, #1c0e24 58%, #0b0610 100%)',
    accent: '#ffbdf9',
    icon: 'lucide:key-round',
    primaryLabel: '立即启用无密',
    primaryHref: '/login',
    secondaryLabel: '探索安全模块',
    secondaryTargetId: 'labs-showcase',
  },
  {
    id: 'audit',
    eyebrow: 'SCENE 04 · 单点登出与审计',
    title: '全链路安全审计留痕，一键强退所有设备',
    subtitle:
      '完整记录登录 IP 归属、设备变更、Agent 委托审批与敏感操作，发现异常时即刻收回活跃会话。',
    bg: 'radial-gradient(68% 62% at 50% 44%, #5c3f0b 0%, #201707 58%, #0d0903 100%)',
    accent: '#fcc934',
    icon: 'lucide:scroll-text',
    primaryLabel: '打开安全工作台',
    primaryHref: '/login',
    secondaryLabel: '设备码验证',
    secondaryHref: '/device',
  },
];

const MANIFESTO_SEGMENTS: readonly LabsManifestoSegment[] = [
  { text: '所有自托管服务只需' },
  { text: '一次统一认证', highlight: '#48f08b', ink: '#0b2214' },
  { text: '就能将' },
  { text: '标准 OIDC 授权', highlight: '#5e9bff', ink: '#071836' },
  { text: '与' },
  { text: '全链路审计', highlight: '#fcc934', ink: '#291e00' },
  { text: '交给身份中枢托管。' },
  { text: '私钥公钥严格隔离，委托审批显式确认，不隐藏任何异常与会话风险。' },
];

const MANIFESTO_CHIPS = [
  'OIDC + PKCE (S256)',
  'WebAuthn / Passkey',
  'RFC 8628 设备码',
] as const;

const SHOWCASE_CATEGORIES: readonly LabsShowcaseCategory<CategoryId>[] = [
  {
    id: 'all',
    label: '全部能力',
    headline: '覆盖认证、协议、设备流与审计的 9 项核心模块',
    subline: '点击分类胶囊切换整页画布主题，桌面端向下滚动可横向浏览全部能力卡片。',
    themeClass: 'labs-theme-all',
  },
  {
    id: 'billing',
    label: '协议与接入',
    headline: '标准 OIDC 与多端 SDK，无需重复造轮子',
    subline: '原生支持 Authorization Code + PKCE、RFC 8628 设备码与微信小程序双向加签。',
    themeClass: 'labs-theme-billing',
  },
  {
    id: 'develop',
    label: '无密与多端',
    headline: '用硬件签名与跨端免扫码取代脆弱密码',
    subline: '支持 Passkey 通行密钥、TOTP 双重验证以及多渠道社交账号关联。',
    themeClass: 'labs-theme-develop',
  },
  {
    id: 'explore',
    label: '审计与风控',
    headline: '可追溯、可审批、可强退的身份防线',
    subline: '为 AI Agent 委托提供短时人工确认，会话列表实时感知异常并支持一键下线。',
    themeClass: 'labs-theme-explore',
  },
];

const SHOWCASE_CARDS: readonly LabsShowcaseCard<CategoryId>[] = [
  {
    id: 'oidc-pkce',
    index: '01',
    category: 'billing',
    tag: 'OIDC + PKCE',
    title: '标准发现端点与 RS256 验签',
    description: '基于标准 OpenID Connect 发现文档与 JWKS 公钥缓存轮换，严格校验回调地址与 S256 挑战码。',
    meta: 'Auth Code + PKCE · S256',
    href: '/login',
    ctaLabel: '进入控制台',
    stage: (
      <div className="flex h-full flex-col justify-between bg-[#e8f1ff] p-4 dark:bg-[#162338]">
        <div className="flex items-center justify-between font-mono-cn text-[11px] text-[#103269] dark:text-[#c2d7ff]">
          <span>OIDC · RS256</span>
          <span>PKCE 强制</span>
        </div>
        <div className="rounded-2xl bg-white/90 p-3 font-mono-cn text-[10.5px] leading-relaxed text-[#13223b] shadow-sm dark:bg-[#223450] dark:text-white">
          <div className="text-[#1a73e8] dark:text-[#8ab4f8]">/.well-known/openid-configuration</div>
          <div className="mt-1 text-[#5f6368] dark:text-white/70">jwks_uri → 公钥自动轮换</div>
        </div>
        <div className="text-center font-mono-cn text-[10.5px] text-[#103269]/75 dark:text-[#c2d7ff]/75">
          令牌签发均值 19 ms
        </div>
      </div>
    ),
  },
  {
    id: 'device-flow',
    index: '02',
    category: 'billing',
    tag: 'RFC 8628',
    title: 'CLI 与无屏终端设备码授权',
    description: '命令行工具与本地服务发起短码请求，用户在浏览器 /device 完成人工核验后安全换取令牌。',
    meta: 'slow_down 退避 · 单次作废',
    href: '/device',
    ctaLabel: '设备码验证',
    stage: (
      <div className="flex h-full flex-col justify-between bg-[#101622] p-4 font-mono-cn text-white">
        <div className="flex items-center justify-between text-[10.5px] text-[#8ab4f8]">
          <span>DEVICE FLOW</span>
          <span>余 247 s</span>
        </div>
        <div className="rounded-2xl border border-white/12 bg-white/8 p-3 text-center">
          <div className="text-[10px] text-white/55">终端核验短码</div>
          <div className="tnum mt-1 text-lg font-bold tracking-[0.2em] text-white">K7M4-Q9XP</div>
        </div>
        <div className="text-[10px] text-white/55">cli-deploy-tool · 杭州</div>
      </div>
    ),
  },
  {
    id: 'miniapp-sdk',
    index: '03',
    category: 'billing',
    tag: '小程序 SDK',
    title: '微信小程序静默建号与加签',
    description: '提供零外部依赖的纯 JS/TS 小程序接入 SDK，支持微信授权静默绑定与防篡改请求签名。',
    meta: 'HMAC-SHA256 · 开箱即用',
    href: '/login',
    ctaLabel: '管理应用',
    stage: (
      <div className="flex h-full flex-col justify-between bg-[#ffe7fd] p-4 dark:bg-[#2b1a2f]">
        <div className="flex items-center justify-between font-mono-cn text-[11px] text-[#5b1758] dark:text-[#ffbdf9]">
          <span>MINIAPP SDK</span>
          <span>双向签名</span>
        </div>
        <div className="space-y-1.5 font-mono-cn text-[10.5px]">
          <div className="flex items-center justify-between rounded-xl bg-white/85 px-3 py-2 text-[#261626] dark:bg-white/10 dark:text-white">
            <span>loginWithWeChatCode()</span>
            <span className="text-[#137333] dark:text-[#48f08b]">就绪</span>
          </div>
          <div className="flex items-center justify-between rounded-xl bg-white/55 px-3 py-2 text-[#261626]/75 dark:bg-white/6 dark:text-white/70">
            <span>X-Signature 验签</span>
            <span>通过</span>
          </div>
        </div>
        <div className="font-mono-cn text-[10px] text-[#5b1758]/75 dark:text-[#ffbdf9]/75">
          兼容多端统一用户体系
        </div>
      </div>
    ),
  },
  {
    id: 'passkey',
    index: '04',
    category: 'develop',
    tag: 'Passkey',
    title: 'WebAuthn / FIDO2 通行密钥',
    description: '支持 Touch ID、Windows Hello 与硬件安全钥匙，私钥本地加密托管，服务端仅保存公钥凭证。',
    meta: 'ES256 · 无密码登录',
    href: '/login',
    ctaLabel: '配置密钥',
    stage: (
      <div className="flex h-full flex-col justify-between bg-[#0e1914] p-4 font-mono-cn text-white">
        <div className="flex items-center justify-between text-[10.5px] text-[#48f08b]">
          <span>WEBAUTHN L2</span>
          <span>38 ms</span>
        </div>
        <div className="rounded-2xl border border-[#48f08b]/30 bg-[#48f08b]/12 p-3">
          <div className="flex items-center justify-between text-xs font-medium text-white">
            <span>MacBook Pro · Touch ID</span>
            <Icon icon="lucide:check-circle-2" className="h-4 w-4 text-[#48f08b]" />
          </div>
          <div className="mt-1 text-[10.5px] text-[#b8ffd4]/80">生物特征仅留存设备端</div>
        </div>
        <div className="text-[10px] text-white/55">抵御钓鱼站点与撞库攻击</div>
      </div>
    ),
  },
  {
    id: 'totp-2fa',
    index: '05',
    category: 'develop',
    tag: 'TOTP 2FA',
    title: '动态双重校验与恢复码兜底',
    description: '标准 RFC 6238 验证器绑定，支持一次性恢复码离线保管与高风险登录动态触发复核。',
    meta: '6 位动态码 · 异常触发',
    href: '/login',
    ctaLabel: '启用 2FA',
    stage: (
      <div className="flex h-full flex-col justify-between bg-[#1c1626] p-4 font-mono-cn text-white">
        <div className="flex items-center justify-between text-[10.5px] text-[#ffbdf9]">
          <span>TOTP · RFC 6238</span>
          <span>双重防护</span>
        </div>
        <div className="grid grid-cols-6 gap-1.5 text-center">
          {['4', '8', '2', '9', '1', '6'].map((d, i) => (
            <span
              key={i}
              className="tnum flex h-10 items-center justify-center rounded-lg border border-white/15 bg-white/8 text-sm font-semibold text-white"
            >
              {d}
            </span>
          ))}
        </div>
        <div className="text-[10px] text-white/55">含一次性安全恢复码</div>
      </div>
    ),
  },
  {
    id: 'social-bind',
    index: '06',
    category: 'develop',
    tag: '跨端免扫码',
    title: '多渠道社交绑定与 Relay 授权',
    description: '集成 GitHub、Google、Microsoft、微信等登录渠道，移动端微信内支持跨端二次确认与 3 秒冷静期。',
    meta: '防钓鱼冷静期 · 多渠道',
    href: '/login',
    ctaLabel: '查看绑定',
    stage: (
      <div className="flex h-full flex-col justify-between bg-[#fff4d4] p-4 dark:bg-[#2b2211]">
        <div className="flex items-center justify-between font-mono-cn text-[11px] text-[#7c4f00] dark:text-[#fdd663]">
          <span>RELAY AUTH</span>
          <span>3s 冷静期</span>
        </div>
        <div className="space-y-1.5 font-mono-cn text-[10.5px]">
          <div className="rounded-xl bg-white/90 px-3 py-2 text-[#262112] dark:bg-white/10 dark:text-white">
            发起端：桌面浏览器 · 核对 IP
          </div>
          <div className="rounded-xl bg-[#fcc934]/40 px-3 py-2 font-medium text-[#262112] dark:bg-[#fcc934]/20 dark:text-[#fef7e0]">
            确认端：微信二次放行
          </div>
        </div>
        <div className="font-mono-cn text-[10px] text-[#7c4f00]/80 dark:text-[#fdd663]/80">
          拦截陌生转发链接钓鱼
        </div>
      </div>
    ),
  },
  {
    id: 'agent-delegate',
    index: '07',
    category: 'explore',
    tag: 'Agent 委托',
    title: 'AI Agent 短时人工审批流',
    description: '智能体请求敏感操作时签发 180 秒短时委托令牌，须由账号本人显式点按确认且单次领取即销毁。',
    meta: '最小权限 · 全动作留痕',
    href: '/agent-delegations',
    ctaLabel: '管理委托',
    stage: (
      <div className="flex h-full flex-col justify-between bg-[#101622] p-4 font-mono-cn text-white">
        <div className="flex items-center justify-between text-[10.5px] text-[#48f08b]">
          <span>AGENT DELEGATION</span>
          <span>180 s</span>
        </div>
        <div className="space-y-1.5 text-[10.5px] text-white/80">
          <div className="flex justify-between rounded-lg bg-white/6 px-2.5 py-1.5">
            <span>ops-assistant-agent</span>
            <span className="text-[#fcc934]">待审批</span>
          </div>
          <div className="flex justify-between rounded-lg bg-white/6 px-2.5 py-1.5">
            <span>作用范围</span>
            <span className="text-[#5e9bff]">只读审计</span>
          </div>
        </div>
        <div className="text-[10px] text-white/50">单次领取即销毁凭证</div>
      </div>
    ),
  },
  {
    id: 'session-revoke',
    index: '08',
    category: 'explore',
    tag: '会话管理',
    title: '全设备活跃会话实时强退',
    description: '按应用与设备清晰列出当前全部有效 Cookie 与令牌会话，支持单设备撤销或一键下线其他全部终端。',
    meta: '即时失效 · 设备指纹',
    href: '/sessions',
    ctaLabel: '管理会话',
    stage: (
      <div className="flex h-full flex-col justify-between bg-[#e8f1ff] p-4 dark:bg-[#162338]">
        <div className="flex items-center justify-between font-mono-cn text-[11px] text-[#103269] dark:text-[#c2d7ff]">
          <span>SESSIONS</span>
          <span>单点登出</span>
        </div>
        <div className="rounded-xl bg-white/90 p-3 text-[11.5px] text-[#13223b] shadow-sm dark:bg-[#223450] dark:text-white">
          <div className="flex items-center justify-between font-medium">
            <span>Chrome · Windows</span>
            <span className="text-[#1a73e8] dark:text-[#8ab4f8]">当前</span>
          </div>
          <div className="mt-1 text-[10.5px] text-[#5f6368] dark:text-white/65">
            其余终端可一键撤销访问令牌
          </div>
        </div>
        <div className="font-mono-cn text-[10px] text-[#103269]/75 dark:text-[#c2d7ff]/75">
          覆盖 Web 与已授权应用
        </div>
      </div>
    ),
  },
  {
    id: 'audit-log',
    index: '09',
    category: 'explore',
    tag: '安全审计',
    title: 'IP 归属地与全链路操作日志',
    description: '每笔登录、授权、凭证轮换与拒绝动作均如实落库，内置 ip2region 离线归属地解析与管理员检索。',
    meta: '只增不删 · 离线归属',
    href: '/logs',
    ctaLabel: '查看日志',
    stage: (
      <div className="flex h-full flex-col justify-between bg-[#fff4d4] p-4 dark:bg-[#2a2112]">
        <div className="flex items-center justify-between font-mono-cn text-[11px] text-[#7c4f00] dark:text-[#fdd663]">
          <span>AUDIT LOG</span>
          <span>如实留痕</span>
        </div>
        <div className="flex h-16 items-end gap-1.5">
          {[22, 34, 28, 46, 54, 42, 68, 84].map((h, i) => (
            <span
              key={i}
              className="flex-1 rounded-t-md"
              style={{
                height: `${h}%`,
                backgroundColor: i >= 6 ? '#b06000' : 'rgba(176, 96, 0, 0.34)',
              }}
            />
          ))}
        </div>
        <div className="font-mono-cn text-[10px] text-[#7c4f00]/80 dark:text-[#fdd663]/80">
          登录 · 授权 · 会话强退
        </div>
      </div>
    ),
  },
];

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

const STICKERS = [
  { label: 'OIDC + PKCE', bg: '#48f08b', fg: '#0b2214', tilt: '-6deg', dur: '4.8s' },
  { label: 'Passkey 硬件密钥', bg: '#5e9bff', fg: '#071836', tilt: '4deg', dur: '5.4s' },
  { label: 'RFC 8628', bg: '#fcc934', fg: '#291e00', tilt: '-3deg', dur: '5.1s' },
  { label: 'Agent 人工审批', bg: '#ffbdf9', fg: '#2b0d29', tilt: '6deg', dur: '5.7s' },
  { label: '全链路审计', bg: '#1f1f1f', fg: '#f3efea', tilt: '-4deg', dur: '4.9s' },
] as const;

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
  const [category, setCategory] = useState<CategoryId>('all');
  const [dxTab, setDxTab] = useState<DxTabId>('oidc');
  const [passkeyVerified, setPasskeyVerified] = useState(true);
  const [agentApproved, setAgentApproved] = useState(false);
  const [toastMsg, setToastMsg] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(
    null,
  );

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

  const activeThemeClass =
    SHOWCASE_CATEGORIES.find((c) => c.id === category)?.themeClass ?? 'labs-theme-all';

  const handleCopyText = async (text: string, tip: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setToastMsg({ text: tip, type: 'success' });
    } catch {
      setToastMsg({ text: '当前环境不支持自动复制，请手动选择内容', type: 'error' });
    }
  };

  const renderHeroCards = (
    slideId: string,
    motion: LabsMotionState,
    setCardEngaged: (engaged: boolean) => void,
  ) => {
    if (slideId === 'auth') {
      return (
        <>
          <PlayableHeroCard
            posClass="left-[4%] top-[20%] w-56"
            tilt="-8deg"
            flyX="-240px"
            flyY="-120px"
            flyRot="-24deg"
            tagIndex={0}
            bobDur="5.2s"
            motion={motion}
            onEngageChange={setCardEngaged}
            onTap={() => setPasskeyVerified((v) => !v)}
            ariaLabel="点击切换通行密钥校验演示"
          >
            <div className="mb-1 flex items-center justify-between font-mono-cn text-[10px] text-white/60">
              <span>PASSKEY · ES256</span>
              <span>点击切换</span>
            </div>
            <div
              className={`font-mono-cn text-base font-semibold ${
                passkeyVerified ? 'text-[#48f08b]' : 'text-[#fcc934]'
              }`}
            >
              {passkeyVerified ? '已验证 · 硬件签名' : '等待生物识别确认'}
            </div>
            <div className="mt-1.5 text-[11px] text-white/68">
              {passkeyVerified ? 'MacBook Pro · 核验 38 ms' : '私钥仅留存本地设备'}
            </div>
          </PlayableHeroCard>

          <PlayableHeroCard
            posClass="right-[4%] top-[19%] w-56"
            tilt="7deg"
            flyX="250px"
            flyY="-100px"
            flyRot="22deg"
            tagIndex={1}
            bobDur="4.8s"
            motion={motion}
            onEngageChange={setCardEngaged}
            onTap={() =>
              void handleCopyText(
                `${SSO_BASE_URL}/.well-known/openid-configuration`,
                '已复制 OIDC 发现端点地址',
              )
            }
            ariaLabel="点击复制 OIDC 发现端点地址"
          >
            <div className="flex items-center justify-between font-mono-cn text-[10px] text-[#5e9bff]">
              <span>OIDC 发现端点</span>
              <Icon icon="lucide:copy" className="h-3 w-3 opacity-75" />
            </div>
            <div className="tnum mt-1.5 text-xl font-semibold text-white">19 ms</div>
            <div className="mt-1 truncate text-[11px] text-white/68">
              /.well-known/openid-configuration
            </div>
          </PlayableHeroCard>

          <PlayableHeroCard
            posClass="left-[6%] bottom-[19%] w-56"
            tilt="6deg"
            flyX="-230px"
            flyY="140px"
            flyRot="24deg"
            tagIndex={2}
            bobDur="5.6s"
            motion={motion}
            onEngageChange={setCardEngaged}
            onTap={() => setAgentApproved((v) => !v)}
            ariaLabel="点击切换 Agent 委托审批演示"
          >
            <div className="font-mono-cn text-[10px] text-white/60">AI AGENT 委托</div>
            <div
              className={`mt-1.5 inline-flex items-center gap-1.5 font-mono-cn text-sm font-medium ${
                agentApproved ? 'text-[#48f08b]' : 'text-[#fcc934]'
              }`}
            >
              <Icon
                icon={agentApproved ? 'lucide:check' : 'lucide:shield-alert'}
                className="h-3.5 w-3.5"
              />
              <span>{agentApproved ? '已人工放行 · 单次' : '待本人确认 · 180s'}</span>
            </div>
          </PlayableHeroCard>

          <PlayableHeroCard
            posClass="right-[6%] bottom-[18%] w-56"
            tilt="-7deg"
            flyX="240px"
            flyY="130px"
            flyRot="-22deg"
            tagIndex={3}
            bobDur="5.0s"
            motion={motion}
            onEngageChange={setCardEngaged}
            ariaLabel="RFC 8628 设备码说明"
          >
            <div className="font-mono-cn text-[10px] text-[#fcc934]">RFC 8628 设备码</div>
            <div className="tnum mt-1 font-mono-cn text-sm font-semibold tracking-[0.12em] text-white">
              K7M4-Q9XP
            </div>
            <div className="mt-1 text-[11px] text-white/65">终端无浏览器安全登录</div>
          </PlayableHeroCard>
        </>
      );
    }

    if (slideId === 'oidc') {
      return (
        <>
          <PlayableHeroCard
            posClass="left-[4%] top-[20%] w-56"
            tilt="-7deg"
            flyX="-240px"
            flyY="-120px"
            flyRot="-22deg"
            tagIndex={0}
            bobDur="5.1s"
            motion={motion}
            onEngageChange={setCardEngaged}
            ariaLabel="PKCE S256 强制校验"
          >
            <div className="font-mono-cn text-[10px] text-[#48f08b]">授权模式</div>
            <div className="mt-1 font-mono-cn text-xs text-white">Auth Code + PKCE</div>
            <div className="mt-1.5 text-[11px] text-white/65">RS256 公钥缓存轮换</div>
          </PlayableHeroCard>

          <PlayableHeroCard
            posClass="right-[4.5%] bottom-[19%] w-56"
            tilt="6deg"
            flyX="240px"
            flyY="130px"
            flyRot="22deg"
            tagIndex={1}
            bobDur="4.9s"
            motion={motion}
            onEngageChange={setCardEngaged}
            ariaLabel="精确回调匹配"
          >
            <div className="font-mono-cn text-[10px] text-white/60">安全护栏</div>
            <div className="mt-1 text-sm font-semibold text-white">HTTPS 精确回调</div>
            <div className="mt-1 text-[11px] text-[#48f08b]">拒绝开放式重定向</div>
          </PlayableHeroCard>
        </>
      );
    }

    if (slideId === 'passkey') {
      return (
        <>
          <PlayableHeroCard
            posClass="left-[4.5%] top-[22%] w-56"
            tilt="-6deg"
            flyX="-240px"
            flyY="-110px"
            flyRot="-20deg"
            tagIndex={0}
            bobDur="5.3s"
            motion={motion}
            onEngageChange={setCardEngaged}
            ariaLabel="FIDO2 硬件签名"
          >
            <div className="font-mono-cn text-[10px] text-[#ffbdf9]">FIDO2 / WebAuthn</div>
            <div className="mt-1 font-mono-cn text-xs text-white">Touch ID / 安全钥匙</div>
            <div className="mt-1 text-[11px] text-white/65">生物特征绝不上传服务端</div>
          </PlayableHeroCard>

          <PlayableHeroCard
            posClass="right-[5%] bottom-[20%] w-56"
            tilt="7deg"
            flyX="240px"
            flyY="120px"
            flyRot="22deg"
            tagIndex={1}
            bobDur="4.7s"
            motion={motion}
            onEngageChange={setCardEngaged}
            ariaLabel="TOTP 双重验证"
          >
            <div className="font-mono-cn text-[10px] text-white/60">二次校验</div>
            <div className="mt-1 text-sm font-semibold text-[#ffbdf9]">TOTP + 恢复码</div>
            <div className="mt-1 text-[11px] text-white/65">跨端授权 3 秒冷静期</div>
          </PlayableHeroCard>
        </>
      );
    }

    return (
      <>
        <PlayableHeroCard
          posClass="left-[4.5%] top-[22%] w-56"
          tilt="-7deg"
          flyX="-240px"
          flyY="-110px"
          flyRot="-22deg"
          tagIndex={0}
          bobDur="5.0s"
          motion={motion}
          onEngageChange={setCardEngaged}
          ariaLabel="会话强退说明"
        >
          <div className="font-mono-cn text-[10px] text-[#fcc934]">会话控制</div>
          <div className="mt-1 text-sm font-semibold text-white">一键下线其他设备</div>
          <div className="mt-1 text-[11px] text-white/65">Cookie 与令牌即时失效</div>
        </PlayableHeroCard>

        <PlayableHeroCard
          posClass="right-[5%] bottom-[20%] w-56"
          tilt="6deg"
          flyX="240px"
          flyY="120px"
          flyRot="20deg"
          tagIndex={1}
          bobDur="5.4s"
          motion={motion}
          onEngageChange={setCardEngaged}
          ariaLabel="离线归属地审计"
        >
          <div className="font-mono-cn text-[10px] text-white/60">审计口径</div>
          <div className="mt-1 text-sm font-semibold text-[#fcc934]">ip2region 离线归属</div>
          <div className="mt-1 text-[11px] text-white/65">敏感操作全链路如实落库</div>
        </PlayableHeroCard>
      </>
    );
  };

  return (
    <div className={`labs-canvas min-h-[100dvh] ${activeThemeClass}`}>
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
          { label: '核心能力', targetId: 'labs-showcase' },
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
                  ? 'hidden h-9 items-center gap-1.5 rounded-full bg-white px-4 text-[13px] font-medium text-[#091321] transition hover:bg-white/90 sm:inline-flex'
                  : 'hidden h-9 items-center gap-1.5 rounded-full bg-[var(--labs-pill-active-bg)] px-4 text-[13px] font-medium text-[var(--labs-pill-active-text)] transition hover:opacity-88 sm:inline-flex'
              }
            >
              <span>进入控制台</span>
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
              <span>进入控制台</span>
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
        <LabsHero
          slides={HERO_SLIDES}
          ariaLabel="SSO 统一身份认证中心主视觉"
          scrollHint="向下滚动，探索核心能力与标准协议接入"
          renderCards={renderHeroCards}
        />

        <LabsManifesto
          id="labs-manifesto"
          ariaLabel="SSO 核心理念"
          segments={MANIFESTO_SEGMENTS}
          chips={MANIFESTO_CHIPS}
        />

        <LabsShowcase
          id="labs-showcase"
          eyebrow="能力画廊"
          categories={SHOWCASE_CATEGORIES}
          activeCategory={category}
          onCategoryChange={setCategory}
          cards={SHOWCASE_CARDS}
          ariaLabel="统一身份认证核心能力展示"
        />

        {/* 开发者接入 DX 区 */}
        <section
          id="labs-dx"
          className="scroll-mt-14 py-20 lg:py-28"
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
                    <div>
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
                        className="h-8 cursor-pointer rounded-full px-4 text-xs font-medium whitespace-nowrap transition-all"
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

        {/* 收尾 CTA 与静态倾斜贴纸 */}
        <section className="py-20 lg:py-24" aria-label="开始使用 SSO 账号中心">
          <div className="mx-auto max-w-5xl px-5 text-center sm:px-8">
            <h2
              className="text-[clamp(1.9rem,4vw,3.2rem)] font-semibold leading-[1.18] tracking-[-0.01em]"
              style={{ color: 'var(--labs-text)' }}
            >
              准备好管理您的统一账号了吗？
            </h2>
            <p
              className="mx-auto mt-4 max-w-[46ch] text-sm leading-[1.7] sm:text-[15px]"
              style={{ color: 'var(--labs-muted)' }}
            >
              登录工作台配置通行密钥、审阅活跃设备与已授权应用，让全部自托管服务共用同一套安全信任根。
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <LiquidPill
                href="/login"
                label="前往账号中心"
                className="h-12 bg-[var(--ink-btn)] px-7 text-sm font-medium text-[var(--on-ink-btn)] shadow-md"
                trailingIcon={<Icon icon="lucide:arrow-right" className="h-4 w-4" />}
              />
              <LiquidPill
                href="/register"
                label="创建账号"
                className="h-12 border border-[var(--labs-border)] bg-[var(--labs-surface)] px-7 text-sm font-medium text-[var(--labs-text)] hover:opacity-90"
                trailingIcon={<Icon icon="lucide:user-plus" className="h-4 w-4" />}
              />
            </div>

            <div
              className="mt-12 flex flex-wrap items-center justify-center gap-3.5"
              aria-hidden="true"
            >
              {STICKERS.map((s, idx) => (
                <span
                  key={s.label}
                  className="labs-sticker-sway inline-flex items-center rounded-full px-4 py-2 font-mono-cn text-xs font-semibold shadow-sm"
                  style={
                    {
                      backgroundColor: s.bg,
                      color: s.fg,
                      '--tilt': s.tilt,
                      '--sway-dur': s.dur,
                      '--i': idx,
                    } as React.CSSProperties
                  }
                >
                  {s.label}
                </span>
              ))}
            </div>
          </div>
        </section>
      </main>

      <LabsFooter
        wordmark="SSO 账号中心"
        subline="UNIFIED IDENTITY HUB · OIDC / PASSKEY / AGENT DELEGATION"
        leftNote={process.env.NEXT_PUBLIC_COPYRIGHT || '© 2026 SSO Portal'}
        links={[
          { label: '账号登录', href: '/login' },
          { label: '创建账号', href: '/register' },
          { label: '设备码验证', href: '/device' },
          { label: 'Agent 委托', href: '/agent-delegations' },
        ]}
      />
    </div>
  );
}
