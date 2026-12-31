'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useRouter, usePathname } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import { toggleTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

interface Cmd {
  id: string;
  label: string;
  hint?: string;
  keywords?: string;
  icon: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * ⌘K 命令面板（基于 Radix Dialog Primitives）：
 * - 键盘：⌘K / Ctrl+K 开关、↑↓ 选择、Enter 执行、Esc 关闭
 */
export default function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const router = useRouter();
  const pathname = usePathname() || '/home';
  const { user, accounts, maxAccounts, isAdmin, logoutAccount } = useAuth();
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const cmds = useMemo<Cmd[]>(() => {
    const go = (path: string) => () => {
      window.dispatchEvent(new CustomEvent('sso:console-navigate', { detail: { href: path } }));
    };
    const list: Cmd[] = [
      {
        id: 'home',
        label: '前往：账号首页',
        hint: '个人',
        keywords: '首页 home 概览 搜索 建议',
        icon: 'lucide:house',
        run: go('/home'),
      },
      {
        id: 'profile',
        label: '前往：个人信息',
        hint: '个人',
        keywords: '头像 昵称 用户名 邮箱 手机 资料 三方绑定',
        icon: 'lucide:id-card',
        run: go('/profile'),
      },
      {
        id: 'security',
        label: '前往：安全性与登录',
        hint: '个人',
        keywords: '密码 修改密码 通行密钥 passkey 2fa totp 两步验证 注销',
        icon: 'lucide:shield-check',
        run: go('/security'),
      },
      {
        id: 'orders',
        label: '前往：付款与订单',
        hint: '个人',
        keywords: '订单 付款 支付 退款 账单 paygate',
        icon: 'lucide:wallet',
        run: go('/orders'),
      },
      {
        id: 'apps-auth',
        label: '前往：关联的应用',
        hint: '个人',
        keywords: '授权 第三方 应用 oauth 解绑 撤销',
        icon: 'lucide:blocks',
        run: go('/authorized-apps'),
      },
      {
        id: 'agent-delegations',
        label: '前往：Agent 委托授权',
        hint: '个人',
        keywords: 'agent ai 委托 确认 授权 代理',
        icon: 'lucide:bot',
        run: go('/agent-delegations'),
      },
      {
        id: 'sessions',
        label: '前往：会话管理',
        hint: '个人',
        keywords: '设备 登录 终端 在线 强退 下线 注销',
        icon: 'lucide:monitor',
        run: go('/sessions'),
      },
      {
        id: 'logs',
        label: '前往：安全日志',
        hint: '个人',
        keywords: '记录 审计 ip 历史 登录记录',
        icon: 'lucide:file-text',
        run: go('/logs'),
      },
      {
        id: 'theme',
        label: '切换浅色 / 深色主题',
        hint: '外观',
        icon: 'lucide:sun-moon',
        run: () => {
          toggleTheme();
        },
      },
    ];
    if (isAdmin) {
      list.push(
        { id: 'admin', label: '前往：控制面板', hint: '管理', icon: 'lucide:layout-dashboard', run: go('/admin') },
        { id: 'admin-users', label: '前往：用户管理', hint: '管理', keywords: '用户 禁用 重置 密码 账号', icon: 'lucide:users', run: go('/admin/users') },
        { id: 'admin-apps', label: '前往：应用管理', hint: '管理', keywords: '应用 oauth oidc 客户端 密钥', icon: 'lucide:layout-grid', run: go('/admin/apps') },
        { id: 'admin-logs', label: '前往：审计日志', hint: '管理', keywords: '审计 日志 安全 记录', icon: 'lucide:scroll-text', run: go('/admin/logs') },
        { id: 'admin-ai', label: '前往：AI 运维', hint: '管理', keywords: 'ai 巡检 运维 助手', icon: 'lucide:sparkles', run: go('/admin/ai') },
        { id: 'admin-settings', label: '前往：系统设置', hint: '管理', keywords: '邮件 smtp 短信 sms 支付 paygate 社交 设置', icon: 'lucide:settings', run: go('/admin/settings') },
      );
    }
    const otherAccounts = accounts.filter((acc) => acc.user_id !== user?.id && !acc.is_active);
    for (const acc of otherAccounts) {
      const accName = acc.display_name || acc.username;
      list.push({
        id: `switch-${acc.user_id}`,
        label: `切换账号：${accName}`,
        hint: acc.email || `@${acc.username}`,
        keywords: `切换 账号 ${accName} ${acc.username} ${acc.email || ''}`,
        icon: 'lucide:user-round',
        run: () => {
          window.dispatchEvent(new CustomEvent('sso:switch-account', { detail: { userId: acc.user_id } }));
        },
      });
    }
    if (accounts.length < maxAccounts) {
      list.push({
        id: 'add-account',
        label: '添加其他账号',
        hint: '账号',
        keywords: '添加 切换 多账号 登录 其他',
        icon: 'lucide:plus',
        run: () => router.push(`/login?add_account=1&redirect=${encodeURIComponent(pathname)}`),
      });
    }
    list.push({
      id: 'logout',
      label: '退出当前账号',
      hint: '账号',
      icon: 'lucide:log-out',
      run: () => {
        void logoutAccount().then((res) => {
          if (res.remainingCount === 0) {
            router.replace('/login');
          }
        });
      },
    });
    return list;
  }, [router, pathname, user?.id, accounts, maxAccounts, isAdmin, logoutAccount]);

