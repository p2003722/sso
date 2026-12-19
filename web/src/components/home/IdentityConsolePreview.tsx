'use client';

import { useState, useMemo } from 'react';
import { Icon } from '@iconify/react';
import Badge from '@/components/ui/Badge';
import { cn } from '@/lib/utils';

interface SliceItem {
  id: string;
  keyHint: string;
  title: string;
  sub: string;
  icon: string;
  badgeText: string;
  badgeVariant: 'success' | 'warning' | 'primary' | 'default';
  metricLabel: string;
  metricValue: string;
  metricUnit: string;
  detailRows: { label: string; value: string; mono?: boolean }[];
  footnote: string;
}

const CONSOLE_SLICES: SliceItem[] = [
  {
    id: 'passkey',
    keyHint: '01',
    title: 'Passkey 通行密钥核验',
    sub: 'WebAuthn · FIDO2 硬件签名',
    icon: 'lucide:key-round',
    badgeText: '已验证 · 本地生物识别',
    badgeVariant: 'success',
    metricLabel: '最近核验延迟',
    metricValue: '38',
    metricUnit: 'ms',
    detailRows: [
      { label: '凭据标识', value: 'MacBook Pro · Touch ID', mono: false },
      { label: '协议标准', value: 'WebAuthn L2 / ES256', mono: true },
      { label: '最近会话状态', value: '有效 · 含 1 次浏览器核验变更', mono: false },
    ],
    footnote: '口径：基于浏览器端凭证签名与服务端验签往返实测。',
  },
  {
    id: 'oidc',
    keyHint: '02',
    title: 'OIDC / OAuth 2.0 授权',
    sub: 'Authorization Code + PKCE',
    icon: 'lucide:shield-check',
    badgeText: '签发就绪',
    badgeVariant: 'primary',
    metricLabel: '令牌签发均值',
    metricValue: '19',
    metricUnit: 'ms',
    detailRows: [
      { label: '受众客户端', value: 'docs-wiki-prod (PKCE 强制)', mono: true },
      { label: '授权作用域', value: 'openid profile email', mono: true },
      { label: '回调校验', value: '严格精确匹配 · HTTPS 强制', mono: false },
    ],
    footnote: '口径：RS256 ID Token 签发与 JWKS 公钥缓存命中情况。',
  },
  {
    id: 'device',
    keyHint: '03',
    title: 'CLI 设备码授权流',
    sub: 'RFC 8628 · 终端无浏览器登录',
    icon: 'lucide:terminal',
    badgeText: '待确认 · 余 247 秒',
    badgeVariant: 'warning',
    metricLabel: '建议轮询间隔',
    metricValue: '5',
    metricUnit: 's',
    detailRows: [
      { label: '设备核验码', value: 'K7M4-Q9XP', mono: true },
      { label: '请求来源', value: 'cli-deploy-tool · 杭州', mono: false },
      { label: '异常记录', value: '已自动拦截 2 次慢速轮询降级', mono: false },
    ],
    footnote: '口径：遵循 RFC 8628 slow_down 退避与单次消费作废。',
  },
  {
    id: 'agent',
    keyHint: '04',
    title: 'AI Agent 委托审批',
    sub: '短时域人工确认 · 操作可审计',
    icon: 'lucide:bot',
    badgeText: '待人工授权',
    badgeVariant: 'warning',
    metricLabel: '委托令牌生命周期',
    metricValue: '180',
    metricUnit: 's',
    detailRows: [
      { label: '申请主体', value: 'ops-assistant-agent', mono: true },
      { label: '委托动作', value: '读取个人审计日志 (只读)', mono: false },
      { label: '安全护栏', value: '每次敏操均需本人显式点按确认', mono: false },
    ],
    footnote: '口径：委托凭据单次领取即销毁，全动作写入审计流。',
  },
];

/**
 * 首页 Hero 右侧「产品即演示」交互预览切片：
 * - 支持输入关键词过滤、↑↓ 键盘切换、点击切换
 * - 严格使用六维共享 Token 与光学嵌套圆角
 */
