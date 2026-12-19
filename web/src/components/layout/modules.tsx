'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import Card from '@/components/ui/Card';
import Skeleton from '@/components/ui/Skeleton';
import { cn } from '@/lib/utils';

export function ModuleCard({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card padding="sm" className="px-5 py-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold text-[var(--ink-1)]">{title}</h2>
        {action}
      </div>
      {children}
    </Card>
  );
}

type HueType = 'accent' | 'blue' | 'purple' | 'teal' | 'orange' | 'warn' | 'err';

interface InfoItem {
  icon: string;
  hue: HueType;
  text: ReactNode;
}

function getHueClass(hue: HueType): string {
  switch (hue) {
    case 'warn':
    case 'orange':
      return 'bg-[var(--warn-soft)] text-[var(--warn)]';
    case 'err':
      return 'bg-[var(--err-soft)] text-[var(--err)]';
    case 'accent':
      return 'bg-[var(--accent-soft)] text-[var(--accent)]';
    default:
      return 'bg-[var(--bg-sunken)] text-[var(--ink-2)]';
  }
}

/** 提示/须知清单模块 */
export function InfoModule({ title, items }: { title: string; items: InfoItem[] }) {
  return (
    <ModuleCard title={title}>
      <div className="flex flex-col divide-y divide-[var(--border-hairline)]">
        {items.map((it, i) => (
          <div key={i} className="flex items-start gap-2.5 py-2.5 first:pt-0 last:pb-0 text-[13px] text-[var(--ink-2)]">
            <span
              className={cn(
                'mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--rad-xs)]',
                getHueClass(it.hue),
              )}
            >
              <Icon icon={it.icon} width={12} height={12} />
            </span>
            <span className="min-w-0 flex-1 leading-snug">{it.text}</span>
          </div>
        ))}
      </div>
    </ModuleCard>
  );
}

/** 链接快捷模块 */
export function LinksModule({
  title,
  links,
}: {
  title: string;
  links: { href: string; icon: string; hue: string; label: ReactNode }[];
}) {
  return (
    <ModuleCard title={title}>
      <div className="flex flex-col gap-1">
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className="flex items-center gap-2.5 rounded-[var(--rad-sm)] px-2 py-2 text-[13px] text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
          >
            <span
              className={cn(
                'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--rad-xs)]',
                getHueClass((l.hue as HueType) || 'accent'),
              )}
            >
              <Icon icon={l.icon} width={13} height={13} />
            </span>
            <span className="min-w-0 flex-1 truncate">{l.label}</span>
            <Icon icon="lucide:chevron-right" width={14} height={14} className="shrink-0 text-[var(--ink-3)]" />
          </Link>
        ))}
      </div>
    </ModuleCard>
  );
}

const ACTION_LABELS: Record<string, string> = {
  login: '密码登录',
  login_code: '验证码登录',
  login_2fa: '两步验证登录',
  login_passkey: '通行密钥登录',
  social_login: '社交登录',
  miniapp_login: '小程序登录',
  logout: '登出',
  app_authorize: '授权应用',
  app_unauthorize: '撤销授权',
  app_login: '应用登录',
  update_password: '修改密码',
  bind_email: '绑定邮箱',
  bind_phone: '绑定手机',
  session_auto_revoke: '会话超限清理',
  device_flow_approve: '设备登录授权',
  device_flow_deny: '拒绝设备登录',
  device_flow_token: '设备令牌发放',
  agent_delegation_request: 'Agent 委托请求',
  agent_delegation_approve: '批准 Agent 委托',
  agent_delegation_deny: '拒绝 Agent 委托',
  agent_delegation_consume: 'Agent 领取委托令牌',
  ai_assistant_chat: 'AI 助手对话',
  ai_assistant_disable_user: 'AI 助手禁用用户',
  ai_assistant_enable_user: 'AI 助手启用用户',
  ai_assistant_revoke_sessions: 'AI 助手强退会话',
  dynamic_client_register: '动态注册客户端',
};

/** 最近账号活动模块（用户侧） */
export function ActivityModule({ title = '最近活动' }: { title?: string }) {
  const [logs, setLogs] = useState<
    Array<{ id: string; action: string; location?: string; created_at: string }> | null
  >(null);

  useEffect(() => {
    let active = true;
    fetch('/api/user/logs?page=1&page_size=4', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active) setLogs(data?.logs ?? []);
      })
      .catch(() => {
        if (active) setLogs([]);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <ModuleCard
      title={title}
      action={
        <Link href="/logs" className="text-[12px] font-medium text-[var(--accent)] hover:underline">
          全部
        </Link>
      }
    >
      {logs === null ? (
        <div className="flex flex-col gap-2.5 py-1">
          <Skeleton width="100%" height="14px" />
          <Skeleton width="88%" height="14px" />
          <Skeleton width="94%" height="14px" />
        </div>
      ) : logs.length === 0 ? (
        <p className="py-2 text-[13px] text-[var(--ink-3)]">— 暂无活动记录</p>
      ) : (
        <div className="divide-y divide-[var(--border-hairline)]">
          {logs.map((log) => (
            <div key={log.id} className="flex items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0 text-[12.5px]">
              <div className="min-w-0 flex-1 truncate">
                <span className="font-medium text-[var(--ink-1)]">
                  {ACTION_LABELS[log.action] || log.action}
                </span>
                {log.location && (
                  <span className="ml-1.5 text-[var(--ink-3)]">· {log.location}</span>
                )}
              </div>
              <span className="tnum shrink-0 whitespace-nowrap font-mono text-[11px] text-[var(--ink-3)]">
                {new Date(log.created_at).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </div>
          ))}
        </div>
      )}
    </ModuleCard>
  );
}

/** 最近审计模块（管理侧） */
export function AdminActivityModule() {
  const [logs, setLogs] = useState<
    Array<{ id: string; action: string; username?: string; created_at: string }> | null
  >(null);

  useEffect(() => {
    let active = true;
    fetch('/api/admin/logs?page=1&page_size=5', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active) setLogs(data?.logs ?? []);
      })
      .catch(() => {
        if (active) setLogs([]);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <ModuleCard
      title="最近审计"
      action={
        <Link href="/admin/logs" className="text-[12px] font-medium text-[var(--accent)] hover:underline">
          全部
        </Link>
      }
    >
      {logs === null ? (
        <div className="flex flex-col gap-2.5 py-1">
          <Skeleton width="100%" height="14px" />
          <Skeleton width="88%" height="14px" />
          <Skeleton width="94%" height="14px" />
        </div>
      ) : logs.length === 0 ? (
        <p className="py-2 text-[13px] text-[var(--ink-3)]">— 暂无审计记录</p>
      ) : (
        <div className="divide-y divide-[var(--border-hairline)]">
          {logs.map((log) => (
            <div key={log.id} className="flex items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0 text-[12.5px]">
              <div className="min-w-0 flex-1 truncate">
                <span className="font-medium text-[var(--ink-1)]">{log.username || '系统'}</span>
                <span className="ml-1.5 text-[var(--ink-2)]">
                  {ACTION_LABELS[log.action] || log.action}
                </span>
              </div>
              <span className="tnum shrink-0 whitespace-nowrap font-mono text-[11px] text-[var(--ink-3)]">
                {new Date(log.created_at).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </div>
          ))}
        </div>
      )}
    </ModuleCard>
  );
}