  const view = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cmds;
    return cmds.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        (c.hint || '').toLowerCase().includes(q) ||
        (c.keywords || '').toLowerCase().includes(q),
    );
  }, [cmds, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);

  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setQuery('');
      setSel(0);
    }
  }

  const activeSel = view.length === 0 ? 0 : Math.min(sel, view.length - 1);

  const execute = (cmd: Cmd) => {
    onOpenChange(false);
    cmd.run();
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-[1000] bg-[var(--scrim)] backdrop-blur-[2px]" />
        <Dialog.Content
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            inputRef.current?.focus();
          }}
          className="anim-palette fixed left-1/2 top-[14vh] z-[1001] w-[92vw] max-w-[540px] -translate-x-1/2 overflow-hidden rounded-[24px] bg-[var(--bg-surface)] shadow-[var(--shadow-overlay)] outline-none dark:ring-1 dark:ring-white/[0.08]"
        >
          <Dialog.Title className="sr-only">全局命令面板</Dialog.Title>
          <Dialog.Description className="sr-only">
            输入关键词检索并快速跳转到设置页或执行快捷操作
          </Dialog.Description>

          <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-4">
            <Icon icon="lucide:search" width={16} height={16} className="shrink-0 text-[var(--ink-3)]" />
            <input
              ref={inputRef}
              aria-label="搜索命令或页面"
              enterKeyHint="go"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSel(0);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSel((v) => Math.min(v + 1, Math.max(0, view.length - 1)));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSel((v) => Math.max(v - 1, 0));
                } else if (e.key === 'Enter' && view[activeSel]) {
                  e.preventDefault();
                  execute(view[activeSel]);
                }
              }}
              placeholder="输入命令或页面名称…"
              className="h-12 w-full bg-transparent text-[16px] sm:text-[14px] text-[var(--ink-1)] outline-none placeholder:text-[var(--ink-3)]"
            />
            <kbd className="shrink-0 rounded-[var(--rad-xs)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-3)]">
              ESC
            </kbd>
          </div>

          <div className="max-h-[320px] overflow-y-auto p-1.5">
            {view.length === 0 ? (
              <div className="px-4 py-8 text-center text-[13px] text-[var(--ink-3)]">
                没有匹配的命令或页面
              </div>
            ) : (
              view.map((c, i) => (
                <button
                  key={c.id}
                  type="button"
                  onMouseEnter={() => setSel(i)}
                  onClick={() => execute(c)}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2.5 rounded-[var(--rad-lg-inner)] px-3 py-2.5 text-left text-[13.5px] font-medium transition-colors',
                    i === activeSel
                      ? 'bg-[var(--bg-active)] text-[var(--nav-active-ink)]'
                      : 'text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]',
                  )}
                >
                  <Icon
                    icon={c.icon}
                    width={16}
                    height={16}
                    className={i === activeSel ? 'shrink-0 text-[var(--nav-active-ink)]' : 'shrink-0 text-[var(--ink-3)]'}
                  />
                  <span className="flex-1 truncate">{c.label}</span>
                  {c.hint && (
                    <span className="text-[11px] font-normal text-[var(--ink-3)]">{c.hint}</span>
                  )}
                </button>
              ))
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
