'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import Card from '@/components/ui/Card';
import Skeleton from '@/components/ui/Skeleton';
import EmptyState from '@/components/ui/EmptyState';
import { cn } from '@/lib/utils';
import { formatAuditActionLabel } from '@/lib/audit-labels';
import { peekPrefetched } from '@/lib/prefetch-pool';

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
    <Card padding="sm" className="rounded-[20px] px-5 py-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[14px] font-medium text-[var(--ink-1)]">{title}</h2>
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
                'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--rad-xs)]',
                getHueClass(it.hue),
              )}
            >
              <Icon icon={it.icon} width={12} height={12} />
            </span>
            <span className="min-w-0 flex-1 leading-5">{it.text}</span>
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
  links: { href: string; icon: string; hue: string; label: ReactNode; external?: boolean }[];
}) {
  return (
    <ModuleCard title={title}>
      <div className="flex flex-col gap-1">
        {links.map((l) => {
          const itemClassName =
            'group flex items-center gap-2.5 rounded-[var(--rad-sm)] px-2 py-2 text-[13px] text-[var(--ink-2)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] active:scale-[0.985]';
          const content = (
            <>
              <span
                className={cn(
                  'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--rad-xs)] transition-transform duration-150 group-hover:scale-105',
                  getHueClass((l.hue as HueType) || 'accent'),
                )}
              >
                <Icon icon={l.icon} width={13} height={13} />
              </span>
              <span className="min-w-0 flex-1 truncate leading-5">{l.label}</span>
              <Icon
                icon={l.external ? 'lucide:external-link' : 'lucide:chevron-right'}
                width={14}
                height={14}
                className="shrink-0 text-[var(--ink-3)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--accent)]"
              />
            </>
          );
          if (l.external) {
            return (
              <a
                key={l.href}
                href={l.href}
                target="_blank"
                rel="noopener noreferrer"
                className={itemClassName}
              >
                {content}
              </a>
            );
          }
          return (
            <Link key={l.href} href={l.href} className={itemClassName}>
              {content}
            </Link>
          );
        })}
      </div>
    </ModuleCard>
  );
}

/** 最近账号活动模块（用户侧） */
export function ActivityModule({ title = '最近活动' }: { title?: string }) {
  const [logs, setLogs] = useState<
    Array<{ id: string; action: string; metadata?: string; location?: string; created_at: string }> | null
  >(() => {
    const hit = peekPrefetched<{
      logs?: Array<{ id: string; action: string; metadata?: string; location?: string; created_at: string }>;
    }>('/api/user/logs?page=1&page_size=4');
    return hit?.logs ?? null;
  });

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
        <EmptyState size="xs" title="暂无活动记录" />
      ) : (
        <div className="divide-y divide-[var(--border-hairline)]">
          {logs.map((log) => (
            <div key={log.id} className="flex items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0 text-[12.5px]">
              <div className="min-w-0 flex-1 truncate">
                <span className="font-medium text-[var(--ink-1)]">
                  {formatAuditActionLabel(log.action, log.metadata)}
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
    Array<{
      id: string;
      user_id?: string;
      action: string;
      metadata?: string;
      user?: { username?: string; display_name?: string; avatar_url?: string | null };
      created_at: string;
    }> | null
  >(() => {
    const hit = peekPrefetched<{
      logs?: Array<{
        id: string;
        user_id?: string;
        action: string;
        metadata?: string;
        user?: { username?: string; display_name?: string; avatar_url?: string | null };
        created_at: string;
      }>;
    }>('/api/admin/logs?page=1&page_size=5');
    return hit?.logs ?? null;
  });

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
        <EmptyState size="xs" title="暂无审计记录" />
      ) : (
        <div className="divide-y divide-[var(--border-hairline)]">
          {logs.map((log) => {
            const actor = log.user?.display_name || log.user?.username || (log.user_id ? '未知用户' : '系统');
            return (
              <div key={log.id} className="flex items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0 text-[12.5px]">
                <div className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-[var(--ink-1)]">{actor}</span>
                  <span className="ml-1.5 text-[var(--ink-2)]">
                    {formatAuditActionLabel(log.action, log.metadata)}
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
            );
          })}
        </div>
      )}
    </ModuleCard>
  );
}