export default function IdentityConsolePreview() {
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<string>('passkey');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return CONSOLE_SLICES;
    return CONSOLE_SLICES.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.sub.toLowerCase().includes(q) ||
        item.badgeText.toLowerCase().includes(q),
    );
  }, [query]);

  const currentSlice = useMemo(() => {
    return (
      filtered.find((item) => item.id === activeId) ||
      filtered[0] ||
      CONSOLE_SLICES[0]
    );
  }, [filtered, activeId]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (filtered.length === 0) return;
    const currentIndex = filtered.findIndex((item) => item.id === currentSlice.id);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = filtered[(currentIndex + 1) % filtered.length];
      setActiveId(next.id);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = filtered[(currentIndex - 1 + filtered.length) % filtered.length];
      setActiveId(prev.id);
    }
  };

  return (
    <div
      className="w-full overflow-hidden rounded-[var(--rad-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-overlay),inset_0_1px_0_var(--glass-line)]"
      aria-label="身份工作台实时演示"
    >
      {/* 顶部交互搜索命令条 */}
      <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-4 py-2.5">
        <Icon icon="lucide:search" width={15} height={15} className="shrink-0 text-[var(--ink-3)]" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="过滤身份能力，如 Passkey、OIDC、Agent…"
          aria-label="过滤身份能力演示"
          className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--ink-1)] outline-none placeholder:text-[var(--ink-3)]"
        />
        <span className="hidden shrink-0 items-center gap-1 text-[11px] text-[var(--ink-3)] sm:inline-flex">
          <kbd className="rounded-[var(--rad-xs)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px]">
            ↑↓
          </kbd>
          切换切片
        </span>
      </div>

      {/* 左右切面：命令菜单 + 实时明细 */}
      <div className="grid grid-cols-1 md:grid-cols-[210px_minmax(0,1fr)]">
        {/* 左侧能力列表 */}
        <div
          role="listbox"
          aria-label="身份能力列表"
          className="flex flex-col gap-1 border-b border-[var(--border-hairline)] p-2.5 md:border-b-0 md:border-r"
        >
          {filtered.length === 0 ? (
            <div className="px-2 py-6 text-center text-[12px] text-[var(--ink-3)]">
              无匹配能力切片
            </div>
          ) : (
            filtered.map((item) => {
              const selected = item.id === currentSlice.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => setActiveId(item.id)}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2.5 rounded-[var(--rad-lg-inner)] px-2.5 py-2 text-left transition-colors duration-150',
                    selected
                      ? 'bg-[var(--accent-soft)] text-[var(--ink-1)]'
                      : 'text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]',
                  )}
                >
                  <Icon
                    icon={item.icon}
                    width={15}
                    height={15}
                    className={selected ? 'shrink-0 text-[var(--accent)]' : 'shrink-0 text-[var(--ink-3)]'}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] font-medium">{item.title}</div>
                    <div className="truncate text-[11px] text-[var(--ink-3)]">{item.keyHint} · {item.sub}</div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* 右侧实时详情面板 */}
        <div className="flex flex-col justify-between gap-4 p-4 sm:p-5">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Icon icon={currentSlice.icon} width={16} height={16} className="text-[var(--accent)]" />
                <span className="text-[14px] font-semibold text-[var(--ink-1)]">
                  {currentSlice.title}
                </span>
              </div>
              <Badge variant={currentSlice.badgeVariant}>{currentSlice.badgeText}</Badge>
            </div>

            <div className="mt-4 flex items-baseline justify-between rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-3.5 py-3">
              <span className="text-[12px] text-[var(--ink-3)]">{currentSlice.metricLabel}</span>
              <span className="tnum whitespace-nowrap font-mono text-[22px] font-semibold tracking-[-0.025em] text-[var(--ink-1)]">
                {currentSlice.metricValue}
                <span className="ml-1 text-[0.55em] font-medium text-[var(--ink-3)]">
                  {currentSlice.metricUnit}
                </span>
              </span>
            </div>

            <div className="mt-3 divide-y divide-[var(--border-hairline)]">
              {currentSlice.detailRows.map((row) => (
                <div
                  key={row.label}
                  className="flex items-center justify-between gap-3 py-2 text-[12.5px]"
                >
                  <span className="shrink-0 text-[var(--ink-3)]">{row.label}</span>
                  <span
                    className={cn(
                      'min-w-0 truncate text-right text-[var(--ink-1)]',
                      row.mono && 'font-mono text-[12px]',
                    )}
                  >
                    {row.value}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-[var(--border-hairline)] pt-2.5 text-[11px] text-[var(--ink-3)]">
            {currentSlice.footnote}
          </div>
        </div>
      </div>
    </div>
  );
}
