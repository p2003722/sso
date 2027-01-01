'use client';

import { useState, useEffect, useCallback, useMemo, Suspense } from 'react';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { InfoModule, LinksModule } from '@/components/layout/modules';
import Toast from '@/components/ui/Toast';
import { useRouter, useSearchParams } from 'next/navigation';
import Card from '@/components/ui/Card';
import Button from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import Modal from '@/components/ui/Modal';
import Collapsible from '@/components/ui/Collapsible';
import Badge, { type BadgeVariant } from '@/components/ui/Badge';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Skeleton from '@/components/ui/Skeleton';
import { SettingsFormSkeleton, SettingsGridSkeleton } from '@/components/skeleton/CardListSkeleton';
import Select from '@/components/ui/Select';
import Switch from '@/components/ui/Switch';
import SegmentedControl from '@/components/ui/SegmentedControl';
import EmptyState from '@/components/ui/EmptyState';
import { Icon } from '@iconify/react';
import { GoogleMark, MicrosoftMark, XMark } from '@/components/icons/BrandMarks';
import { invalidateCaptchaConfigCache } from '@/lib/captcha-config';
import { peekPrefetched } from '@/lib/prefetch-pool';
import { useBranding } from '@/contexts/BrandingContext';
import { BrandMark } from '@/components/ui/BrandMark';

interface SocialConfig {
  provider: string;
  client_id: string;
  client_secret: string;
  has_secret?: boolean;
  redirect_url: string;
  team_id?: string;
  key_id?: string;
  private_key_pem?: string;
  private_key_path?: string;
  is_active: boolean;
  updated_at: string;
}

export interface DomainVerification {
  filename: string;
  content: string;
}

/** 飞书品牌图标：Iconify simple-icons 未收录 feishu，使用文件内局部内联 SVG（简化飞鸟剪影，随 currentColor 着 var(--brand-feishu)） */
const providerMetadata: Record<string, { name: string; icon: React.ReactNode; color: string }> = {
  github: { name: 'GitHub', icon: <Icon icon="simple-icons:github" width={18} style={{ color: 'var(--brand-github)' }} />, color: 'var(--brand-github)' },
  google: { name: 'Google', icon: <GoogleMark size={18} />, color: 'var(--brand-google)' },
  apple: { name: 'Apple', icon: <Icon icon="simple-icons:apple" width={18} style={{ color: 'var(--brand-apple)' }} />, color: 'var(--brand-apple)' },
  wechat: { name: '微信 (电脑端扫码)', icon: <Icon icon="simple-icons:wechat" width={18} style={{ color: 'var(--brand-wechat)' }} />, color: 'var(--brand-wechat)' },
  wechat_mp: { name: '微信 (服务号)', icon: <Icon icon="simple-icons:wechat" width={18} style={{ color: 'var(--brand-wechat)' }} />, color: 'var(--brand-wechat)' },
  qq: { name: 'QQ', icon: <Icon icon="simple-icons:tencentqq" width={18} style={{ color: 'var(--brand-qq)' }} />, color: 'var(--brand-qq)' },
  weibo: { name: '微博', icon: <Icon icon="simple-icons:sinaweibo" width={18} style={{ color: 'var(--brand-weibo)' }} />, color: 'var(--brand-weibo)' },
  gitee: { name: 'Gitee', icon: <Icon icon="simple-icons:gitee" width={18} style={{ color: 'var(--brand-gitee)' }} />, color: 'var(--brand-gitee)' },
  gitcode: { name: 'GitCode', icon: <Icon icon="simple-icons:gitcode" width={18} style={{ color: 'var(--brand-gitcode)' }} />, color: 'var(--brand-gitcode)' },
  gitlab: { name: 'GitLab', icon: <Icon icon="simple-icons:gitlab" width={18} style={{ color: 'var(--brand-gitlab)' }} />, color: 'var(--brand-gitlab)' },
  discord: { name: 'Discord', icon: <Icon icon="simple-icons:discord" width={18} style={{ color: 'var(--brand-discord)' }} />, color: 'var(--brand-discord)' },
  feishu: { name: '飞书', icon: <img src="/favicons/feishu.ico" alt="飞书" className="h-[18px] w-[18px] object-contain" />, color: 'var(--brand-feishu)' },
  microsoft: { name: '微软', icon: <MicrosoftMark size={18} />, color: 'var(--brand-microsoft)' },
  facebook: { name: 'Facebook', icon: <Icon icon="simple-icons:facebook" width={18} style={{ color: 'var(--brand-facebook)' }} />, color: 'var(--brand-facebook)' },
  twitter: { name: 'Twitter X', icon: <span className="inline-flex text-[var(--brand-x)]"><XMark size={18} /></span>, color: 'var(--brand-x)' },
};

const HELP_OL_CLASS = 'm-0 list-decimal space-y-1 pl-5 text-[13px] leading-relaxed text-[var(--ink-2)]';

/**
 * 策略选择卡片组件
 */
function PolicyChoiceCard({
  isSelected,
  onClick,
  icon,
  title,
  badgeText,
  badgeVariant = 'success',
  description,
  layout = 'vertical',
}: {
  isSelected: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title: string;
  badgeText?: string;
  badgeVariant?: BadgeVariant;
  description?: string;
  layout?: 'horizontal' | 'vertical';
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full cursor-pointer select-none gap-3 rounded-[var(--rad-sm)] border p-3.5 text-left transition-colors ${
        layout === 'horizontal' ? 'items-center' : 'items-start'
      } ${
        isSelected
          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
          : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
      }`}
    >
      <div
        className={`flex shrink-0 items-center justify-center rounded-[var(--rad-xs)] transition-colors ${
          layout === 'horizontal' ? 'h-8 w-8 text-[16px]' : 'h-9 w-9 text-[18px]'
        } ${
          isSelected
            ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
            : 'bg-[var(--bg-sunken)] text-[var(--ink-3)]'
        }`}
      >
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-1)]">
          <span>{title}</span>
          {badgeText && (
            <Badge variant={isSelected ? badgeVariant : 'default'} dot={false}>
              {badgeText}
            </Badge>
          )}
        </div>
        {description && (
          <p className="mt-1 text-[12px] leading-snug text-[var(--ink-3)]">{description}</p>
        )}
      </div>
    </button>
  );
}

/**
 * 域名核验列表项组件
 */
function VerificationListItem({
  item,
  onTest,
  onEdit,
  onDelete,
}: {
  item: DomainVerification;
  onTest: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-[var(--bg-hover)]">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--rad-xs)] bg-[var(--accent-soft)] text-[var(--accent)]">
          <Icon icon="lucide:file-text" width={18} height={18} />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-[14px] font-semibold text-[var(--ink-1)]">
            <span className="font-mono">/{item.filename}</span>
            <Badge variant="success">已生效</Badge>
          </div>
          <div className="mt-0.5 max-w-[420px] truncate text-[12px] text-[var(--ink-3)]" title={item.content}>
            内容: <code className="font-mono text-[var(--ink-1)]">{item.content}</code>
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon={<Icon icon="lucide:external-link" width={13} height={13} />}
          onClick={onTest}
          title="在新标签页测试访问"
        >
          测试访问
        </Button>
        <Button type="button" variant="secondary" size="sm" onClick={onEdit}>
          编辑
        </Button>
        <Button type="button" variant="danger-outline" size="sm" onClick={onDelete}>
          删除
        </Button>
      </div>
    </div>
  );
}

const getHelpContent = (provider: string) => {
  switch (provider) {
    case 'github':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 GitHub，进入 <b>Settings &gt; Developer settings &gt; OAuth Apps</b>，点击 <b>Register a new application</b>；</li>
          <li><b>Homepage URL</b> 填写主页域名（如 <code className="font-mono">https://sso.example.com</code>）；</li>
          <li><b>Authorization callback URL</b> 填写下方输入框中的回调地址；</li>
          <li>创建成功后，复制 <b>Client ID</b> 并生成 <b>Client Secret</b>。</li>
        </ol>
      );
    case 'google':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 <b>Google Cloud Console</b>，创建并进入项目；</li>
          <li>在 <b>API &amp; 服务 &gt; 凭据</b> 中点击 <b>创建凭据 &gt; OAuth 客户端 ID</b>；</li>
          <li>应用类型选择 <b>Web 应用</b>，在 <b>已授权的重定向 URI</b> 中填入下方的回调地址；</li>
          <li>保存获取 <b>Client ID</b> 和 <b>Client Secret</b>。</li>
        </ol>
      );
    case 'wechat':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 <b>微信开放平台 (open.weixin.qq.com)</b> 创建<b>网站应用</b>并通过审核；</li>
          <li>在“授权回调域”中填写您的域名（如 <code className="font-mono">sso.example.com</code>，注意微信<b>只填写域名且不支持端口号</b>）；</li>
          <li>获取 <b>AppID (Client ID)</b> 和 <b>AppSecret (Client Secret)</b> 并填入。</li>
          <li>在下方的 <b>Redirect URL (回调地址)</b> 中填写 <code className="font-mono">https://您的域名/api/social/wechat/callback</code>。</li>
        </ol>
      );
    case 'wechat_mp':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 <b>微信公众平台 (mp.weixin.qq.com)</b>，进入服务号后台；</li>
          <li>在 <b>设置与开发 &gt; 公众号设置 &gt; 功能设置</b> 中，设置 <b>网页授权域名</b> 为您的域名（如 <code className="font-mono">sso.example.com</code>，公众号只填域名，不支持端口号）；</li>
          <li>在 <b>设置与开发 &gt; 基本配置</b> 中获取 <b>AppID (Client ID)</b> 和 <b>AppSecret (Client Secret)</b>；</li>
          <li>确保将该服务号与同一个微信开放平台账号绑定，以通过 <code className="font-mono">unionid</code> 实现账号打通。</li>
          <li>在下方的 <b>Redirect URL (回调地址)</b> 中填写 <code className="font-mono">https://您的域名/api/social/wechat_mp/callback</code>。</li>
        </ol>
      );
    case 'qq':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 <b>QQ 互联管理中心 (connect.qq.com)</b> 创建<b>网站应用</b>并通过审核；</li>
          <li>在“回调地址”中填入下方输入框中的回调地址；</li>
          <li>获取对应的 <b>APP ID (Client ID)</b> 和 <b>APP KEY (Client Secret)</b>。</li>
        </ol>
      );
    case 'weibo':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 <b>微博开放平台 (open.weibo.com)</b> 创建<b>网页应用</b>；</li>
          <li>进入“应用信息 &gt; 高级信息”，设置“授权回调页”为下方输入框中的回调地址；</li>
          <li>在“基本信息”中获取 <b>App Key (Client ID)</b> 和 <b>App Secret (Client Secret)</b>。</li>
        </ol>
      );
    case 'gitee':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 Gitee，进入 <b>设置 &gt; 第三方应用</b> 点击 <b>创建应用</b>；</li>
          <li><b>应用主页</b>填写您的主页，<b>应用回调地址</b>填写下方输入框中的回调地址；</li>
          <li>勾选 <code className="font-mono">user_info</code> 权限，保存后获取 <b>Client ID</b> 和 <b>Client Secret</b>。</li>
        </ol>
      );
    case 'gitcode':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 GitCode，进入 <b>设置 &gt; 第三方应用</b>，新建 OAuth 应用并填写回调地址；</li>
          <li>保存生成 <b>Client ID</b> 和 <b>Client Secret</b>。</li>
        </ol>
      );
    case 'gitlab':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 GitLab，进入 <b>User Settings &gt; Applications</b>，点击 <b>Add new application</b>；</li>
          <li><b>Redirect URI</b> 填写下方输入框中的回调地址；</li>
          <li>在 Scopes 中勾选 <code className="font-mono">read_user</code>；</li>
          <li>保存后获取 <b>Application ID (Client ID)</b> 和 <b>Secret (Client Secret)</b>。</li>
        </ol>
      );
    case 'discord':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 <b>Discord Developer Portal</b>，点击 <b>New Application</b> 创建应用；</li>
          <li>进入 <b>OAuth2 &gt; General</b>，点击 <b>Add Redirect</b> 填写下方输入框中的回调地址；</li>
          <li>保存并在页面上方获取 <b>Client ID</b> 和 <b>Client Secret</b>。</li>
        </ol>
      );
    case 'feishu':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 <b>飞书开放平台 (open.feishu.cn)</b>，创建企业自建应用并通过审核；</li>
          <li>在“安全设置”中设置“重定向 URL”为下方输入框中的回调地址；</li>
          <li>在“凭证与基础信息”中获取 <b>App ID (Client ID)</b> 和 <b>App Secret (Client Secret)</b>；</li>
          <li>在“权限管理”中申请 <code className="font-mono">获取用户基本信息</code> 权限并发布应用版本。</li>
        </ol>
      );
    case 'microsoft':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 <b>Microsoft Azure Portal &gt; Microsoft Entra ID &gt; 应用注册</b>，点击 <b>新注册</b>；</li>
          <li>受支持的账户类型选择“任何组织目录中的账户和个人 Microsoft 账户”；</li>
          <li>重定向 URI 选择 <b>Web</b>，填入下方输入框中的回调地址；</li>
          <li>注册成功后，复制 <b>应用程序 (客户端) ID (Client ID)</b>，并前往“证书和密码”生成 <b>客户端密码 (Client Secret)</b>。</li>
        </ol>
      );
    case 'facebook':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 <b>Facebook for Developers</b>，创建一个类型为“消费者”或“其他”的应用；</li>
          <li>添加 <b>Facebook 登录</b> 产品，并在“客户端 OAuth 设置”中添加下方输入框中的回调地址；</li>
          <li>在“设置 &gt; 基本”中获取 <b>应用编号 (Client ID)</b> 和 <b>应用密钥 (Client Secret)</b>。</li>
        </ol>
      );
    case 'twitter':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 <b>Twitter Developer Portal &gt; Projects &amp; Apps</b>，进入或创建应用；</li>
          <li>在 <b>User authentication settings</b> 中，选择 OAuth 2.0 并开启 App Type 为 <b>Confidential Client</b>；</li>
          <li>在 App Info 的 <b>Callback URI / Redirect URL</b> 中填入下方输入框中的回调地址；</li>
          <li>保存获取 <b>Client ID</b> 和 <b>Client Secret</b>。</li>
        </ol>
      );
    case 'apple':
      return (
        <ol className={HELP_OL_CLASS}>
          <li>登录 Apple Developer，在 Identifiers 中启用 App ID 的 <b>Sign in with Apple</b> 权限；</li>
          <li>创建 Services ID，关联 App ID，并配置授权域名和下方输入框中的回调地址；</li>
          <li>在 Keys 中创建私钥（获取 Key ID），下载 <code className="font-mono">.p8</code> 格式的私钥文件；</li>
          <li>将私钥内容用文本工具打开，并完整复制粘贴到下方的私钥输入框中。</li>
        </ol>
      );
    default:
      return <p className="m-0 text-[13px] text-[var(--ink-2)]">请参考第三方开发者中心获取 Client ID 和 Client Secret，并配置对应的回调地址。</p>;
  }
};

type SettingTab = 'oauth' | 'branding' | 'ip2region' | 'security' | 'smtp' | 'sms' | 'miniapp' | 'paygate' | 'verifications';
type SmsProviderKey = 'aliyun_sms' | 'aliyun_pnvs' | 'none';
type SmsParamMode = 'single' | 'code_and_min' | 'code_and_fixed';

const DEFAULT_SMS_SINGLE_PARAM = '{"code":"{{code}}"}';
const DEFAULT_SMS_PNVS_PARAM = '{"code":"{{code}}","min":"{{min}}"}';

function normalizeSmsProvider(raw?: string): SmsProviderKey {
  const v = (raw || '').trim().toLowerCase();
  if (v === 'aliyun' || v === 'aliyun_sms') return 'aliyun_sms';
  if (v === 'aliyun_pnvs') return 'aliyun_pnvs';
  return 'none';
}

interface ParsedSmsParamState {
  mode: SmsParamMode;
  codeKey: string;
  secondKey: string;
  secondFixedValue: string;
}

function parseSmsTemplateParam(raw: string | undefined, provider: SmsProviderKey): ParsedSmsParamState {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return {
      mode: provider === 'aliyun_pnvs' ? 'code_and_min' : 'single',
      codeKey: 'code',
      secondKey: 'min',
      secondFixedValue: '',
    };
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not object');
    }
    const entries = Object.entries(parsed).map(([k, v]) => [k, String(v ?? '')] as const);
    if (entries.length === 0) {
      return {
        mode: provider === 'aliyun_pnvs' ? 'code_and_min' : 'single',
        codeKey: 'code',
        secondKey: 'min',
        secondFixedValue: '',
      };
    }
    const codeEntry = entries.find(([, v]) => v.includes('{{code}}') || v.includes('${code}')) || entries[0];
    const codeKey = codeEntry[0] || 'code';
    const others = entries.filter(([k]) => k !== codeKey);
    if (others.length === 0) {
      return { mode: 'single', codeKey, secondKey: 'min', secondFixedValue: '' };
    }
    const [secondKey, secondVal] = others[0];
    if (secondVal === '{{min}}' || secondVal === '${min}') {
      return { mode: 'code_and_min', codeKey, secondKey, secondFixedValue: '' };
    }
    return { mode: 'code_and_fixed', codeKey, secondKey, secondFixedValue: secondVal };
  } catch {
    return {
      mode: provider === 'aliyun_pnvs' ? 'code_and_min' : 'single',
      codeKey: 'code',
      secondKey: 'min',
      secondFixedValue: '',
    };
  }
}

function buildSmsTemplateParamJson(
  mode: SmsParamMode,
  codeKey: string,
  secondKey: string,
  secondFixedValue: string,
): string {
  const k1 = codeKey.trim() || 'code';
  if (mode === 'single') {
    return JSON.stringify({ [k1]: '{{code}}' });
  }
  const k2 = secondKey.trim() || (mode === 'code_and_min' ? 'min' : 'param2');
  if (mode === 'code_and_min') {
    return JSON.stringify({ [k1]: '{{code}}', [k2]: '{{min}}' });
  }
  return JSON.stringify({ [k1]: '{{code}}', [k2]: secondFixedValue });
}

function buildSmsParamPreview(rawTemplate: string, expireMinutes: string): string {
  const mins = Math.min(60, Math.max(1, Number.parseInt(expireMinutes || '5', 10) || 5));
  const source = rawTemplate.trim() || DEFAULT_SMS_SINGLE_PARAM;
  return source
    .replaceAll('{{code}}', '839201')
    .replaceAll('${code}', '839201')
    .replaceAll('{{min}}', String(mins))
    .replaceAll('${min}', String(mins));
}

const VALID_SETTING_TABS: SettingTab[] = [
  'oauth',
  'branding',
  'security',
  'smtp',
  'sms',
  'miniapp',
  'paygate',
  'verifications',
  'ip2region',
];

function AdminSettingsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { refreshBranding } = useBranding();
  const [uploadingBrandLogo, setUploadingBrandLogo] = useState(false);
  const [initialSocial] = useState<SocialConfig[] | null>(() =>
    peekPrefetched<SocialConfig[]>('/api/admin/social-configs'),
  );
  const [initialSys] = useState<Record<string, string> | null>(() =>
    peekPrefetched<Record<string, string>>('/api/admin/system-settings'),
  );
  const [initialDB] = useState<{
    v4: { exists: boolean; size: string; updated_at: string };
    v6: { exists: boolean; size: string; updated_at: string };
  } | null>(() => peekPrefetched('/api/admin/ip2region/status'));
  const [activeTab, setActiveTab] = useState<SettingTab>(() => {
    const raw = searchParams.get('tab') as SettingTab | null;
    return raw && VALID_SETTING_TABS.includes(raw) ? raw : 'oauth';
  });
  const [pendingTab, setPendingTab] = useState<SettingTab | null>(null);
  const [dangerConfirm, setDangerConfirm] = useState<{
    open: boolean;
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', confirmLabel: '确认保存', onConfirm: () => {} });
  const [configs, setConfigs] = useState<SocialConfig[]>(() => (Array.isArray(initialSocial) ? initialSocial : []));
  const [loading, setLoading] = useState(() => !initialSocial);
  const [saving, setSaving] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [wechatTab, setWechatTab] = useState<'wechat' | 'wechat_mp'>('wechat');
  const [editModal, setEditModal] = useState<{
    open: boolean;
    config: SocialConfig | null;
    wechatMpConfig: SocialConfig | null;
  }>({
    open: false,
    config: null,
    wechatMpConfig: null,
  });
  const [editSnapshot, setEditSnapshot] = useState<{
    config: SocialConfig | null;
    wechatMpConfig: SocialConfig | null;
  }>({ config: null, wechatMpConfig: null });

  if (
    editModal.open &&
    editModal.config &&
    (editSnapshot.config !== editModal.config ||
      editSnapshot.wechatMpConfig !== editModal.wechatMpConfig)
  ) {
    setEditSnapshot({
      config: editModal.config,
      wechatMpConfig: editModal.wechatMpConfig,
    });
  }

  // Toast
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const showToast = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
  }, []);

  // Domain Verifications state
  const [verifications, setVerifications] = useState<DomainVerification[]>([]);
  const [loadingVerifications, setLoadingVerifications] = useState(false);
  const [showVerifyModal, setShowVerifyModal] = useState(false);
  const [isEditingVerify, setIsEditingVerify] = useState(false);
  const [verifyForm, setVerifyForm] = useState({ filename: '', content: '' });
  const [savingVerify, setSavingVerify] = useState(false);
  const [pendingDeleteVerifyFile, setPendingDeleteVerifyFile] = useState<string | null>(null);
  const [deletingVerifyFile, setDeletingVerifyFile] = useState(false);

  // Mobile App Links state
  const [appLinks, setAppLinks] = useState({
    assetlinks_json: '',
    apple_app_site_association: '',
  });
  const [savedAppLinks, setSavedAppLinks] = useState({
    assetlinks_json: '',
    apple_app_site_association: '',
  });
  const [appLinksLoadError, setAppLinksLoadError] = useState('');
  const [loadingAppLinks, setLoadingAppLinks] = useState(false);
  const [savingAppLinks, setSavingAppLinks] = useState(false);

  const ASSETLINKS_TEMPLATE = JSON.stringify(
    [
      {
        relation: [
          'delegate_permission/common.handle_all_urls',
          'delegate_permission/common.get_login_creds',
        ],
        target: {
          namespace: 'android_app',
          package_name: 'com.example.yourapp',
          sha256_cert_fingerprints: [
            'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
          ],
        },
      },
    ],
    null,
    2,
  );

  const AASA_TEMPLATE = JSON.stringify(
    {
      applinks: {
        details: [
          {
            appIDs: ['TEAMID.com.example.yourapp'],
            components: [{ '/': '/app/callback/*' }, { '/': '/oauth/*' }],
          },
        ],
      },
    },
    null,
    2,
  );

  const fetchAppLinks = useCallback(async () => {
    try {
      setLoadingAppLinks(true);
      setAppLinksLoadError('');
      const res = await fetch('/api/admin/app-links', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        const nextLinks = {
          assetlinks_json: data.assetlinks_json || '',
          apple_app_site_association: data.apple_app_site_association || '',
        };
        setAppLinks(nextLinks);
        setSavedAppLinks(nextLinks);
      } else {
        setAppLinksLoadError('获取移动端应用关联配置失败，已禁用保存以防覆盖现有配置');
        showToast('获取移动端应用关联配置失败', 'error');
      }
    } catch {
      setAppLinksLoadError('网络异常，无法获取移动端应用关联配置，已禁用保存以防覆盖');
      showToast('获取移动端应用关联配置失败', 'error');
    } finally {
      setLoadingAppLinks(false);
    }
  }, [showToast]);

  const commitSaveAppLinks = async (trimmedAssetLinks: string, trimmedAASA: string) => {
    try {
      setSavingAppLinks(true);
      const res = await fetch('/api/admin/app-links', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          assetlinks_json: trimmedAssetLinks,
          apple_app_site_association: trimmedAASA,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        const nextLinks = {
          assetlinks_json: data.assetlinks_json || '',
          apple_app_site_association: data.apple_app_site_association || '',
        };
        setAppLinks(nextLinks);
        setSavedAppLinks(nextLinks);
        showToast('移动端应用关联配置已保存');
      } else {
        showToast(data.error || '保存移动端应用关联配置失败', 'error');
      }
    } catch {
      showToast('保存移动端应用关联配置失败', 'error');
    } finally {
      setSavingAppLinks(false);
    }
  };

  const handleSaveAppLinks = async (e: React.FormEvent) => {
    e.preventDefault();
    if (appLinksLoadError) return;
    const trimmedAssetLinks = appLinks.assetlinks_json.trim();
    const trimmedAASA = appLinks.apple_app_site_association.trim();

    if (trimmedAssetLinks) {
      try {
        const parsed = JSON.parse(trimmedAssetLinks);
        if (!Array.isArray(parsed)) {
          showToast('assetlinks.json 必须是合法的 JSON 数组', 'error');
          return;
        }
      } catch {
        showToast('assetlinks.json JSON 格式无效，请检查语法', 'error');
        return;
      }
    }

    if (trimmedAASA) {
      try {
        const parsed = JSON.parse(trimmedAASA);
        if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
          showToast('apple-app-site-association 必须是合法的 JSON 对象', 'error');
          return;
        }
      } catch {
        showToast('apple-app-site-association JSON 格式无效，请检查语法', 'error');
        return;
      }
    }

    const clearingAssetLinks = Boolean(savedAppLinks.assetlinks_json.trim()) && !trimmedAssetLinks;
    const clearingAASA = Boolean(savedAppLinks.apple_app_site_association.trim()) && !trimmedAASA;
    if (clearingAssetLinks || clearingAASA) {
      const targets = [
        clearingAssetLinks ? 'Android assetlinks.json' : '',
        clearingAASA ? 'iOS apple-app-site-association' : '',
      ].filter(Boolean);
      setDangerConfirm({
        open: true,
        title: '确认清空应用关联配置',
        message: `您正在清空 ${targets.join(' 与 ')}，保存后对应移动端深链与 Passkey 域名关联校验将立即停用，确定继续吗？`,
        confirmLabel: '确认清空并保存',
        onConfirm: () => {
          setDangerConfirm((prev) => ({ ...prev, open: false }));
          void commitSaveAppLinks(trimmedAssetLinks, trimmedAASA);
        },
      });
      return;
    }

    await commitSaveAppLinks(trimmedAssetLinks, trimmedAASA);
  };

  const fetchVerifications = useCallback(async () => {
    try {
      setLoadingVerifications(true);
      const res = await fetch('/api/admin/domain-verifications', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setVerifications(data.verifications || []);
      } else {
        showToast('获取域名核验列表失败', 'error');
      }
    } catch {
      showToast('获取域名核验列表失败', 'error');
    } finally {
      setLoadingVerifications(false);
    }
  }, [showToast]);

  const handleSaveVerification = async (e: React.FormEvent) => {
    e.preventDefault();
    const filename = verifyForm.filename.trim();
    const content = verifyForm.content.trim();
    if (!filename || !content) {
      showToast('文件名和核验内容不能为空', 'error');
      return;
    }
    try {
      setSavingVerify(true);
      const res = await fetch('/api/admin/domain-verifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ filename, content }),
      });
      const data = await res.json();
      if (res.ok) {
        showToast('域名核验文件配置成功！', 'success');
        setShowVerifyModal(false);
        setIsEditingVerify(false);
        setVerifyForm({ filename: '', content: '' });
        void fetchVerifications();
      } else {
        showToast(data.error || '保存核验文件失败', 'error');
      }
    } catch {
      showToast('保存核验文件失败', 'error');
    } finally {
      setSavingVerify(false);
    }
  };

  const handleDeleteVerification = (filename: string) => {
    setPendingDeleteVerifyFile(filename);
  };

  const confirmDeleteVerification = async () => {
    if (!pendingDeleteVerifyFile) return;
    setDeletingVerifyFile(true);
    try {
      const res = await fetch(`/api/admin/domain-verifications/${encodeURIComponent(pendingDeleteVerifyFile)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        showToast('删除核验文件成功', 'success');
        setPendingDeleteVerifyFile(null);
        fetchVerifications();
      } else {
        const data = await res.json();
        showToast(data.error || '删除失败', 'error');
      }
    } catch {
      showToast('删除核验文件失败', 'error');
    } finally {
      setDeletingVerifyFile(false);
    }
  };

  // System Settings state
  const [systemSettings, setSystemSettings] = useState<Record<string, string>>(
    () => initialSys || { session_expiry: '168h' },
  );
  const [savedSystemSettings, setSavedSystemSettings] = useState<Record<string, string>>(
    () => initialSys || { session_expiry: '168h' },
  );
  const [settingsLoadError, setSettingsLoadError] = useState('');
  // 全局小程序 AppSecret 的输入框内容：后端只回传掩码，因此输入值必须由前端独立持有，
  // 提交时留空即表示「不修改」，避免把掩码写回数据库。
  const [miniappSecretInput, setMiniappSecretInput] = useState('');
  // PayGate 查询签名密钥的输入框内容：后端只回传掩码，独立持有避免掩码覆盖真实密钥。
  const [paygateSecretInput, setPaygateSecretInput] = useState('');
  // 阿里云短信 AccessKey Secret 独立输入状态：后端只回传掩码，留空表示不修改。
  const [smsSecretInput, setSmsSecretInput] = useState('');
  // Cloudflare Turnstile Secret Key 独立输入状态：后端只回传掩码，留空表示不修改。
  const [turnstileSecretInput, setTurnstileSecretInput] = useState('');
  // SMTP 授权码/密码独立输入状态：后端只回传掩码，留空表示不修改。
  const [smtpPasswordInput, setSmtpPasswordInput] = useState('');
  // 在线测试邮件状态
  const [testEmailTo, setTestEmailTo] = useState('');
  const [testingEmail, setTestingEmail] = useState(false);
  const [testEmailFeedback, setTestEmailFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  // 在线测试短信状态
  const [testSmsPhone, setTestSmsPhone] = useState('');
  const [testingSms, setTestingSms] = useState(false);
  const [testSmsFeedback, setTestSmsFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
    paramPreview?: string;
  } | null>(null);
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [customExpiry, setCustomExpiry] = useState(() => {
    const exp = initialSys?.session_expiry || '168h';
    return ['12h', '24h', '72h', '168h', '720h'].includes(exp) ? '' : exp;
  });
  const [expiryOption, setExpiryOption] = useState(() => {
    const exp = initialSys?.session_expiry || '168h';
    return ['12h', '24h', '72h', '168h', '720h'].includes(exp) ? exp : 'custom';
  });

  const fetchSystemSettings = useCallback(async () => {
    try {
      setLoadingSettings(true);
      setSettingsLoadError('');
      const res = await fetch('/api/admin/system-settings', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setSystemSettings(data);
        setSavedSystemSettings(data);
        const expiry = data.session_expiry || '168h';
        if (['12h', '24h', '72h', '168h', '720h'].includes(expiry)) {
          setExpiryOption(expiry);
          setCustomExpiry('');
        } else {
          setExpiryOption('custom');
          setCustomExpiry(expiry);
        }
      } else {
        setSettingsLoadError('获取系统设置失败，已禁用保存按钮以防空默认值覆盖线上配置');
        showToast('获取系统设置失败', 'error');
      }
    } catch {
      setSettingsLoadError('网络异常，无法获取系统设置，已禁用保存按钮以防覆盖线上配置');
      showToast('获取系统设置失败', 'error');
    } finally {
      setLoadingSettings(false);
    }
  }, [showToast]);

  const commitSaveSystemSettings = async (payload: Record<string, string>, tab: SettingTab) => {
    try {
      setSavingSettings(true);
      const res = await fetch('/api/admin/system-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        credentials: 'include',
      });

      if (res.ok) {
        let msg = '系统设置保存成功';
        if (tab === 'security') msg = '会话与安全设置保存成功';
        else if (tab === 'smtp') msg = '邮件服务设置保存成功';
        else if (tab === 'sms') msg = '短信服务设置保存成功';
        else if (tab === 'miniapp') msg = '微信小程序设置保存成功';
        else if (tab === 'paygate') msg = '支付网关 (PayGate) 设置保存成功';
        else if (tab === 'branding') msg = '外观与品牌设置已热更新生效';
        showToast(msg);
        const data = await res.json();
        setSystemSettings((prev) => ({ ...prev, ...data }));
        setSavedSystemSettings((prev) => ({ ...prev, ...data }));
        if (tab === 'branding') {
          await refreshBranding();
        }
        if (tab === 'miniapp') setMiniappSecretInput('');
        if (tab === 'paygate') setPaygateSecretInput('');
        if (tab === 'sms') setSmsSecretInput('');
        if (tab === 'smtp') setSmtpPasswordInput('');
        if (tab === 'security') {
          setTurnstileSecretInput('');
          invalidateCaptchaConfigCache();
        }
      } else {
        const data = await res.json();
        showToast(data.error || '保存系统设置失败', 'error');
      }
    } catch {
      showToast('保存系统设置失败', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveSystemSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (settingsLoadError) return;
    const payload: Record<string, string> = {};

    if (activeTab === 'security') {
      const expiry = expiryOption === 'custom' ? customExpiry.trim() : expiryOption;
      if (!expiry) {
        showToast('有效时长不能为空', 'error');
        return;
      }
      const securityKeys = [
        'auto_consent',
        'force_2fa_all',
        'force_2fa_admin',
        'allow_dynamic_registration',
        'pkce_method_policy',
        'frontend_url',
        'jwt_expiry',
        'additional_cors_origins',
        'max_user_sessions',
        'rate_limit_auth',
        'rate_limit_code',
        'rate_limit_general',
        'adaptive_risk_mode',
        'auth_timing_floor_ms',
        'turnstile_mode',
        'turnstile_appearance',
        'turnstile_site_key',
        'turnstile_hostnames',
      ];
      for (const k of securityKeys) {
        if (systemSettings[k] !== undefined) {
          payload[k] = systemSettings[k];
        }
      }
      payload.session_expiry = expiry;
      const tsSecretTrimmed = turnstileSecretInput.trim();
      if (tsSecretTrimmed) {
        payload.turnstile_secret_key = tsSecretTrimmed;
      }

      const warnings: string[] = [];
      if (payload.force_2fa_all === 'true' && savedSystemSettings.force_2fa_all !== 'true') {
        warnings.push('开启「全员强制两步验证」后，未绑定 2FA 的用户在下次登录时将被强制引导绑定。');
      }
      if (
        payload.frontend_url !== undefined &&
        payload.frontend_url.trim() !== (savedSystemSettings.frontend_url || '').trim()
      ) {
        warnings.push(`变更「门户前端基准地址」为「${payload.frontend_url.trim() || '空'}」可能影响 OAuth 回调与邮件跳转链接。`);
      }
      if (
        payload.allow_dynamic_registration === 'true' &&
        savedSystemSettings.allow_dynamic_registration !== 'true'
      ) {
        warnings.push('开启「允许动态客户端注册」后，外部请求可按策略自动注册临时客户端。');
      }
      if (warnings.length > 0) {
        setDangerConfirm({
          open: true,
          title: '高危安全策略变更确认',
          message: warnings.join(' '),
          confirmLabel: '确认并保存',
          onConfirm: () => {
            setDangerConfirm((prev) => ({ ...prev, open: false }));
            void commitSaveSystemSettings(payload, activeTab);
          },
        });
        return;
      }
    } else if (activeTab === 'smtp') {
      const smtpKeys = [
        'email_provider',
        'smtp_host',
        'smtp_port',
        'smtp_username',
        'smtp_from',
        'smtp_from_name',
        'smtp_helo_host',
        'smtp_logo_url',
      ];
      for (const k of smtpKeys) {
        if (systemSettings[k] !== undefined) {
          payload[k] = systemSettings[k];
        }
      }
      const pwdTrimmed = smtpPasswordInput.trim();
      if (pwdTrimmed) {
        payload.smtp_password = pwdTrimmed;
      }
    } else if (activeTab === 'sms') {
      const provider = normalizeSmsProvider(systemSettings.sms_provider);
      payload.sms_provider = provider;
      payload.sms_access_key = systemSettings.sms_access_key || '';
      payload.sms_sign_name = systemSettings.sms_sign_name || '';
      payload.sms_template_code = systemSettings.sms_template_code || '';
      payload.sms_pnvs_scheme_name = systemSettings.sms_pnvs_scheme_name || '';
      payload.sms_code_expire_minutes = String(
        Math.min(60, Math.max(1, Number.parseInt(systemSettings.sms_code_expire_minutes || '5', 10) || 5)),
      );
      const rawParam = (systemSettings.sms_template_param || '').trim();
      payload.sms_template_param =
        rawParam || (provider === 'aliyun_pnvs' ? DEFAULT_SMS_PNVS_PARAM : DEFAULT_SMS_SINGLE_PARAM);
      const secretTrimmed = smsSecretInput.trim();
      if (secretTrimmed) {
        payload.sms_access_secret = secretTrimmed;
      }
    } else if (activeTab === 'miniapp') {
      payload.wechat_miniapp_app_id = (systemSettings.wechat_miniapp_app_id || '').trim();
      const miniappSecretTrimmed = miniappSecretInput.trim();
      if (miniappSecretTrimmed) {
        payload.wechat_miniapp_app_secret = miniappSecretTrimmed;
      }
    } else if (activeTab === 'paygate') {
      payload.paygate_enabled = systemSettings.paygate_enabled || 'false';
      payload.paygate_base_url = (systemSettings.paygate_base_url || '').trim();
      const paygateSecretTrimmed = paygateSecretInput.trim();
      if (paygateSecretTrimmed) {
        payload.paygate_query_secret = paygateSecretTrimmed;
      }
    } else if (activeTab === 'branding') {
      const brandingKeys = [
        'site_title',
        'brand_name',
        'site_subtitle',
        'site_description',
        'copyright_text',
        'logo_url',
        'favicon_url',
      ];
      for (const k of brandingKeys) {
        payload[k] = (systemSettings[k] ?? '').trim();
      }
    }

    await commitSaveSystemSettings(payload, activeTab);
  };

  // File Upload states
  const [fileV4, setFileV4] = useState<File | null>(null);
  const [fileV6, setFileV6] = useState<File | null>(null);
  const [uploadingV4, setUploadingV4] = useState(false);
  const [uploadingV6, setUploadingV6] = useState(false);

  // IP Database Status states
  interface IPDBInfo {
    exists: boolean;
    size: string;
    updated_at: string;
  }

  interface IPDBStatus {
    v4: IPDBInfo;
    v6: IPDBInfo;
  }

  const [dbStatus, setDbStatus] = useState<IPDBStatus | null>(() => initialDB);
  const [loadingDBStatus, setLoadingDBStatus] = useState(false);

  const fetchDBStatus = useCallback(async () => {
    try {
      setLoadingDBStatus(true);
      const res = await fetch('/api/admin/ip2region/status', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setDbStatus(data);
      } else {
        showToast('获取 IP 数据库状态失败', 'error');
      }
    } catch {
      showToast('获取 IP 数据库状态失败', 'error');
    } finally {
      setLoadingDBStatus(false);
    }
  }, [showToast]);

  const fetchConfigs = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/admin/social-configs', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setConfigs(data || []);
      } else if (res.status === 401) {
        router.replace('/login?redirect=%2Fadmin%2Fsettings');
      } else if (res.status === 403) {
        showToast('无权限访问系统设置', 'error');
        router.replace('/home');
      } else {
        showToast('获取三方登录配置失败', 'error');
      }
    } catch {
      showToast('获取三方登录配置失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [router, showToast]);

  const isCurrentTabDirty = useMemo(() => {
    const eq = (a?: string, b?: string) => (a ?? '') === (b ?? '');
    if (activeTab === 'security') {
      const currentExpiry = expiryOption === 'custom' ? customExpiry.trim() : expiryOption;
      if (currentExpiry !== (savedSystemSettings.session_expiry || '168h')) return true;
      if (turnstileSecretInput.trim()) return true;
      const keys = [
        'auto_consent',
        'force_2fa_all',
        'force_2fa_admin',
        'allow_dynamic_registration',
        'pkce_method_policy',
        'frontend_url',
        'jwt_expiry',
        'additional_cors_origins',
        'max_user_sessions',
        'rate_limit_auth',
        'rate_limit_code',
        'rate_limit_general',
        'adaptive_risk_mode',
        'auth_timing_floor_ms',
        'turnstile_mode',
        'turnstile_appearance',
        'turnstile_site_key',
        'turnstile_hostnames',
      ];
      return keys.some((k) => !eq(systemSettings[k], savedSystemSettings[k]));
    }
    if (activeTab === 'smtp') {
      if (smtpPasswordInput.trim()) return true;
      const keys = [
        'email_provider',
        'smtp_host',
        'smtp_port',
        'smtp_username',
        'smtp_from',
        'smtp_from_name',
        'smtp_helo_host',
        'smtp_logo_url',
      ];
      return keys.some((k) => !eq(systemSettings[k], savedSystemSettings[k]));
    }
    if (activeTab === 'sms') {
      if (smsSecretInput.trim()) return true;
      const keys = [
        'sms_provider',
        'sms_access_key',
        'sms_sign_name',
        'sms_template_code',
        'sms_pnvs_scheme_name',
        'sms_code_expire_minutes',
        'sms_template_param',
      ];
      return keys.some((k) => !eq(systemSettings[k], savedSystemSettings[k]));
    }
    if (activeTab === 'miniapp') {
      return Boolean(miniappSecretInput.trim()) || !eq(systemSettings.wechat_miniapp_app_id, savedSystemSettings.wechat_miniapp_app_id);
    }
    if (activeTab === 'paygate') {
      return (
        Boolean(paygateSecretInput.trim()) ||
        !eq(systemSettings.paygate_enabled, savedSystemSettings.paygate_enabled) ||
        !eq(systemSettings.paygate_base_url, savedSystemSettings.paygate_base_url)
      );
    }
    if (activeTab === 'branding') {
      const keys = [
        'site_title',
        'brand_name',
        'site_subtitle',
        'site_description',
        'copyright_text',
        'logo_url',
        'favicon_url',
      ];
      return keys.some((k) => !eq(systemSettings[k], savedSystemSettings[k]));
    }
    if (activeTab === 'verifications') {
      return (
        appLinks.assetlinks_json !== savedAppLinks.assetlinks_json ||
        appLinks.apple_app_site_association !== savedAppLinks.apple_app_site_association
      );
    }
    return false;
  }, [
    activeTab,
    appLinks,
    customExpiry,
    expiryOption,
    miniappSecretInput,
    paygateSecretInput,
    savedAppLinks,
    savedSystemSettings,
    smsSecretInput,
    smtpPasswordInput,
    systemSettings,
    turnstileSecretInput,
  ]);

  useEffect(() => {
    if (!isCurrentTabDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isCurrentTabDirty]);

  const applyTabChange = useCallback(
    (newTab: SettingTab) => {
      setActiveTab(newTab);
      const nextParams = new URLSearchParams(searchParams.toString());
      nextParams.set('tab', newTab);
      router.replace(`/admin/settings?${nextParams.toString()}`, { scroll: false });
      if (newTab === 'security' || newTab === 'branding' || newTab === 'smtp' || newTab === 'sms' || newTab === 'miniapp' || newTab === 'paygate') {
        void fetchSystemSettings();
      } else if (newTab === 'verifications') {
        void fetchVerifications();
        void fetchAppLinks();
      }
    },
    [fetchAppLinks, fetchSystemSettings, fetchVerifications, router, searchParams],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchConfigs();
      void fetchSystemSettings();
      if (activeTab === 'verifications') {
        void fetchVerifications();
        void fetchAppLinks();
      }
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchConfigs, fetchSystemSettings, fetchAppLinks]);

  useEffect(() => {
    if (activeTab === 'ip2region') {
      const timer = setTimeout(() => {
        void fetchDBStatus();
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [activeTab, fetchDBStatus]);

  const handleEditClick = (config: SocialConfig) => {
    setShowHelp(false);
    setEditModal({
      open: true,
      config: { ...config, client_secret: '', private_key_pem: '' },
      wechatMpConfig: null,
    });
  };

  const handleWechatEditClick = (wechatCfg: SocialConfig, wechatMpCfg: SocialConfig) => {
    setShowHelp(false);
    setWechatTab('wechat');
    setEditModal({
      open: true,
      config: { ...wechatCfg, client_secret: '' },
      wechatMpConfig: { ...wechatMpCfg, client_secret: '' },
    });
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editModal.config) return;

    const isWechatCombined = editModal.wechatMpConfig !== null;
    const targetConfig =
      isWechatCombined && wechatTab === 'wechat_mp' ? editModal.wechatMpConfig : editModal.config;
    if (!targetConfig) return;

    const targetPayload: Record<string, unknown> = {
      ...targetConfig,
      client_id: targetConfig.client_id.trim(),
      redirect_url: targetConfig.redirect_url.trim(),
    };
    if (!targetConfig.client_secret.trim()) {
      delete targetPayload.client_secret;
    }
    if (!targetConfig.private_key_pem?.trim()) {
      delete targetPayload.private_key_pem;
    }

    try {
      setSaving(true);
      const res = await fetch(`/api/admin/social-configs/${targetConfig.provider}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(targetPayload),
        credentials: 'include',
      });

      if (res.ok) {
        showToast(`成功更新 ${providerMetadata[targetConfig.provider]?.name || targetConfig.provider} 配置`);
        if (!isWechatCombined) {
          setEditModal({ open: false, config: null, wechatMpConfig: null });
        }
        await fetchConfigs();
        if (isWechatCombined) {
          setEditModal((prev) => {
            if (!prev.config) return prev;
            if (targetConfig.provider === 'wechat') {
              return { ...prev, config: { ...prev.config, client_secret: '', has_secret: prev.config.has_secret || Boolean(targetConfig.client_secret.trim()) } };
            }
            return {
              ...prev,
              wechatMpConfig: prev.wechatMpConfig
                ? { ...prev.wechatMpConfig, client_secret: '', has_secret: prev.wechatMpConfig.has_secret || Boolean(targetConfig.client_secret.trim()) }
                : null,
            };
          });
        }
      } else {
        const data = await res.json();
        showToast(data.error || '保存配置失败', 'error');
      }
    } catch {
      showToast('保存配置失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleUploadXDB = async (type: 'v4' | 'v6') => {
    const file = type === 'v4' ? fileV4 : fileV6;
    if (!file) {
      showToast('请先选择要上传的 .xdb 文件', 'error');
      return;
    }

    const setUploading = type === 'v4' ? setUploadingV4 : setUploadingV6;
    const clearFile = type === 'v4' ? () => setFileV4(null) : () => setFileV6(null);

    try {
      setUploading(true);
      const formData = new FormData();
      formData.append('file', file);
      formData.append('type', type);

      const res = await fetch('/api/admin/ip2region/upload', {
        method: 'POST',
        body: formData,
        credentials: 'include',
      });

      if (res.ok) {
        showToast(`IPv${type === 'v4' ? '4' : '6'} ip2region 数据库上传成功！`);
        clearFile();
        fetchDBStatus();
      } else {
        const data = await res.json();
        showToast(data.error || '数据库上传失败', 'error');
      }
    } catch {
      showToast('数据库上传请求失败', 'error');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="flex flex-col gap-5" data-ptr-ignore="true">
      {/* Toast Notification */}
      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast(null)}
        />
      )}

      {/* Header */}
      <PageHeadPortal>
        <div className="pb-1">
          <div className="flex flex-wrap items-center gap-2">
            <MobileBackButton href="/admin" />
            <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
              系统策略与生态配置
            </h1>
            <Badge variant="success">系统治理</Badge>
          </div>
          <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
            管理第三方 OAuth 凭证、安全防御策略、通信通道与离线 IP 地理数据库
          </p>
        </div>
      </PageHeadPortal>

      <ModulesPortal>
        <InfoModule
          title="安全建议"
          items={[
            { icon: 'lucide:lock-keyhole', hue: 'accent', text: <span>密码策略至少 <strong>3 类字符</strong></span> },
            { icon: 'lucide:timer-off', hue: 'warn', text: <span>登录失败锁定防<strong>暴力破解</strong></span> },
            { icon: 'lucide:mail-check', hue: 'accent', text: <span>SMTP/短信密钥 <strong>AES-256-GCM</strong> 加密存储</span> },
          ]}
        />
        <LinksModule
          title="相关操作"
          links={[
            { href: '/admin/logs', icon: 'lucide:scroll-text', hue: 'accent', label: <span>查看<strong>审计日志</strong></span> },
            { href: '/admin/users', icon: 'lucide:users', hue: 'accent', label: <span>管理<strong>用户</strong></span> },
          ]}
        />
      </ModulesPortal>

      {/* Segmented Bar */}
      <div>
        <SegmentedControl<SettingTab>
          wrap
          options={[
            {
              key: 'oauth',
              label: '三方登录生态',
              icon: <Icon icon="lucide:share-2" width={14} height={14} />,
            },
            {
              key: 'branding',
              label: '外观与品牌',
              icon: <Icon icon="lucide:palette" width={14} height={14} />,
            },
            {
              key: 'security',
              label: '会话与安全策略',
              icon: <Icon icon="lucide:shield" width={14} height={14} />,
            },
            {
              key: 'smtp',
              label: '邮件服务 (SMTP)',
              icon: <Icon icon="lucide:mail" width={14} height={14} />,
            },
            {
              key: 'sms',
              label: '短信服务 (SMS)',
              icon: <Icon icon="lucide:message-square" width={14} height={14} />,
            },
            {
              key: 'miniapp',
              label: '微信小程序',
              icon: <Icon icon="simple-icons:wechat" width={14} height={14} />,
            },
            {
              key: 'paygate',
              label: '支付网关 (PayGate)',
              icon: <Icon icon="lucide:wallet" width={14} height={14} />,
            },
            {
              key: 'verifications',
              label: '域名与 App 核验',
              icon: <Icon icon="lucide:globe" width={14} height={14} />,
            },
            {
              key: 'ip2region',
              label: 'IP 数据库',
              icon: <Icon icon="lucide:database" width={14} height={14} />,
            },
          ]}
          value={activeTab}
          onChange={(newTab) => {
            if (newTab === activeTab) return;
            if (isCurrentTabDirty) {
              setPendingTab(newTab);
              return;
            }
            applyTabChange(newTab);
          }}
        />
      </div>

      {/* Content */}
      {activeTab === 'oauth' && (
        <div key="oauth" className="anim-tab-panel">
          {loading ? (
            <SettingsGridSkeleton count={8} />
          ) : (
            <div className="grid grid-cols-1 gap-3.5 @2xl:grid-cols-2">
              {(() => {
                const wechatCfg = configs.find((c) => c.provider === 'wechat') || ({
                  provider: 'wechat',
                  client_id: '',
                  client_secret: '',
                  redirect_url: '',
                  is_active: false,
                  updated_at: new Date().toISOString(),
                } as SocialConfig);
                const wechatMpCfg = configs.find((c) => c.provider === 'wechat_mp') || ({
                  provider: 'wechat_mp',
                  client_id: '',
                  client_secret: '',
                  redirect_url: '',
                  is_active: false,
                  updated_at: new Date().toISOString(),
                } as SocialConfig);
                const otherConfigs = configs.filter((c) => c.provider !== 'wechat' && c.provider !== 'wechat_mp');

                const list = [...otherConfigs];
                const originalWechatIndex = configs.findIndex((c) => c.provider === 'wechat');
                list.splice(originalWechatIndex >= 0 ? originalWechatIndex : 0, 0, {
                  provider: 'wechat_combined',
                  client_id: '',
                  client_secret: '',
                  redirect_url: '',
                  is_active: wechatCfg.is_active || wechatMpCfg.is_active,
                  updated_at: wechatCfg.updated_at > wechatMpCfg.updated_at ? wechatCfg.updated_at : wechatMpCfg.updated_at,
                } as SocialConfig);

                list.sort((a, b) => {
                  if (a.provider === 'wechat_combined') return -1;
                  if (b.provider === 'wechat_combined') return 1;
                  if (a.provider === 'qq') return -1;
                  if (b.provider === 'qq') return 1;
                  return a.provider.localeCompare(b.provider);
                });

                return list.map((c) => {
                  if (c.provider === 'wechat_combined') {
                    const hasPC = wechatCfg?.client_id;
                    const hasMP = wechatMpCfg?.client_id;
                    let subtitle = '未配置';
                    if (hasPC && hasMP) {
                      subtitle = `网页扫码: ${wechatCfg.client_id.substring(0, 8)}... | 服务号: ${wechatMpCfg.client_id.substring(0, 8)}...`;
                    } else if (hasPC) {
                      subtitle = `网页扫码: ${wechatCfg.client_id.substring(0, 15)}...`;
                    } else if (hasMP) {
                      subtitle = `服务号: ${wechatMpCfg.client_id.substring(0, 15)}...`;
                    }
                    const isAnyActive = (wechatCfg?.is_active && hasPC) || (wechatMpCfg?.is_active && hasMP);

                    return (
                      <Card
                        key="wechat_combined"
                        variant="interactive"
                        padding="sm"
                        onClick={() => handleWechatEditClick(wechatCfg, wechatMpCfg)}
                        className="flex items-center justify-between gap-3 p-4"
                      >
                        <div className="flex min-w-0 items-center gap-3.5">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-sm)] bg-[var(--bg-sunken)]">
                            <Icon icon="simple-icons:wechat" width={22} style={{ color: 'var(--brand-wechat)' }} />
                          </div>
                          <div className="min-w-0">
                            <h3 className="text-[15px] font-semibold text-[var(--ink-1)]">微信</h3>
                            <p className="tnum mt-0.5 max-w-[230px] truncate text-[12px] text-[var(--ink-3)]" title={subtitle}>
                              {subtitle}
                            </p>
                          </div>
                        </div>
                        <Badge variant={isAnyActive ? 'success' : 'default'}>
                          {isAnyActive ? '已启用' : '未启用'}
                        </Badge>
                      </Card>
                    );
                  }

                  const meta = providerMetadata[c.provider] || {
                    name: c.provider.toUpperCase(),
                    icon: <Icon icon="lucide:link-2" width={20} height={20} />,
                    color: 'var(--ink-3)',
                  };
                  return (
                    <Card
                      key={c.provider}
                      variant="interactive"
                      padding="sm"
                      onClick={() => handleEditClick(c)}
                      className="flex items-center justify-between gap-3 p-4"
                    >
                      <div className="flex min-w-0 items-center gap-3.5">
                        <div
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-sm)] bg-[var(--bg-sunken)]"
                          style={{ color: meta.color }}
                        >
                          {meta.icon}
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-[15px] font-semibold text-[var(--ink-1)]">{meta.name}</h3>
                          <p className="tnum mt-0.5 max-w-[210px] truncate text-[12px] text-[var(--ink-3)]">
                            {c.client_id ? `Client ID: ${c.client_id.substring(0, 15)}...` : '未配置'}
                          </p>
                        </div>
                      </div>
                      <Badge variant={c.is_active && c.client_id ? 'success' : 'default'}>
                        {c.is_active && c.client_id ? '已启用' : '未启用'}
                      </Badge>
                    </Card>
                  );
                });
              })()}
            </div>
          )}
        </div>
      )}

      {activeTab === 'ip2region' && (
        <div key="ip2region" className="anim-tab-panel">
          <Card>
            <h2 className="mb-1.5 text-[17px] font-semibold text-[var(--ink-1)]">
              ip2region 数据库上传 (.xdb)
            </h2>
            <p className="mb-5 text-[13.5px] text-[var(--ink-2)]">
              系统利用 ip2region 数据库实现审计日志中客户端 IP 地址到具体城市的离线解析。管理员可以在这里手动上传新的 xdb 数据库文件进行热更新。
            </p>

            <div className="mb-6 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-4">
              <h3 className="mb-3 text-[14px] font-semibold text-[var(--ink-1)]">当前数据库状态</h3>
              {loadingDBStatus ? (
                <div aria-busy="true" className="grid grid-cols-1 gap-5 @lg:grid-cols-2">
                  <div className="space-y-2">
                    <Skeleton variant="text" width="128px" height="14px" />
                    <Skeleton variant="text" width="164px" height="12px" />
                  </div>
                  <div className="space-y-2">
                    <Skeleton variant="text" width="128px" height="14px" />
                    <Skeleton variant="text" width="164px" height="12px" />
                  </div>
                </div>
              ) : dbStatus ? (
                <div className="grid grid-cols-1 gap-5 @lg:grid-cols-2">
                  {/* IPv4 Status */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-medium text-[var(--ink-1)]">IPv4 数据库:</span>
                      <Badge variant={dbStatus.v4.exists ? 'success' : 'default'}>
                        {dbStatus.v4.exists ? '已上传' : '未检测到'}
                      </Badge>
                    </div>
                    {dbStatus.v4.exists && (
                      <>
                        <div className="tnum text-[12px] text-[var(--ink-3)]">
                          文件大小: <span className="text-[var(--ink-1)]">{dbStatus.v4.size}</span>
                        </div>
                        <div className="tnum text-[12px] text-[var(--ink-3)]">
                          更新时间: <span className="text-[var(--ink-1)]">{dbStatus.v4.updated_at}</span>
                        </div>
                      </>
                    )}
                  </div>

                  {/* IPv6 Status */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-medium text-[var(--ink-1)]">IPv6 数据库:</span>
                      <Badge variant={dbStatus.v6.exists ? 'success' : 'default'}>
                        {dbStatus.v6.exists ? '已上传' : '未检测到'}
                      </Badge>
                    </div>
                    {dbStatus.v6.exists && (
                      <>
                        <div className="tnum text-[12px] text-[var(--ink-3)]">
                          文件大小: <span className="text-[var(--ink-1)]">{dbStatus.v6.size}</span>
                        </div>
                        <div className="tnum text-[12px] text-[var(--ink-3)]">
                          更新时间: <span className="text-[var(--ink-1)]">{dbStatus.v6.updated_at}</span>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="text-[13px] text-[var(--ink-3)]">无法获取数据库状态</div>
              )}
            </div>

            <div className="mb-6 border-t border-[var(--border-hairline)]" />

            {/* IPv4 Database */}
            <div className="mb-7">
              <h3 className="mb-1 text-[15px] font-semibold text-[var(--ink-1)]">
                IPv4 数据库 (base_full_v4.xdb)
              </h3>
              <p className="mb-3 text-[12px] text-[var(--ink-3)]">
                用于解析客户端 IPv4 地址的归属地信息。
              </p>

              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  type="file"
                  accept=".xdb"
                  id="v4-upload"
                  className="hidden"
                  onChange={(e) => setFileV4(e.target.files?.[0] || null)}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<Icon icon="lucide:folder-open" width={14} height={14} />}
                  onClick={() => document.getElementById('v4-upload')?.click()}
                >
                  选择 v4 文件
                </Button>
                <span className="text-[13px] text-[var(--ink-2)]">
                  {fileV4 ? fileV4.name : '未选择文件'}
                </span>

                {fileV4 && (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => handleUploadXDB('v4')}
                    loading={uploadingV4}
                  >
                    上传 IPv4 DB
                  </Button>
                )}
              </div>
            </div>

            {/* IPv6 Database */}
            <div>
              <h3 className="mb-1 text-[15px] font-semibold text-[var(--ink-1)]">
                IPv6 数据库 (base_full_v6.xdb)
              </h3>
              <p className="mb-3 text-[12px] text-[var(--ink-3)]">
                用于解析客户端 IPv6 地址的归属地信息。
              </p>

              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  type="file"
                  accept=".xdb"
                  id="v6-upload"
                  className="hidden"
                  onChange={(e) => setFileV6(e.target.files?.[0] || null)}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<Icon icon="lucide:folder-open" width={14} height={14} />}
                  onClick={() => document.getElementById('v6-upload')?.click()}
                >
                  选择 v6 文件
                </Button>
                <span className="text-[13px] text-[var(--ink-2)]">
                  {fileV6 ? fileV6.name : '未选择文件'}
                </span>

                {fileV6 && (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => handleUploadXDB('v6')}
                    loading={uploadingV6}
                  >
                    上传 IPv6 DB
                  </Button>
                )}
              </div>
            </div>
          </Card>
        </div>
      )}

      {activeTab === 'verifications' && (
        <div className="flex flex-col gap-5">
          <Card>
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-[17px] font-semibold text-[var(--ink-1)]">
                  域名业务核验文件 (TXT Verification)
                </h2>
                <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--ink-3)]">
                  配置微信小程序、微信公众号、开放平台或第三方平台要求的 <code className="font-mono">.txt</code> 域名所有权核验文件。
                  配置后，请求 <code className="font-mono">GET /{`{filename}`}.txt</code> 将直接返回对应的校验字符串，无需手动上传文件至服务器。
                </p>
              </div>
              <Button
                type="button"
                variant="primary"
                size="sm"
                icon={<Icon icon="lucide:plus" width={14} height={14} />}
                onClick={() => {
                  setIsEditingVerify(false);
                  setVerifyForm({ filename: '', content: '' });
                  setShowVerifyModal(true);
                }}
              >
                新增核验文件
              </Button>
            </div>

            {loadingVerifications ? (
              <div aria-busy="true" className="space-y-2.5 py-2">
                <Skeleton variant="rectangular" width="100%" height="56px" borderRadius="12px" />
                <Skeleton variant="rectangular" width="100%" height="56px" borderRadius="12px" />
              </div>
            ) : verifications.length === 0 ? (
              <div className="rounded-[var(--rad-sm)] border border-dashed border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-4">
                <EmptyState
                  size="md"
                  title="暂未配置任何域名核验文件"
                  description="如果微信或第三方平台提示需要放置校验 txt 文件，请点击下方按钮快速配置。"
                  action={
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setIsEditingVerify(false);
                        setVerifyForm({ filename: '', content: '' });
                        setShowVerifyModal(true);
                      }}
                    >
                      添加第一个核验文件
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
                {verifications.map((item) => (
                  <VerificationListItem
                    key={item.filename}
                    item={item}
                    onTest={() => window.open(`/${item.filename}`, '_blank', 'noopener,noreferrer')}
                    onEdit={() => {
                      setIsEditingVerify(true);
                      setVerifyForm({ filename: item.filename, content: item.content });
                      setShowVerifyModal(true);
                    }}
                    onDelete={() => handleDeleteVerification(item.filename)}
                  />
                ))}
              </div>
            )}
          </Card>

          <Card>
            <div className="mb-4">
              <h2 className="text-[17px] font-semibold text-[var(--ink-1)]">
                移动端应用关联配置 (App Links / Universal Links)
              </h2>
              <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--ink-3)]">
                托管 Android <code className="font-mono">/.well-known/assetlinks.json</code> 与 iOS{' '}
                <code className="font-mono">/.well-known/apple-app-site-association</code>，使移动系统信任当前域名并无弹窗直接唤起您的原生 App（同样支持 Android Credential Manager 通行密钥域名绑定）。留空保存即停用对应端点（返回 404）。
              </p>
            </div>

            {loadingAppLinks ? (
              <div aria-busy="true" className="space-y-4 py-2">
                <Skeleton variant="text" width="180px" height="16px" />
                <Skeleton variant="rectangular" width="100%" height="140px" borderRadius="12px" />
                <Skeleton variant="text" width="180px" height="16px" />
                <Skeleton variant="rectangular" width="100%" height="120px" borderRadius="12px" />
              </div>
            ) : (
              <form onSubmit={handleSaveAppLinks} className="flex flex-col gap-5">
                {/* Android Digital Asset Links */}
                <div>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-1)]">
                        <span>Android Digital Asset Links</span>
                        <Badge variant={appLinks.assetlinks_json.trim() ? 'success' : 'default'}>
                          {appLinks.assetlinks_json.trim() ? '已配置' : '未启用'}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                        访问路径 <code className="font-mono">GET /.well-known/assetlinks.json</code>（需填合法 JSON 数组，替换 <code className="font-mono">package_name</code> 与发布签名 SHA-256 指纹）
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          setAppLinks((prev) => ({ ...prev, assetlinks_json: ASSETLINKS_TEMPLATE }))
                        }
                      >
                        填入示例模板
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        icon={<Icon icon="lucide:external-link" width={13} height={13} />}
                        onClick={() => window.open('/.well-known/assetlinks.json', '_blank', 'noopener,noreferrer')}
                      >
                        测试访问
                      </Button>
                    </div>
                  </div>
                  <textarea
                    className="min-h-[168px] w-full rounded-[var(--rad-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2.5 font-mono text-[12px] leading-relaxed text-[var(--ink-1)] outline-none placeholder:text-[var(--ink-3)] focus-visible:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-1"
                    placeholder="留空则停用 /.well-known/assetlinks.json；如需启用请填入 JSON 数组（可点击右上角“填入示例模板”）"
                    value={appLinks.assetlinks_json}
                    onChange={(e) =>
                      setAppLinks((prev) => ({ ...prev, assetlinks_json: e.target.value }))
                    }
                    spellCheck={false}
                  />
                </div>

                <div className="border-t border-[var(--border-hairline)]" />

                {/* iOS Universal Links */}
                <div>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-1)]">
                        <span>iOS Universal Links (AASA)</span>
                        <Badge variant={appLinks.apple_app_site_association.trim() ? 'success' : 'default'}>
                          {appLinks.apple_app_site_association.trim() ? '已配置' : '未启用'}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                        访问路径 <code className="font-mono">GET /.well-known/apple-app-site-association</code>（需填合法 JSON 对象，替换 <code className="font-mono">TEAMID.bundleId</code>）
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          setAppLinks((prev) => ({
                            ...prev,
                            apple_app_site_association: AASA_TEMPLATE,
                          }))
                        }
                      >
                        填入示例模板
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        icon={<Icon icon="lucide:external-link" width={13} height={13} />}
                        onClick={() => window.open('/.well-known/apple-app-site-association', '_blank', 'noopener,noreferrer')}
                      >
                        测试访问
                      </Button>
                    </div>
                  </div>
                  <textarea
                    className="min-h-[150px] w-full rounded-[var(--rad-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2.5 font-mono text-[12px] leading-relaxed text-[var(--ink-1)] outline-none placeholder:text-[var(--ink-3)] focus-visible:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-1"
                    placeholder="留空则停用 /.well-known/apple-app-site-association；如需启用请填入 JSON 对象（可点击右上角“填入示例模板”）"
                    value={appLinks.apple_app_site_association}
                    onChange={(e) =>
                      setAppLinks((prev) => ({
                        ...prev,
                        apple_app_site_association: e.target.value,
                      }))
                    }
                    spellCheck={false}
                  />
                </div>

                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    type="submit"
                    loading={savingAppLinks}
                    disabled={savingAppLinks || Boolean(appLinksLoadError)}
                  >
                    保存应用关联配置
                  </Button>
                </div>
                {appLinksLoadError && (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--err)]"
                  >
                    <span>{appLinksLoadError}</span>
                    <Button type="button" variant="secondary" size="sm" onClick={() => void fetchAppLinks()}>
                      重试加载
                    </Button>
                  </div>
                )}
              </form>
            )}
          </Card>
        </div>
      )}

      {activeTab === 'security' && (
        <div key="security" className="anim-tab-panel">
          {loadingSettings ? (
            <SettingsFormSkeleton fields={4} />
          ) : (
            <form onSubmit={handleSaveSystemSettings} className="flex flex-col gap-5">
              {/* Card 1: Core Authentication & OAuth Policy */}
              <Card>
                <h3 className="mb-1 text-[16px] font-semibold text-[var(--ink-1)]">
                  核心认证与授权策略 (Authentication &amp; OAuth Policy)
                </h3>
                <p className="mb-4 text-[12.5px] text-[var(--ink-3)]">
                  配置 SSO 应用登录的授权模式以及多因素身份验证 (2FA) 的全局强制规则。
                </p>

                {/* Section 1.1: OAuth Consent Policy */}
                <div className="mb-5">
                  <div className="mb-2.5">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-1)]">
                      <Icon icon="lucide:shield-check" width={15} height={15} className="text-[var(--accent)]" />
                      应用登录二次授权策略 (OAuth Consent Screen)
                    </div>
                    <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                      控制用户使用 SSO 登录通用应用或微信小程序时，是否需要弹出二次授权确认页面。
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-2">
                    <PolicyChoiceCard
                      isSelected={systemSettings.auto_consent === 'true'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, auto_consent: 'true' }))}
                      icon={<Icon icon="lucide:zap" width={18} height={18} />}
                      title="免二次授权 (自动静默登录)"
                      badgeText="推荐"
                      badgeVariant="success"
                      description="登录 SSO 后访问任何应用或小程序均自动通过授权，直接秒级进入，不弹确认页。"
                    />

                    <PolicyChoiceCard
                      isSelected={systemSettings.auto_consent !== 'true'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, auto_consent: 'false' }))}
                      icon={<Icon icon="lucide:shield-check" width={18} height={18} />}
                      title="需用户手动确认 (标准 OAuth)"
                      badgeText="标准模式"
                      badgeVariant="default"
                      description="用户首次登录未授权的应用时跳转 Consent 确认页，需手动点击“允许”方可登录。"
                    />
                  </div>
                </div>

                {/* Section 1.2: 2FA Enforcement Policy */}
                <div className="mb-5">
                  <div className="mb-2.5">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-1)]">
                      <Icon icon="lucide:key-round" width={15} height={15} className="text-[var(--accent)]" />
                      双重身份验证 (2FA) 强制规则
                    </div>
                    <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                      配置全站用户或管理员在登录时是否必须绑定并验证 2FA（如 TOTP、邮箱、短信验证码）。
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 @lg:grid-cols-3">
                    <PolicyChoiceCard
                      isSelected={systemSettings.force_2fa_all !== 'true' && systemSettings.force_2fa_admin !== 'true'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, force_2fa_all: 'false', force_2fa_admin: 'false' }))}
                      icon={<Icon icon="lucide:user-check" width={16} height={16} />}
                      title="自愿开启 (不强制)"
                      description="用户可在个人中心自由绑定"
                      layout="horizontal"
                    />

                    <PolicyChoiceCard
                      isSelected={systemSettings.force_2fa_admin === 'true' && systemSettings.force_2fa_all !== 'true'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, force_2fa_all: 'false', force_2fa_admin: 'true' }))}
                      icon={<Icon icon="lucide:shield-alert" width={16} height={16} />}
                      title="仅管理员强制 2FA"
                      description="普通用户自愿，管理员必绑"
                      layout="horizontal"
                    />

                    <PolicyChoiceCard
                      isSelected={systemSettings.force_2fa_all === 'true'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, force_2fa_all: 'true', force_2fa_admin: 'false' }))}
                      icon={<Icon icon="lucide:lock" width={16} height={16} />}
                      title="全体用户强制 2FA"
                      description="所有账号登录均必须验证"
                      layout="horizontal"
                    />
                  </div>
                </div>

                {/* Section 1.3: Dynamic Client Registration (RFC 7591) */}
                <div className="mb-5">
                  <div className="mb-2.5">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-1)]">
                      <Icon icon="lucide:plug-zap" width={15} height={15} className="text-[var(--accent)]" />
                      动态客户端注册 (Dynamic Client Registration · RFC 7591)
                    </div>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--ink-3)]">
                      开启后，MCP 客户端、自助接入的 AI Agent 等可通过{' '}
                      <code className="font-mono text-[var(--ink-2)]">POST /api/oauth/register</code> 自助注册 OAuth 客户端，无需管理员手动创建。
                      <strong className="ml-1 font-medium text-[var(--err)]">
                        开放注册端点存在被滥用刷客户端的风险
                      </strong>
                      ，请仅在可信网络或配合限流时开启。
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-2">
                    <PolicyChoiceCard
                      isSelected={systemSettings.allow_dynamic_registration !== 'true'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, allow_dynamic_registration: 'false' }))}
                      icon={<Icon icon="lucide:shield-off" width={18} height={18} />}
                      title="关闭（默认）"
                      badgeText="推荐"
                      badgeVariant="success"
                      description="仅管理员可在「应用管理」手动创建客户端，注册端点返回 403。"
                    />
                    <PolicyChoiceCard
                      isSelected={systemSettings.allow_dynamic_registration === 'true'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, allow_dynamic_registration: 'true' }))}
                      icon={<Icon icon="lucide:plug-zap" width={18} height={18} />}
                      title="开启自助注册"
                      badgeText="谨慎"
                      badgeVariant="warning"
                      description="任何客户端均可调用注册端点自助获取 client_id，端点受登录限流保护。"
                    />
                  </div>
                </div>

                {/* Section 1.4: PKCE Verification Method Policy (RFC 7636) */}
                <div>
                  <div className="mb-2.5">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-1)]">
                      <Icon icon="lucide:shield-check" width={15} height={15} className="text-[var(--accent)]" />
                      PKCE 校验方式策略 (PKCE · RFC 7636)
                    </div>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--ink-3)]">
                      控制客户端携带 PKCE 参数时允许的算法，并实时同步至 Discovery 元数据的{' '}
                      <code className="font-mono text-[var(--ink-2)]">code_challenge_methods_supported</code>；未传 PKCE 的存量应用不受影响。
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-2">
                    <PolicyChoiceCard
                      isSelected={systemSettings.pkce_method_policy !== 'allow_plain'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, pkce_method_policy: 's256_only' }))}
                      icon={<Icon icon="lucide:shield-check" width={18} height={18} />}
                      title="仅允许 S256（默认）"
                      badgeText="推荐"
                      badgeVariant="success"
                      description="符合 OAuth 2.1 / RFC 9700 安全最佳实践，仅接受 SHA-256 摘要校验，禁用明文 plain，防止授权码链路泄漏明文校验值。"
                    />
                    <PolicyChoiceCard
                      isSelected={systemSettings.pkce_method_policy === 'allow_plain'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, pkce_method_policy: 'allow_plain' }))}
                      icon={<Icon icon="lucide:shield-alert" width={18} height={18} />}
                      title="兼容 plain 模式（S256 + plain）"
                      badgeText="兼容旧端"
                      badgeVariant="warning"
                      description="优先支持 S256，同时向后兼容不支持 SHA-256 的老旧客户端使用明文 plain（含省略 method 参数默认按 plain 处理）。"
                    />
                  </div>
                </div>
              </Card>

              {/* Card 2: Domain & Network Settings */}
              <Card>
                <h3 className="mb-1 text-[16px] font-semibold text-[var(--ink-1)]">
                  域名与网络访问配置 (Domain &amp; CORS Configuration)
                </h3>
                <p className="mb-4 text-[12.5px] text-[var(--ink-3)]">
                  配置前端门户的可信访问地址、JWT Token 有效时长以及跨域调用白名单。
                </p>

                <div className="mb-4 grid grid-cols-1 gap-4 @lg:grid-cols-2">
                  <Input
                    label="前端门户 URL (Frontend URL)"
                    placeholder="例如 http://localhost:3000 或 https://sso.example.com"
                    value={systemSettings.frontend_url || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, frontend_url: e.target.value }))}
                    autoComplete="off"
                    required
                  />
                  <Input
                    label="JWT Token 有效时长 (JWT Expiry)"
                    placeholder="例如 15m, 1h, 2h 等"
                    value={systemSettings.jwt_expiry || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, jwt_expiry: e.target.value }))}
                    autoComplete="off"
                    required
                  />
                </div>

                <Input
                  label="额外 CORS 跨域白名单 (CORS Origins)"
                  placeholder="逗号分隔，例如 https://app1.com,https://app2.com"
                  value={systemSettings.additional_cors_origins || ''}
                  onChange={(e) => setSystemSettings((prev) => ({ ...prev, additional_cors_origins: e.target.value }))}
                  autoComplete="off"
                />
              </Card>

              {/* Card 3: Session & Concurrency Control */}
              <Card>
                <h3 className="mb-1 text-[16px] font-semibold text-[var(--ink-1)]">
                  会话与并发控制 (Session &amp; Concurrency Control)
                </h3>
                <p className="mb-4 text-[12.5px] text-[var(--ink-3)]">
                  控制用户单次登录后的会话保持时长，以及允许同时在线的最大活动设备数。
                </p>

                <div className="mb-4">
                  <div className="mb-2 text-[13px] font-medium text-[var(--ink-1)]">
                    单次登录会话有效时长 (Session Expiry)
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 @lg:grid-cols-3">
                    {[
                      { val: '12h', label: '12 小时' },
                      { val: '24h', label: '24 小时 (1 天)' },
                      { val: '72h', label: '72 小时 (3 天)' },
                      { val: '168h', label: '168 小时 (7 天)' },
                      { val: '720h', label: '720 小时 (30 天)' },
                      { val: 'custom', label: '自定义' },
                    ].map((opt) => (
                      <label
                        key={opt.val}
                        className={`flex cursor-pointer items-center gap-2 rounded-[var(--rad-sm)] border px-3 py-2.5 text-[13px] transition-colors ${
                          expiryOption === opt.val
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--ink-1)]'
                            : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="expiry_opt"
                          checked={expiryOption === opt.val}
                          onChange={() => setExpiryOption(opt.val)}
                          className="h-3.5 w-3.5 accent-[var(--accent)]"
                        />
                        <span className="tnum">{opt.label}</span>
                      </label>
                    ))}
                  </div>

                  {expiryOption === 'custom' && (
                    <div className="mt-3 max-w-[320px]">
                      <Input
                        label="自定义时长"
                        placeholder="例如 48h, 336h 等"
                        value={customExpiry}
                        onChange={(e) => setCustomExpiry(e.target.value)}
                        required
                      />
                    </div>
                  )}
                </div>

                <div className="max-w-[320px]">
                  <Input
                    label="用户最大活动会话数上限 (Max Sessions)"
                    placeholder="默认 10"
                    type="number"
                    min="1"
                    value={systemSettings.max_user_sessions || '10'}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, max_user_sessions: e.target.value }))}
                    required
                  />
                </div>
              </Card>

              {/* Card 4: API Rate Limiting */}
              <Card>
                <h3 className="mb-1 text-[16px] font-semibold text-[var(--ink-1)]">
                  API 安全与请求限流 (API Rate Limiting)
                </h3>
                <p className="mb-4 text-[12.5px] text-[var(--ink-3)]">
                  针对单 IP 的接口访问频率进行流控防护，防止恶意爆破与高频刷接口。
                </p>

                <div className="grid grid-cols-1 gap-4 @lg:grid-cols-3">
                  <Input
                    type="number"
                    min={1}
                    label="身份认证限流 (每分钟上限)"
                    placeholder="默认 20"
                    value={systemSettings.rate_limit_auth || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, rate_limit_auth: e.target.value }))}
                    autoComplete="off"
                    required
                  />
                  <Input
                    type="number"
                    min={1}
                    label="验证码发送限流 (每分钟上限)"
                    placeholder="默认 5"
                    value={systemSettings.rate_limit_code || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, rate_limit_code: e.target.value }))}
                    autoComplete="off"
                    required
                  />
                  <Input
                    type="number"
                    min={1}
                    label="通用 API 限流 (每分钟上限)"
                    placeholder="默认 60"
                    value={systemSettings.rate_limit_general || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, rate_limit_general: e.target.value }))}
                    autoComplete="off"
                    required
                  />
                </div>
              </Card>

              {/* Card 4.5: 自适应风控与防枚举耗时 */}
              <Card>
                <h3 className="mb-1 text-[16px] font-semibold text-[var(--ink-1)]">
                  自适应风控与防枚举加固 (Adaptive Risk &amp; Timing Floor)
                </h3>
                <p className="mb-4 text-[12.5px] leading-relaxed text-[var(--ink-3)]">
                  动态评估登录设备与网络环境风险，并在关键认证端点叠加最小耗时基线以消除账号存在性计时侧信道。
                </p>

                <div className="mb-5">
                  <div className="mb-2 text-[13px] font-medium text-[var(--ink-1)]">自适应风控模式</div>
                  <div className="grid grid-cols-1 gap-2.5 @lg:grid-cols-3">
                    <PolicyChoiceCard
                      isSelected={(systemSettings.adaptive_risk_mode || 'balanced') === 'strict'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, adaptive_risk_mode: 'strict' }))}
                      icon={<Icon icon="lucide:shield-alert" width={16} height={16} />}
                      title="严格模式 (Strict)"
                      description="新设备或高危环境自动触发二次验证"
                      layout="horizontal"
                    />
                    <PolicyChoiceCard
                      isSelected={(systemSettings.adaptive_risk_mode || 'balanced') === 'balanced'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, adaptive_risk_mode: 'balanced' }))}
                      icon={<Icon icon="lucide:shield-check" width={16} height={16} />}
                      title="平衡模式 (Balanced)"
                      badgeText="推荐"
                      badgeVariant="success"
                      description="仅异地且非常用设备登录时触发验证"
                      layout="horizontal"
                    />
                    <PolicyChoiceCard
                      isSelected={systemSettings.adaptive_risk_mode === 'off'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, adaptive_risk_mode: 'off' }))}
                      icon={<Icon icon="lucide:shield-off" width={16} height={16} />}
                      title="关闭 (Off)"
                      description="仅执行用户显式 2FA 与全局强制规则"
                      layout="horizontal"
                    />
                  </div>
                </div>

                <div className="max-w-[360px]">
                  <Input
                    label="认证核验最小耗时窗口 (ms)"
                    type="number"
                    min={0}
                    max={2000}
                    placeholder="默认 400"
                    value={systemSettings.auth_timing_floor_ms ?? '400'}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, auth_timing_floor_ms: e.target.value }))}
                    hint="范围 0–2000ms，填 0 表示禁用基线填充；默认 400ms（自动叠加 0~45ms 随机抖动）"
                  />
                </div>
              </Card>

              {/* Card 5: Cloudflare Turnstile Bot Protection */}
              <Card>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[16px] font-semibold text-[var(--ink-1)]">
                    人机安全验证 (Cloudflare Turnstile)
                  </h3>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<Icon icon="lucide:sparkles" width={14} height={14} />}
                    onClick={() => {
                      setSystemSettings((prev) => ({
                        ...prev,
                        turnstile_mode:
                          prev.turnstile_mode && prev.turnstile_mode !== 'off'
                            ? prev.turnstile_mode
                            : 'smart',
                        turnstile_site_key: '1x00000000000000000000AA',
                      }));
                      setTurnstileSecretInput('1x0000000000000000000000000000000AA');
                      showToast('已填入官方测试密钥（始终通过），保存后即可在本地测试', 'success');
                    }}
                  >
                    填入官方本地测试密钥
                  </Button>
                </div>
                <p className="mb-4 text-[12.5px] leading-relaxed text-[var(--ink-3)]">
                  免费不限量、无需识别扭曲字符。保护新用户注册与未登录发验证码（防短信盗刷），
                  可选在密码连续输错 2 次后才触发登录验证。Secret Key 以 AES-256-GCM 加密存储，接口仅回传掩码。
                </p>

                <div className="flex flex-col gap-2">
                  <label className="text-[13px] font-medium text-[var(--ink-1)]">验证策略模式</label>
                  <div className="grid grid-cols-1 gap-3 @xl:grid-cols-3">
                    <PolicyChoiceCard
                      isSelected={!systemSettings.turnstile_mode || systemSettings.turnstile_mode === 'off'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, turnstile_mode: 'off' }))}
                      icon={<Icon icon="lucide:shield-off" width={18} height={18} />}
                      title="关闭防护（默认）"
                      description="不加载 Cloudflare 验证脚本，仅依赖后端限流与补全核验。"
                    />
                    <PolicyChoiceCard
                      isSelected={systemSettings.turnstile_mode === 'smart'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, turnstile_mode: 'smart' }))}
                      icon={<Icon icon="lucide:shield-check" width={18} height={18} />}
                      title="智能风控触发"
                      badgeText="推荐"
                      badgeVariant="success"
                      description="注册与未登录发码必验；正常密码登录零打扰，连续错密 ≥ 2 次才触发。"
                    />
                    <PolicyChoiceCard
                      isSelected={systemSettings.turnstile_mode === 'always'}
                      onClick={() => setSystemSettings((prev) => ({ ...prev, turnstile_mode: 'always' }))}
                      icon={<Icon icon="lucide:shield-alert" width={18} height={18} />}
                      title="严格全开模式"
                      badgeText="高安全"
                      badgeVariant="warning"
                      description="注册、未登录发码与每次密码登录均要求通过 Turnstile 验证。"
                    />
                  </div>
                </div>

                <Collapsible
                  open={
                    systemSettings.turnstile_mode === 'smart' ||
                    systemSettings.turnstile_mode === 'always'
                  }
                >
                  <div className="flex flex-col gap-4 pt-5">
                    <div className="flex flex-col gap-2">
                      <label className="text-[13px] font-medium text-[var(--ink-1)]">
                        组件展示外观
                      </label>
                      <SegmentedControl<'interaction-only' | 'always'>
                        size="sm"
                        wrap
                        value={
                          systemSettings.turnstile_appearance === 'always'
                            ? 'always'
                            : 'interaction-only'
                        }
                        onChange={(val) =>
                          setSystemSettings((prev) => ({ ...prev, turnstile_appearance: val }))
                        }
                        options={[
                          {
                            key: 'interaction-only',
                            label: '仅需交互时浮现（无感零占位，推荐）',
                          },
                          {
                            key: 'always',
                            label: '始终展示验证条（可见绿勾）',
                          },
                        ]}
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                      <Input
                        label="Site Key (站点公钥)"
                        placeholder="例如：0x4AAAAAAA..."
                        value={systemSettings.turnstile_site_key || ''}
                        onChange={(e) =>
                          setSystemSettings((prev) => ({
                            ...prev,
                            turnstile_site_key: e.target.value,
                          }))
                        }
                        autoComplete="off"
                      />
                      <div className="flex flex-col gap-1.5">
                        <Input
                          label="Secret Key (服务端密钥)"
                          type="password"
                          placeholder={
                            systemSettings.turnstile_secret_key
                              ? '留空表示不修改；输入 clear 表示清除'
                              : '请输入 Cloudflare Turnstile Secret Key'
                          }
                          value={turnstileSecretInput}
                          onChange={(e) => setTurnstileSecretInput(e.target.value)}
                          autoComplete="new-password"
                        />
                        <p className="text-[12px] text-[var(--ink-3)]">
                          当前已保存：
                          <span className="font-mono text-[var(--ink-2)]">
                            {systemSettings.turnstile_secret_key || '（未配置）'}
                          </span>
                        </p>
                      </div>
                    </div>

                    <Input
                      label="允许的前端域名白名单 (Expected Hostnames，可选)"
                      placeholder={(() => {
                        let exampleHost = 'sso.example.com';
                        try {
                          if (systemSettings.frontend_url) {
                            exampleHost = new URL(systemSettings.frontend_url).hostname || exampleHost;
                          }
                        } catch {
                          // ignore invalid url
                        }
                        return `多个域名用逗号分隔，例如：${exampleHost}（留空默认取前端地址域名）`;
                      })()}
                      value={systemSettings.turnstile_hostnames || ''}
                      onChange={(e) =>
                        setSystemSettings((prev) => ({
                          ...prev,
                          turnstile_hostnames: e.target.value,
                        }))
                      }
                      autoComplete="off"
                    />

                    <div className="flex items-start gap-2 rounded-[var(--rad-sm)] bg-[var(--bg-sunken)] px-3 py-2 text-[12px] leading-relaxed text-[var(--ink-3)]">
                      <Icon
                        icon="lucide:info"
                        width={14}
                        height={14}
                        className="mt-0.5 shrink-0 text-[var(--accent)]"
                      />
                      <span>
                        官方测试密钥仅用于本地功能联调（固定返回通过且豁免域名/动作校验）。生产环境请前往{' '}
                        <strong className="font-medium text-[var(--ink-2)]">
                          Cloudflare Dashboard → Turnstile
                        </strong>{' '}
                        创建真实组件（模式选 Managed，域名填写你的正式域名），并填入正式密钥。
                      </span>
                    </div>
                  </div>
                </Collapsible>
              </Card>

              {/* Submit Button */}
              {settingsLoadError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--err)]"
                >
                  <span>{settingsLoadError}</span>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void fetchSystemSettings()}>
                    重试加载
                  </Button>
                </div>
              )}
              <div className="flex justify-end">
                <Button
                  variant="primary"
                  type="submit"
                  loading={savingSettings}
                  disabled={savingSettings || Boolean(settingsLoadError)}
                >
                  保存会话与安全设置
                </Button>
              </div>
            </form>
          )}
        </div>
      )}

      {activeTab === 'smtp' && (() => {
        const handleSendTestEmail = async () => {
          const to = testEmailTo.trim();
          if (!to) {
            setTestEmailFeedback({ type: 'error', message: '请输入用于接收测试邮件的邮箱地址' });
            return;
          }
          setTestingEmail(true);
          setTestEmailFeedback(null);
          try {
            const res = await fetch('/api/admin/smtp/test', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'include',
              body: JSON.stringify({
                to,
                host: (systemSettings.smtp_host || '').trim(),
                port: (systemSettings.smtp_port || '').trim(),
                username: (systemSettings.smtp_username || '').trim(),
                password: smtpPasswordInput.trim(),
                from: (systemSettings.smtp_from || '').trim(),
                from_name: (systemSettings.smtp_from_name || '').trim(),
                helo_host: (systemSettings.smtp_helo_host || '').trim(),
                logo_url: (systemSettings.smtp_logo_url || '').trim(),
              }),
            });
            const data = await res.json();
            if (res.ok) {
              const msg = data.message || '测试邮件已成功发出，请前往目标邮箱查收';
              setTestEmailFeedback({ type: 'success', message: msg });
              showToast(msg, 'success');
            } else {
              const msg = data.error || '测试邮件发送失败';
              setTestEmailFeedback({ type: 'error', message: msg });
              showToast(msg, 'error');
            }
          } catch {
            const msg = '请求测试邮件接口失败，请检查后端服务状态';
            setTestEmailFeedback({ type: 'error', message: msg });
            showToast(msg, 'error');
          } finally {
            setTestingEmail(false);
          }
        };

        return (
          <div key="smtp" className="anim-tab-panel">
            {loadingSettings ? (
              <SettingsFormSkeleton fields={4} />
            ) : (
              <div className="flex flex-col gap-5">
                <form onSubmit={handleSaveSystemSettings} className="flex flex-col gap-5">
                  <Card>
                    <h3 className="mb-1.5 text-[16px] font-semibold text-[var(--ink-1)]">
                      SMTP 邮件服务设置 (SMTP Email Settings)
                    </h3>
                    <p className="mb-4 text-[12.5px] text-[var(--ink-3)]">
                      配置用于发送账号注册验证码、登录通知与重置密码链接的邮件发送服务。SMTP 密码以 AES-256-GCM 加密存储，接口仅回传掩码。
                    </p>

                    <div className="flex flex-col gap-1.5">
                      <label className="text-[13px] font-medium text-[var(--ink-1)]">邮件服务状态</label>
                      <Select
                        options={[
                          { value: 'smtp', label: '开启 SMTP 邮件服务 (Standard SMTP)' },
                          { value: 'none', label: '暂不开启邮件服务 (Mock Log Mode)' },
                        ]}
                        value={systemSettings.email_provider || 'none'}
                        onChange={(value) => setSystemSettings((prev) => ({ ...prev, email_provider: value }))}
                      />
                    </div>

                    <Collapsible open={systemSettings.email_provider === 'smtp'}>
                      <div className="flex flex-col gap-4 pt-4">
                        <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                          <Input
                            label="SMTP 服务器地址"
                            placeholder="例如 smtp.gmail.com 或 smtp.qq.com"
                            value={systemSettings.smtp_host || ''}
                            onChange={(e) => setSystemSettings((prev) => ({ ...prev, smtp_host: e.target.value }))}
                            autoComplete="off"
                          />
                          <Input
                            label="SMTP 端口"
                            placeholder="例如 587 或 465"
                            value={systemSettings.smtp_port || ''}
                            onChange={(e) => setSystemSettings((prev) => ({ ...prev, smtp_port: e.target.value }))}
                            autoComplete="off"
                          />
                        </div>

                        <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                          <Input
                            label="SMTP 用户名"
                            placeholder="请输入 SMTP 邮箱账号"
                            value={systemSettings.smtp_username || ''}
                            onChange={(e) => setSystemSettings((prev) => ({ ...prev, smtp_username: e.target.value }))}
                            autoComplete="off"
                          />
                          <div className="flex flex-col gap-1.5">
                            <Input
                              label="SMTP 密码 / 授权码"
                              type="password"
                              placeholder={
                                systemSettings.smtp_password
                                  ? '留空表示不修改；输入 clear 表示清除'
                                  : '请输入密码或邮箱授权码'
                              }
                              value={smtpPasswordInput}
                              onChange={(e) => setSmtpPasswordInput(e.target.value)}
                              autoComplete="new-password"
                            />
                            <p className="text-[12px] text-[var(--ink-3)]">
                              当前已保存：
                              <span className="font-mono text-[var(--ink-2)]">
                                {systemSettings.smtp_password || '（未配置）'}
                              </span>
                            </p>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                          <Input
                            label="发件人邮箱地址 (From)"
                            placeholder="例如 noreply@yourdomain.com"
                            value={systemSettings.smtp_from || ''}
                            onChange={(e) => setSystemSettings((prev) => ({ ...prev, smtp_from: e.target.value }))}
                            autoComplete="off"
                          />
                          <Input
                            label="发件人显示名称 (From Name，可选)"
                            placeholder="例如：我的应用"
                            value={systemSettings.smtp_from_name || ''}
                            onChange={(e) => setSystemSettings((prev) => ({ ...prev, smtp_from_name: e.target.value }))}
                            autoComplete="off"
                          />
                        </div>

                        <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                          <Input
                            label="HELO / EHLO 域名 (选填)"
                            placeholder="例如：sso.yourdomain.com"
                            value={systemSettings.smtp_helo_host || ''}
                            onChange={(e) => setSystemSettings((prev) => ({ ...prev, smtp_helo_host: e.target.value }))}
                            autoComplete="off"
                            hint="留空时自动取发件邮箱域名"
                          />
                          <Input
                            label="邮件页眉 Logo 地址 (选填)"
                            placeholder="https://sso.yourdomain.com/logo.png"
                            value={systemSettings.smtp_logo_url || ''}
                            onChange={(e) => setSystemSettings((prev) => ({ ...prev, smtp_logo_url: e.target.value }))}
                            autoComplete="off"
                            hint="仅支持公网 http / https 链接"
                          />
                        </div>
                      </div>
                    </Collapsible>
                  </Card>

                  {settingsLoadError && (
                    <div
                      role="alert"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--err)]"
                    >
                      <span>{settingsLoadError}</span>
                      <Button type="button" variant="secondary" size="sm" onClick={() => void fetchSystemSettings()}>
                        重试加载
                      </Button>
                    </div>
                  )}
                  <div className="flex justify-end">
                    <Button
                      variant="primary"
                      type="submit"
                      loading={savingSettings}
                      disabled={savingSettings || Boolean(settingsLoadError)}
                    >
                      保存邮件设置
                    </Button>
                  </div>
                </form>

                {systemSettings.email_provider === 'smtp' && (
                  <Card>
                    <h3 className="mb-1.5 text-[16px] font-semibold text-[var(--ink-1)]">
                      在线发送测试邮件
                    </h3>
                    <p className="mb-4 text-[12.5px] leading-relaxed text-[var(--ink-3)]">
                      直接使用上方表单当前填写的 SMTP 参数与品牌样式发起真实测试邮件（密码留空时自动沿用已保存的加密授权码）。
                    </p>

                    <div className="flex flex-col gap-3 @sm:flex-row @sm:items-end">
                      <div className="min-w-0 flex-1">
                        <Input
                          label="测试接收邮箱"
                          type="email"
                          placeholder="请输入收件邮箱地址，例如：test@example.com"
                          value={testEmailTo}
                          onChange={(e) => setTestEmailTo(e.target.value)}
                          autoComplete="off"
                        />
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        loading={testingEmail}
                        icon={<Icon icon="lucide:send" width={14} height={14} />}
                        onClick={() => void handleSendTestEmail()}
                      >
                        发送测试邮件
                      </Button>
                    </div>

                    {testEmailFeedback && (
                      <div
                        className={`mt-4 flex items-start gap-2.5 rounded-[var(--rad-sm)] border px-3.5 py-2.5 text-[12.5px] leading-relaxed ${
                          testEmailFeedback.type === 'success'
                            ? 'border-[var(--ok)]/25 bg-[var(--ok-soft)] text-[var(--ink-1)]'
                            : 'border-[var(--err)]/25 bg-[var(--err-soft)] text-[var(--ink-1)]'
                        }`}
                      >
                        <Icon
                          icon={testEmailFeedback.type === 'success' ? 'lucide:check-circle-2' : 'lucide:alert-circle'}
                          width={16}
                          height={16}
                          className={`mt-0.5 shrink-0 ${
                            testEmailFeedback.type === 'success' ? 'text-[var(--ok)]' : 'text-[var(--err)]'
                          }`}
                        />
                        <div className="min-w-0 flex-1 break-words">{testEmailFeedback.message}</div>
                      </div>
                    )}
                  </Card>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {activeTab === 'sms' && (() => {
        const currentSmsProvider = normalizeSmsProvider(systemSettings.sms_provider);
        const isAliyunActive = currentSmsProvider === 'aliyun_sms' || currentSmsProvider === 'aliyun_pnvs';
        const isPnvs = currentSmsProvider === 'aliyun_pnvs';
        const parsedParam = parseSmsTemplateParam(systemSettings.sms_template_param, currentSmsProvider);
        const effectiveTemplateJson =
          (systemSettings.sms_template_param || '').trim() ||
          (isPnvs ? DEFAULT_SMS_PNVS_PARAM : DEFAULT_SMS_SINGLE_PARAM);
        const expireMinutesVal = systemSettings.sms_code_expire_minutes || '5';
        const paramPreview = buildSmsParamPreview(effectiveTemplateJson, expireMinutesVal);

        const handleSelectSmsProvider = (next: SmsProviderKey) => {
          setTestSmsFeedback(null);
          setSystemSettings((prev) => {
            const curTemplate = (prev.sms_template_param || '').trim();
            const isDefaultTemplate =
              curTemplate === '' ||
              curTemplate === DEFAULT_SMS_SINGLE_PARAM ||
              curTemplate === DEFAULT_SMS_PNVS_PARAM;
            const nextTemplate =
              next === 'aliyun_pnvs' && isDefaultTemplate
                ? DEFAULT_SMS_PNVS_PARAM
                : next === 'aliyun_sms' && isDefaultTemplate
                  ? DEFAULT_SMS_SINGLE_PARAM
                  : prev.sms_template_param;
            return {
              ...prev,
              sms_provider: next,
              ...(next !== 'none' ? { sms_template_param: nextTemplate } : {}),
            };
          });
        };

        const updateTemplateParamFields = (
          nextMode: SmsParamMode,
          nextCodeKey: string,
          nextSecondKey: string,
          nextSecondFixed: string,
        ) => {
          const jsonStr = buildSmsTemplateParamJson(nextMode, nextCodeKey, nextSecondKey, nextSecondFixed);
          setSystemSettings((prev) => ({ ...prev, sms_template_param: jsonStr }));
        };

        const handleSendTestSms = async () => {
          const phone = testSmsPhone.trim();
          if (!phone) {
            setTestSmsFeedback({ type: 'error', message: '请输入用于接收测试验证码的 11 位手机号' });
            return;
          }
          setTestingSms(true);
          setTestSmsFeedback(null);
          try {
            const res = await fetch('/api/admin/sms/test', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'include',
              body: JSON.stringify({
                phone,
                provider: currentSmsProvider,
                access_key: (systemSettings.sms_access_key || '').trim(),
                access_secret: smsSecretInput.trim(),
                sign_name: (systemSettings.sms_sign_name || '').trim(),
                template_code: (systemSettings.sms_template_code || '').trim(),
                template_param: effectiveTemplateJson,
                expire_minutes: Math.min(60, Math.max(1, Number.parseInt(expireMinutesVal, 10) || 5)),
                pnvs_scheme_name: (systemSettings.sms_pnvs_scheme_name || '').trim(),
              }),
            });
            const data = await res.json();
            if (res.ok) {
              const msg = data.message || '测试短信已成功提交至阿里云网关，请留意手机查收';
              setTestSmsFeedback({
                type: 'success',
                message: msg,
                paramPreview: data.param_preview,
              });
              showToast(msg, 'success');
            } else {
              const msg = data.error || '测试短信发送失败';
              setTestSmsFeedback({ type: 'error', message: msg });
              showToast(msg, 'error');
            }
          } catch {
            const msg = '请求测试短信接口失败，请检查后端服务状态';
            setTestSmsFeedback({ type: 'error', message: msg });
            showToast(msg, 'error');
          } finally {
            setTestingSms(false);
          }
        };

        return (
          <div key="sms" className="anim-tab-panel">
            {loadingSettings ? (
              <SettingsFormSkeleton fields={5} />
            ) : (
              <div className="flex flex-col gap-5">
                <form onSubmit={handleSaveSystemSettings} className="flex flex-col gap-5">
                  <Card>
                    <h3 className="mb-1.5 text-[16px] font-semibold text-[var(--ink-1)]">
                      短信服务通道与凭据配置
                    </h3>
                    <p className="mb-4 text-[12.5px] leading-relaxed text-[var(--ink-3)]">
                      同时兼容阿里云标准短信（<code className="font-mono">dysmsapi</code>）与短信认证（<code className="font-mono">dypnsapi</code>），
                      支持自定义签名、模板 CODE 及 1~2 个模板参数可视化映射。AccessKey Secret 以 AES-256-GCM 加密存储，接口仅回传掩码。
                    </p>

                    <div className="flex flex-col gap-2">
                      <label className="text-[13px] font-medium text-[var(--ink-1)]">选择短信通道</label>
                      <div className="grid grid-cols-1 gap-3 @xl:grid-cols-3">
                        <PolicyChoiceCard
                          isSelected={currentSmsProvider === 'aliyun_sms'}
                          onClick={() => handleSelectSmsProvider('aliyun_sms')}
                          icon={<Icon icon="lucide:message-square" width={18} height={18} />}
                          title="阿里云标准短信 (SMS)"
                          badgeText="专属签名"
                          badgeVariant="success"
                          description="调用 dysmsapi (SendSms)，适用于已审核通过的自定义签名与 SMS_* 模板。"
                        />
                        <PolicyChoiceCard
                          isSelected={currentSmsProvider === 'aliyun_pnvs'}
                          onClick={() => handleSelectSmsProvider('aliyun_pnvs')}
                          icon={<Icon icon="lucide:shield-check" width={18} height={18} />}
                          title="阿里云短信认证 (PNVS)"
                          badgeText="免资质支持"
                          badgeVariant="primary"
                          description="调用 dypnsapi (SendSmsVerifyCode)，支持系统赠送签名模板及自定义认证方案。"
                        />
                        <PolicyChoiceCard
                          isSelected={currentSmsProvider === 'none'}
                          onClick={() => handleSelectSmsProvider('none')}
                          icon={<Icon icon="lucide:terminal" width={18} height={18} />}
                          title="暂不开启 (控制台日志)"
                          description="开发调试模式，仅在后端日志输出验证码，不调用外部短信网关。"
                        />
                      </div>
                    </div>

                    <Collapsible open={isAliyunActive}>
                      <div className="flex flex-col gap-5 pt-5">
                        {/* AccessKey 凭据 */}
                        <div className="flex flex-col gap-3">
                          <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                            <Input
                              label="AccessKey ID"
                              placeholder="请输入阿里云 RAM 子用户 AccessKey ID"
                              value={systemSettings.sms_access_key || ''}
                              onChange={(e) => setSystemSettings((prev) => ({ ...prev, sms_access_key: e.target.value }))}
                              autoComplete="off"
                            />
                            <div className="flex flex-col gap-1.5">
                              <Input
                                label="AccessKey Secret"
                                type="password"
                                placeholder={
                                  systemSettings.sms_access_secret
                                    ? '留空表示不修改；输入 clear 表示清除'
                                    : '请输入阿里云 AccessKey Secret'
                                }
                                value={smsSecretInput}
                                onChange={(e) => setSmsSecretInput(e.target.value)}
                                autoComplete="new-password"
                              />
                              <p className="text-[12px] text-[var(--ink-3)]">
                                当前已保存：
                                <span className="font-mono text-[var(--ink-2)]">
                                  {systemSettings.sms_access_secret || '（未配置）'}
                                </span>
                              </p>
                            </div>
                          </div>
                          <div className="flex items-start gap-2 rounded-[var(--rad-sm)] bg-[var(--bg-sunken)] px-3 py-2 text-[12px] leading-relaxed text-[var(--ink-3)]">
                            <Icon icon="lucide:info" width={14} height={14} className="mt-0.5 shrink-0 text-[var(--accent)]" />
                            <span>
                              权限建议：使用最小权限 RAM 子账号，标准短信 (SMS) 授予{' '}
                              <code className="font-mono text-[var(--ink-2)]">AliyunDysmsFullAccess</code>，
                              短信认证 (PNVS) 授予{' '}
                              <code className="font-mono text-[var(--ink-2)]">AliyunDypnsFullAccess</code>。
                            </span>
                          </div>
                        </div>

                        {/* 签名、模板与有效期 */}
                        <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                          <Input
                            label="短信签名 (Sign Name)"
                            placeholder={isPnvs ? '例如：应用签名（系统赠送或自定义签名）' : '例如：我的应用'}
                            value={systemSettings.sms_sign_name || ''}
                            onChange={(e) => setSystemSettings((prev) => ({ ...prev, sms_sign_name: e.target.value }))}
                            autoComplete="off"
                          />
                          <Input
                            label="短信模板 CODE (Template Code)"
                            placeholder={isPnvs ? '例如：100001' : '例如：SMS_474205243'}
                            value={systemSettings.sms_template_code || ''}
                            onChange={(e) => setSystemSettings((prev) => ({ ...prev, sms_template_code: e.target.value }))}
                            autoComplete="off"
                          />
                          <Input
                            label="验证码有效时长（分钟）"
                            type="number"
                            min={1}
                            max={60}
                            placeholder="默认 5 分钟"
                            value={expireMinutesVal}
                            onChange={(e) => setSystemSettings((prev) => ({ ...prev, sms_code_expire_minutes: e.target.value }))}
                            autoComplete="off"
                          />
                          {isPnvs && (
                            <Input
                              label="认证方案名称 (SchemeName，可选)"
                              placeholder="留空默认使用“默认方案”"
                              value={systemSettings.sms_pnvs_scheme_name || ''}
                              onChange={(e) => setSystemSettings((prev) => ({ ...prev, sms_pnvs_scheme_name: e.target.value }))}
                              autoComplete="off"
                            />
                          )}
                        </div>

                        {/* 1~2 个模板参数可视化映射 */}
                        <div className="flex flex-col gap-3 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] p-4">
                          <div className="flex flex-col gap-1">
                            <span className="text-[13.5px] font-semibold text-[var(--ink-1)]">
                              模板变量参数映射（1~2 个参数）
                            </span>
                            <p className="text-[12px] leading-relaxed text-[var(--ink-3)]">
                              根据阿里云模板内容中的 <code className="font-mono">${'{...}'}</code> 占位符选择参数数量与变量名。
                              例如单参数模板 <code className="font-mono">SMS_474205243</code> 选「单参数」，
                              PNVS 模板 <code className="font-mono">100001</code> 选「双参数（验证码 + 有效期）」。
                            </p>
                          </div>

                          <SegmentedControl<SmsParamMode>
                            size="sm"
                            wrap
                            value={parsedParam.mode}
                            onChange={(nextMode) =>
                              updateTemplateParamFields(
                                nextMode,
                                parsedParam.codeKey,
                                nextMode === 'code_and_min'
                                  ? parsedParam.secondKey || 'min'
                                  : parsedParam.secondKey === 'min'
                                    ? 'product'
                                    : parsedParam.secondKey || 'product',
                                parsedParam.secondFixedValue,
                              )
                            }
                            options={[
                              { key: 'single', label: '单参数 (${code})' },
                              { key: 'code_and_min', label: '双参数 (${code} + 有效期)' },
                              { key: 'code_and_fixed', label: '双参数 (${code} + 固定值)' },
                            ]}
                          />

                          <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                            <Input
                              label="参数 1：验证码变量名"
                              placeholder="默认 code"
                              value={parsedParam.codeKey}
                              onChange={(e) =>
                                updateTemplateParamFields(
                                  parsedParam.mode,
                                  e.target.value,
                                  parsedParam.secondKey,
                                  parsedParam.secondFixedValue,
                                )
                              }
                              autoComplete="off"
                            />
                            {parsedParam.mode === 'code_and_min' && (
                              <Input
                                label="参数 2：有效期（分钟）变量名"
                                placeholder="默认 min"
                                value={parsedParam.secondKey}
                                onChange={(e) =>
                                  updateTemplateParamFields(
                                    parsedParam.mode,
                                    parsedParam.codeKey,
                                    e.target.value,
                                    parsedParam.secondFixedValue,
                                  )
                                }
                                autoComplete="off"
                              />
                            )}
                            {parsedParam.mode === 'code_and_fixed' && (
                              <>
                                <Input
                                  label="参数 2：自定义变量名"
                                  placeholder="例如：product"
                                  value={parsedParam.secondKey}
                                  onChange={(e) =>
                                    updateTemplateParamFields(
                                      parsedParam.mode,
                                      parsedParam.codeKey,
                                      e.target.value,
                                      parsedParam.secondFixedValue,
                                    )
                                  }
                                  autoComplete="off"
                                />
                                <Input
                                  label="参数 2：固定文本值"
                                  placeholder="例如：统一认证中心"
                                  value={parsedParam.secondFixedValue}
                                  onChange={(e) =>
                                    updateTemplateParamFields(
                                      parsedParam.mode,
                                      parsedParam.codeKey,
                                      parsedParam.secondKey,
                                      e.target.value,
                                    )
                                  }
                                  autoComplete="off"
                                />
                              </>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 rounded-[var(--rad-xs)] bg-[var(--bg-sunken)] px-3 py-2 text-[12px] text-[var(--ink-2)]">
                            <span className="text-[var(--ink-3)]">实际发送 TemplateParam JSON 预览：</span>
                            <code className="break-all font-mono text-[var(--ink-1)]">{paramPreview}</code>
                          </div>
                        </div>
                      </div>
                    </Collapsible>
                  </Card>

                  {settingsLoadError && (
                    <div
                      role="alert"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--err)]"
                    >
                      <span>{settingsLoadError}</span>
                      <Button type="button" variant="secondary" size="sm" onClick={() => void fetchSystemSettings()}>
                        重试加载
                      </Button>
                    </div>
                  )}
                  <div className="flex justify-end">
                    <Button
                      variant="primary"
                      type="submit"
                      loading={savingSettings}
                      disabled={savingSettings || Boolean(settingsLoadError)}
                    >
                      保存短信设置
                    </Button>
                  </div>
                </form>

                {isAliyunActive && (
                  <Card>
                    <h3 className="mb-1.5 text-[16px] font-semibold text-[var(--ink-1)]">
                      在线发送测试短信
                    </h3>
                    <p className="mb-4 text-[12.5px] leading-relaxed text-[var(--ink-3)]">
                      直接使用上方表单当前填写的通道、签名、模板与参数发起真实请求（AccessKey Secret 留空时自动沿用已保存密钥）。
                      若使用 PNVS 快速测试模式，请先在阿里云控制台绑定对应测试手机号。
                    </p>

                    <div className="flex flex-col gap-3 @sm:flex-row @sm:items-end">
                      <div className="min-w-0 flex-1">
                        <Input
                          label="测试接收手机号"
                          placeholder="请输入 11 位中国大陆手机号，例如：13800138000"
                          value={testSmsPhone}
                          onChange={(e) => setTestSmsPhone(e.target.value)}
                          autoComplete="off"
                        />
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        loading={testingSms}
                        icon={<Icon icon="lucide:send" width={14} height={14} />}
                        onClick={handleSendTestSms}
                      >
                        发送测试短信
                      </Button>
                    </div>

                    {testSmsFeedback && (
                      <div
                        className={`mt-4 flex items-start gap-2.5 rounded-[var(--rad-sm)] border px-3.5 py-2.5 text-[12.5px] leading-relaxed ${
                          testSmsFeedback.type === 'success'
                            ? 'border-[var(--ok)]/25 bg-[var(--ok-soft)] text-[var(--ink-1)]'
                            : 'border-[var(--err)]/25 bg-[var(--err-soft)] text-[var(--ink-1)]'
                        }`}
                      >
                        <Icon
                          icon={testSmsFeedback.type === 'success' ? 'lucide:check-circle-2' : 'lucide:alert-circle'}
                          width={16}
                          height={16}
                          className={`mt-0.5 shrink-0 ${
                            testSmsFeedback.type === 'success' ? 'text-[var(--ok)]' : 'text-[var(--err)]'
                          }`}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="break-words">{testSmsFeedback.message}</div>
                          {testSmsFeedback.paramPreview && (
                            <div className="mt-1 text-[12px] text-[var(--ink-3)]">
                              脱敏参数结构：
                              <code className="font-mono text-[var(--ink-2)]">{testSmsFeedback.paramPreview}</code>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </Card>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {activeTab === 'miniapp' && (
        <div key="miniapp" className="anim-tab-panel">
          {loadingSettings ? (
            <SettingsFormSkeleton fields={2} />
          ) : (
            <form onSubmit={handleSaveSystemSettings} className="flex flex-col gap-5">
              <Card>
                <h3 className="mb-1.5 text-[16px] font-semibold text-[var(--ink-1)]">
                  微信小程序全局凭据 (WeChat MiniApp Credentials)
                </h3>
                <p className="mb-4 text-[12.5px] leading-relaxed text-[var(--ink-3)]">
                  作为<strong>全局兜底</strong>：当某个应用未在「应用管理 → 编辑应用」中单独配置小程序凭据时，
                  小程序 SDK 的 <code className="font-mono">POST /api/miniapp/login</code> 与{' '}
                  <code className="font-mono">POST /api/miniapp/phone-bind</code> 会使用这里的凭据调用微信接口。
                  AppSecret 以 AES-256-GCM 加密存储，接口只回传掩码。
                </p>

                <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                  <Input
                    label="小程序 AppID (wechat_miniapp_app_id)"
                    placeholder="wx1234567890abcdef"
                    value={systemSettings.wechat_miniapp_app_id || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, wechat_miniapp_app_id: e.target.value }))}
                    autoComplete="off"
                  />
                  <Input
                    label="小程序 AppSecret (wechat_miniapp_app_secret)"
                    type="password"
                    placeholder={systemSettings.wechat_miniapp_app_secret ? '留空表示不修改；输入 clear 表示清除' : '请输入小程序 AppSecret'}
                    value={miniappSecretInput}
                    onChange={(e) => setMiniappSecretInput(e.target.value)}
                    autoComplete="new-password"
                  />
                </div>

                <p className="mt-3 text-[12px] text-[var(--ink-3)]">
                  当前已保存：<span className="font-mono text-[var(--ink-2)]">{systemSettings.wechat_miniapp_app_secret || '（未配置）'}</span>
                </p>
              </Card>

              {settingsLoadError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--err)]"
                >
                  <span>{settingsLoadError}</span>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void fetchSystemSettings()}>
                    重试加载
                  </Button>
                </div>
              )}
              <div className="flex justify-end">
                <Button
                  variant="primary"
                  type="submit"
                  loading={savingSettings}
                  disabled={savingSettings || Boolean(settingsLoadError)}
                >
                  保存微信小程序设置
                </Button>
              </div>
            </form>
          )}
        </div>
      )}

      {activeTab === 'paygate' && (
        <div key="paygate" className="anim-tab-panel">
          {loadingSettings ? (
            <SettingsFormSkeleton fields={4} />
          ) : (
            <form onSubmit={handleSaveSystemSettings} className="flex flex-col gap-5">
              <Card>
                <h3 className="mb-1.5 text-[16px] font-semibold text-[var(--ink-1)]">
                  统一支付网关 (PayGate) 订单聚合
                </h3>
                <p className="mb-5 text-[12.5px] leading-relaxed text-[var(--ink-3)]">
                  配置后，用户可在个人中心「付款与订单」页面统一查看自己在各接入应用下的支付订单与退款进度。
                  SSO 后端强制使用当前会话的 <code className="font-mono">user.ID</code>（即 OIDC <code className="font-mono">sub</code>）
                  发起 HMAC-SHA256 签名请求，查询密钥以 AES-256-GCM 加密存储并支持热更新。
                </p>

                <div className="mb-5 flex items-center justify-between gap-4 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/55 px-4 py-3.5">
                  <div>
                    <div className="text-[13.5px] font-medium text-[var(--ink-1)]">启用付款与订单中心</div>
                    <div className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                      需先在 PayGate 控制台「系统设置 → SSO 订单查询」中开启开关并生成共享签名密钥
                    </div>
                  </div>
                  <Switch
                    checked={systemSettings.paygate_enabled === 'true' || systemSettings.paygate_enabled === '1'}
                    onChange={(checked) =>
                      setSystemSettings((prev) => ({ ...prev, paygate_enabled: checked ? 'true' : 'false' }))
                    }
                    ariaLabel="启用付款与订单中心"
                  />
                </div>

                <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                  <Input
                    label="PayGate 网关地址 (paygate_base_url)"
                    placeholder="例如 http://127.0.0.1:8090 或 https://pay.example.com"
                    value={systemSettings.paygate_base_url || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, paygate_base_url: e.target.value }))}
                    autoComplete="off"
                    hint="SSO 后端直连 PayGate 的内网或公网根地址，不含尾部斜杠"
                  />
                  <Input
                    label="SSO 共享签名密钥 (paygate_query_secret)"
                    type="password"
                    placeholder={systemSettings.paygate_query_secret ? '留空表示不修改；输入 clear 表示清除' : '粘贴 PayGate 生成的 64 位密钥'}
                    value={paygateSecretInput}
                    onChange={(e) => setPaygateSecretInput(e.target.value)}
                    autoComplete="new-password"
                    hint="至少 32 个字符，须与 PayGate 端「SSO 订单查询」密钥一致"
                  />
                </div>

                <p className="mt-3 text-[12px] text-[var(--ink-3)]">
                  当前已保存密钥：<span className="font-mono text-[var(--ink-2)]">{systemSettings.paygate_query_secret || '（未配置）'}</span>
                </p>
              </Card>

              {settingsLoadError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--err)]"
                >
                  <span>{settingsLoadError}</span>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void fetchSystemSettings()}>
                    重试加载
                  </Button>
                </div>
              )}
              <div className="flex justify-end">
                <Button
                  variant="primary"
                  type="submit"
                  loading={savingSettings}
                  disabled={savingSettings || Boolean(settingsLoadError)}
                >
                  保存支付网关设置
                </Button>
              </div>
            </form>
          )}
        </div>
      )}

      {activeTab === 'branding' && (
        <div key="branding" className="anim-tab-panel">
          {loadingSettings ? (
            <SettingsFormSkeleton fields={6} />
          ) : (
            <form onSubmit={handleSaveSystemSettings} className="flex flex-col gap-5">
              <Card>
                <div className="mb-5 flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
                  <div className="flex items-center gap-3.5">
                    <BrandMark
                      size={44}
                      srcOverride={systemSettings.logo_url || systemSettings._default_logo_url || '/logo.svg'}
                    />
                    <div>
                      <div className="text-[16px] font-semibold text-[var(--ink-1)]">
                        {systemSettings.brand_name || systemSettings._default_brand_name || 'SSO 账号'}
                      </div>
                      <div className="mt-0.5 text-[12.5px] text-[var(--ink-3)]">
                        页面标题：{systemSettings.site_title || systemSettings._default_site_title || '账号中心'} ·{' '}
                        {systemSettings.copyright_text || systemSettings._default_copyright_text || '© 2026 SSO Portal'}
                      </div>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setSystemSettings((prev) => ({
                        ...prev,
                        site_title: '',
                        brand_name: '',
                        site_subtitle: '',
                        site_description: '',
                        copyright_text: '',
                        logo_url: '',
                        favicon_url: '',
                      }));
                    }}
                  >
                    清空覆盖（恢复 .env 默认）
                  </Button>
                </div>

                <p className="mb-5 text-[12.5px] leading-relaxed text-[var(--ink-3)]">
                  采用「系统设置热生效 + <code className="font-mono">.env</code> 兜底」双层模型：留空保存将自动回落至服务器环境变量默认值；
                  填写并保存后，SSR 标题、品牌徽记与页脚文案立即全局热更新，无需重新执行前端构建。
                </p>

                <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                  <Input
                    label="站点标题 (site_title)"
                    placeholder={systemSettings._default_site_title || '账号中心'}
                    value={systemSettings.site_title || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, site_title: e.target.value }))}
                    autoComplete="off"
                    hint="用于浏览器标签页 <title> 与分享标题"
                  />
                  <Input
                    label="品牌简称 (brand_name)"
                    placeholder={systemSettings._default_brand_name || 'SSO 账号'}
                    value={systemSettings.brand_name || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, brand_name: e.target.value }))}
                    autoComplete="off"
                    hint="用于首页顶栏、登录与注册页引导副标题"
                  />
                  <Input
                    label="页脚副标题 (site_subtitle)"
                    placeholder={systemSettings._default_site_subtitle || '统一身份认证中心'}
                    value={systemSettings.site_subtitle || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, site_subtitle: e.target.value }))}
                    autoComplete="off"
                  />
                  <Input
                    label="页脚版权文案 (copyright_text)"
                    placeholder={systemSettings._default_copyright_text || '© 2026 SSO Portal'}
                    value={systemSettings.copyright_text || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, copyright_text: e.target.value }))}
                    autoComplete="off"
                  />
                  <Input
                    label="站点描述 (site_description)"
                    placeholder={systemSettings._default_site_description || '安全便捷的统一身份认证中心'}
                    value={systemSettings.site_description || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, site_description: e.target.value }))}
                    autoComplete="off"
                    className="@lg:col-span-2"
                  />
                  <div className="flex flex-col gap-1.5">
                    <Input
                      label="品牌 Logo 地址 (logo_url)"
                      placeholder={systemSettings._default_logo_url || '/custom/logo.jpg'}
                      value={systemSettings.logo_url || ''}
                      onChange={(e) => setSystemSettings((prev) => ({ ...prev, logo_url: e.target.value }))}
                      autoComplete="off"
                      hint="支持站内路径（/uploads/... 或 /custom/...）或 https:// 图片地址"
                    />
                    <div>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] font-medium text-[var(--accent)] hover:underline">
                        <Icon icon="lucide:upload" width={13} height={13} />
                        <span>{uploadingBrandLogo ? '正在上传…' : '上传新 Logo 图片'}</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          className="hidden"
                          disabled={uploadingBrandLogo}
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (!file) return;
                            setUploadingBrandLogo(true);
                            try {
                              const fd = new FormData();
                              fd.append('logo', file);
                              const upRes = await fetch('/api/admin/apps/upload-logo', {
                                method: 'POST',
                                body: fd,
                                credentials: 'include',
                              });
                              const upData = await upRes.json();
                              if (upRes.ok && upData.logo_url) {
                                setSystemSettings((prev) => ({ ...prev, logo_url: upData.logo_url }));
                                showToast('Logo 上传成功，请点击底部保存按钮生效', 'success');
                              } else {
                                showToast(upData.error || 'Logo 上传失败', 'error');
                              }
                            } catch {
                              showToast('Logo 上传失败', 'error');
                            } finally {
                              setUploadingBrandLogo(false);
                            }
                          }}
                        />
                      </label>
                    </div>
                  </div>
                  <Input
                    label="站点 Favicon 地址 (favicon_url)"
                    placeholder={systemSettings._default_favicon_url || '/custom/favicon.ico'}
                    value={systemSettings.favicon_url || ''}
                    onChange={(e) => setSystemSettings((prev) => ({ ...prev, favicon_url: e.target.value }))}
                    autoComplete="off"
                    hint="支持 .ico / .png / .svg 站内路径或 https:// 地址"
                  />
                </div>
              </Card>

              {settingsLoadError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--err)]"
                >
                  <span>{settingsLoadError}</span>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void fetchSystemSettings()}>
                    重试加载
                  </Button>
                </div>
              )}
              <div className="flex justify-end">
                <Button
                  variant="primary"
                  type="submit"
                  loading={savingSettings}
                  disabled={savingSettings || Boolean(settingsLoadError)}
                >
                  保存外观与品牌设置
                </Button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Edit Provider Configuration Modal（保留快照确保关闭时播放完整退场动画） */}
      {(() => {
        const displayConfig = editModal.config ?? editSnapshot.config;
        const displayWechatMpConfig = editModal.config
          ? editModal.wechatMpConfig
          : editSnapshot.wechatMpConfig;
        const isWechatCombined = displayWechatMpConfig !== null;
        const activeConfig = displayConfig
          ? !isWechatCombined || wechatTab === 'wechat'
            ? displayConfig
            : displayWechatMpConfig!
          : null;

        return (
          <Modal
            open={editModal.open && Boolean(displayConfig)}
            onClose={() => setEditModal({ open: false, config: null, wechatMpConfig: null })}
            title={
              displayConfig
                ? isWechatCombined
                  ? '配置 微信'
                  : `配置 ${providerMetadata[displayConfig.provider]?.name || displayConfig.provider}`
                : '配置第三方登录'
            }
            preventCloseOnOverlayClick={true}
          >
            {activeConfig && (
            <form onSubmit={handleSaveConfig} autoComplete="off">
              <div className="flex flex-col gap-4">
                {isWechatCombined && (
                  <SegmentedControl
                    options={[
                      { key: 'wechat', label: '电脑网页扫码 (Open Platform)' },
                      { key: 'wechat_mp', label: '微信服务号 (Official Account)' },
                    ]}
                    value={wechatTab}
                    onChange={(v) => setWechatTab(v as 'wechat' | 'wechat_mp')}
                    size="sm"
                  />
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] text-[var(--ink-3)]">修改配置以启用或更新该三方登录方式。</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={<Icon icon="lucide:circle-help" width={14} height={14} />}
                    onClick={() => setShowHelp(!showHelp)}
                  >
                    {showHelp ? '隐藏配置指南' : '查看配置指南'}
                  </Button>
                </div>

                <Collapsible open={showHelp}>
                  <div className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] border-l-[3px] border-l-[var(--accent)] bg-[var(--bg-sunken)] px-4 py-3 text-[13px] leading-relaxed">
                    <h4 className="mb-1.5 font-semibold text-[var(--ink-1)]">配置步骤指南：</h4>
                    {getHelpContent(activeConfig.provider)}
                  </div>
                </Collapsible>

                <Input
                  label={activeConfig.provider === 'wechat_mp' ? 'AppID (服务号应用 ID)' : 'Client ID (应用 ID)'}
                  value={activeConfig.client_id}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditModal((prev) => {
                      if (!prev.config) return prev;
                      if (!isWechatCombined || wechatTab === 'wechat') {
                        return { ...prev, config: { ...prev.config, client_id: val } };
                      } else {
                        return { ...prev, wechatMpConfig: prev.wechatMpConfig ? { ...prev.wechatMpConfig, client_id: val } : null };
                      }
                    });
                  }}
                  placeholder={activeConfig.provider === 'wechat_mp' ? '请输入微信服务号 AppID' : '请输入三方平台的 Client ID'}
                  required
                  autoComplete="off"
                />

                <Input
                  label={activeConfig.provider === 'wechat_mp' ? 'AppSecret (服务号应用密钥)' : 'Client Secret (应用密钥)'}
                  type="password"
                  value={activeConfig.client_secret}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditModal((prev) => {
                      if (!prev.config) return prev;
                      if (!isWechatCombined || wechatTab === 'wechat') {
                        return { ...prev, config: { ...prev.config, client_secret: val } };
                      } else {
                        return { ...prev, wechatMpConfig: prev.wechatMpConfig ? { ...prev.wechatMpConfig, client_secret: val } : null };
                      }
                    });
                  }}
                  placeholder={
                    activeConfig.has_secret
                      ? '已保存加密密钥，留空表示不修改；输入 clear 清除'
                      : activeConfig.provider === 'wechat_mp'
                        ? '请输入微信服务号 AppSecret'
                        : '请输入三方平台的 Client Secret'
                  }
                  required={!activeConfig.has_secret && !activeConfig.client_secret}
                  autoComplete="new-password"
                />

                <Input
                  label="Redirect URL (回调地址)"
                  value={activeConfig.redirect_url}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditModal((prev) => {
                      if (!prev.config) return prev;
                      if (!isWechatCombined || wechatTab === 'wechat') {
                        return { ...prev, config: { ...prev.config, redirect_url: val } };
                      } else {
                        return { ...prev, wechatMpConfig: prev.wechatMpConfig ? { ...prev.wechatMpConfig, redirect_url: val } : null };
                      }
                    });
                  }}
                  placeholder={`https://sso.example.com/api/social/${activeConfig.provider}/callback`}
                  required
                  autoComplete="off"
                />

                {/* Apple Specific configuration */}
                {activeConfig.provider === 'apple' && (
                  <>
                    <Input
                      label="Apple Team ID (团队 ID)"
                      value={activeConfig.team_id || ''}
                      onChange={(e) =>
                        setEditModal((prev) => ({
                          ...prev,
                          config: prev.config ? { ...prev.config, team_id: e.target.value } : null,
                        }))
                      }
                      placeholder="Apple Developer Team ID"
                    />

                    <Input
                      label="Apple Key ID (密钥 ID)"
                      value={activeConfig.key_id || ''}
                      onChange={(e) =>
                        setEditModal((prev) => ({
                          ...prev,
                          config: prev.config ? { ...prev.config, key_id: e.target.value } : null,
                        }))
                      }
                      placeholder="Apple Key ID (10 chars)"
                    />

                    <div className="flex flex-col gap-1.5">
                      <label className="text-[13px] font-medium text-[var(--ink-1)]">Apple Private Key (PEM format)</label>
                      <textarea
                        className="min-h-[110px] w-full rounded-[var(--rad-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[12px] text-[var(--ink-1)] outline-none placeholder:text-[var(--ink-3)] focus-visible:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-1"
                        value={activeConfig.private_key_pem || ''}
                        onChange={(e) =>
                          setEditModal((prev) => ({
                            ...prev,
                            config: prev.config ? { ...prev.config, private_key_pem: e.target.value } : null,
                          }))
                        }
                        placeholder={'留空表示不修改；输入 clear 清除\n-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----'}
                      />
                      <p className="text-[12px] text-[var(--ink-3)]">
                        如果直接在服务器配置了文件路径，可以使用下面的路径参数作为备用。
                      </p>
                    </div>

                    <Input
                      label="私钥文件路径 (备用)"
                      value={activeConfig.private_key_path || ''}
                      onChange={(e) =>
                        setEditModal((prev) => ({
                          ...prev,
                          config: prev.config ? { ...prev.config, private_key_path: e.target.value } : null,
                        }))
                      }
                      placeholder="/path/to/AuthKey_xxxx.p8"
                    />
                  </>
                )}

                <div className="mt-1 flex items-center justify-between gap-3 pt-1">
                  <span className="text-[13.5px] font-medium text-[var(--ink-1)]">启用该登录方式</span>
                  <Switch
                    checked={activeConfig.is_active}
                    onChange={(checked) => {
                      setEditModal((prev) => {
                        if (!prev.config) return prev;
                        if (!isWechatCombined || wechatTab === 'wechat') {
                          return { ...prev, config: { ...prev.config, is_active: checked } };
                        } else {
                          return { ...prev, wechatMpConfig: prev.wechatMpConfig ? { ...prev.wechatMpConfig, is_active: checked } : null };
                        }
                      });
                    }}
                    ariaLabel="启用该登录方式"
                  />
                </div>

                <div className="mt-2 flex items-center justify-end gap-2.5">
                  <Button
                    variant="secondary"
                    type="button"
                    onClick={() => setEditModal({ open: false, config: null, wechatMpConfig: null })}
                  >
                    取消
                  </Button>
                  <Button variant="primary" type="submit" loading={saving}>
                    {isWechatCombined
                      ? wechatTab === 'wechat'
                        ? '保存电脑网页扫码配置'
                        : '保存微信服务号配置'
                      : '保存配置'}
                  </Button>
                </div>
              </div>
            </form>
            )}
          </Modal>
        );
      })()}

      {/* Domain Verification Modal */}
      <Modal
        open={showVerifyModal}
        onClose={() => {
          setShowVerifyModal(false);
          setIsEditingVerify(false);
        }}
        title={isEditingVerify ? '编辑域名业务核验文件' : '新增域名业务核验文件'}
        preventCloseOnOverlayClick={true}
      >
        <form onSubmit={handleSaveVerification}>
          <div className="flex flex-col gap-4">
            <Input
              label="核验文件名 (如 MP_verify_xxxx.txt)"
              placeholder="MP_verify_abcdef123.txt"
              value={verifyForm.filename}
              disabled={isEditingVerify}
              onChange={(e) => setVerifyForm({ ...verifyForm, filename: e.target.value })}
              hint={
                isEditingVerify
                  ? '编辑已有核验文件时文件名已锁定；如需更换文件名请删除后新增'
                  : '微信或第三方平台提示下载的 txt 文件名（必须以 .txt 结尾）'
              }
              required
            />

            <div className="flex flex-col gap-1.5">
              <label className="text-[13px] font-medium text-[var(--ink-1)]">
                核验文件内容 (纯文本字符串)
              </label>
              <textarea
                className="min-h-[92px] w-full rounded-[var(--rad-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[13px] text-[var(--ink-1)] outline-none placeholder:text-[var(--ink-3)] focus-visible:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-1"
                placeholder="例如: 2f7c68832a839a8291…"
                value={verifyForm.content}
                onChange={(e) => setVerifyForm({ ...verifyForm, content: e.target.value })}
                required
              />
              <p className="text-[12px] text-[var(--ink-3)]">
                直接复制 txt 文件中的一整行随机字符串内容粘贴在此处即可。
              </p>
            </div>

            <div className="mt-2 flex items-center justify-end gap-2.5">
              <Button
                variant="secondary"
                type="button"
                onClick={() => setShowVerifyModal(false)}
              >
                取消
              </Button>
              <Button variant="primary" type="submit" loading={savingVerify}>
                保存并生效
              </Button>
            </div>
          </div>
        </form>
      </Modal>

      {/* 删除域名核验文件确认框 */}
      <ConfirmDialog
        open={Boolean(pendingDeleteVerifyFile)}
        onClose={() => setPendingDeleteVerifyFile(null)}
        title="删除域名核验文件"
        message={`确定要删除核验文件 ${pendingDeleteVerifyFile || ''} 的配置吗？删除后对应校验路由将停止返回内容。`}
        onConfirm={confirmDeleteVerification}
        confirmLabel="确认删除"
        confirmVariant="danger"
        loading={deletingVerifyFile}
      />

      {/* 未保存修改切 Tab 确认框 */}
      <ConfirmDialog
        open={Boolean(pendingTab)}
        onClose={() => setPendingTab(null)}
        title="放弃未保存的更改？"
        message="当前标签页存在未保存的配置修改，切换标签页后这些改动将会丢失。"
        onConfirm={() => {
          const next = pendingTab;
          setPendingTab(null);
          if (next) applyTabChange(next);
        }}
        confirmLabel="放弃并切换"
        confirmVariant="danger"
      />

      {/* 高危设置变更二次确认框 */}
      <ConfirmDialog
        open={dangerConfirm.open}
        onClose={() => setDangerConfirm((prev) => ({ ...prev, open: false }))}
        title={dangerConfirm.title}
        message={dangerConfirm.message}
        onConfirm={dangerConfirm.onConfirm}
        confirmLabel={dangerConfirm.confirmLabel}
        confirmVariant="danger"
      />
    </div>
  );
}

export default function AdminSettingsPage() {
  return (
    <Suspense fallback={<SettingsFormSkeleton fields={4} />}>
      <AdminSettingsContent />
    </Suspense>
  );
}
