'use client';

import { useState } from 'react';
import { Icon } from '@iconify/react';
import Modal from '@/components/ui/Modal';
import Avatar from '@/components/ui/Avatar';
import Badge, { type BadgeVariant } from '@/components/ui/Badge';
import Button from '@/components/ui/Button';
import { formatUA } from '@/lib/utils';
import {
  formatAuditActionLabel,
  formatAuditMetadataEntries,
} from '@/lib/audit-labels';

export interface AuditLogDetailRecord {
  id: string;
  user_id?: string;
  user?: {
    username?: string;
    display_name?: string;
    email?: string;
    avatar_url?: string | null;
  };
  action: string;
  ip_address?: string;
  location?: string;
  user_agent?: string;
  metadata?: string;
  created_at: string;
}

interface AuditLogDetailModalProps {
  open: boolean;
  onClose: () => void;
  log: AuditLogDetailRecord | null;
  badgeVariant?: BadgeVariant;
  description?: string;
  /** 用户视角隐藏 user_id 字段与内部系统标识 */
  hideUserSection?: boolean;
}

function CopyButton({
  text,
  label = '复制',
  copiedKey,
  itemKey,
  onCopy,
}: {
  text: string;
  label?: string;
  copiedKey: string | null;
  itemKey: string;
  onCopy: (key: string, value: string) => void;
}) {
  const isCopied = copiedKey === itemKey;
  return (
    <button
      type="button"
      onClick={() => onCopy(itemKey, text)}
      title={isCopied ? '已复制' : label}
      aria-label={isCopied ? '已复制' : label}
      className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--rad-xs)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 text-[11px] font-medium text-[var(--ink-3)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-1)]"
    >
      <Icon
        icon={isCopied ? 'lucide:check' : 'lucide:copy'}
        width={11}
        height={11}
        className={isCopied ? 'text-[var(--ok)]' : undefined}
      />
      <span>{isCopied ? '已复制' : label}</span>
    </button>
  );
}

function formatFullTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '—';
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatPrettyJSON(raw?: string): string {
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export default function AuditLogDetailModal({
  open,
  onClose,
  log,
  badgeVariant = 'default',
  description,
  hideUserSection = false,
}: AuditLogDetailModalProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1500);
    } catch {
      // 忽略无剪贴板权限环境
    }
  };

  if (!log) {
    return (
      <Modal open={open} onClose={onClose} title="日志详情" size="md">
        <div className="py-6 text-center text-[13px] text-[var(--ink-3)]">暂无日志详情</div>
      </Modal>
    );
  }

  const actionLabel = formatAuditActionLabel(log.action, log.metadata);
  const metadataEntries = formatAuditMetadataEntries(log.metadata);
  const hasRawMetadata = Boolean(log.metadata && log.metadata !== '{}');
  const prettyJSON = hasRawMetadata ? formatPrettyJSON(log.metadata) : '';
  const friendlyUA = formatUA(log.user_agent || '');
  const actorName =
    log.user?.display_name || log.user?.username || (log.user_id ? '未知用户' : '系统自动触发');

  return (
    <Modal open={open} onClose={onClose} title="日志详情" size="md">
      <div className="flex flex-col gap-4">
        {/* 顶部事件摘要卡片 */}
        <section className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge variant={badgeVariant}>{actionLabel}</Badge>
            <span className="tnum font-mono text-[12px] text-[var(--ink-3)]">
              {formatFullTime(log.created_at)}
            </span>
          </div>
          {description && (
            <p className="mt-2.5 text-[14px] font-medium leading-relaxed text-[var(--ink-1)] break-words">
              {description}
            </p>
          )}
          <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-2.5 text-[12px] text-[var(--ink-3)]">
            <span>日志 ID：</span>
            <span className="min-w-0 break-all font-mono text-[11.5px] text-[var(--ink-2)]">
              {log.id}
            </span>
            <CopyButton
              text={log.id}
              label="复制"
              copiedKey={copiedKey}
              itemKey="log_id"
              onCopy={handleCopy}
            />
          </div>
        </section>

        {/* 主体与网络终端区块 */}
        <section className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-1">
          <div className="divide-y divide-[var(--border-hairline)] text-[13px]">
            {!hideUserSection && (
              <div className="grid grid-cols-1 gap-1.5 py-3 sm:grid-cols-[112px_minmax(0,1fr)] sm:items-center">
                <div className="text-[12.5px] font-medium text-[var(--ink-3)]">操作主体</div>
                <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                  <Avatar src={log.user?.avatar_url} name={actorName} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium text-[var(--ink-1)] break-words">{actorName}</span>
                      {log.user?.username && log.user?.display_name !== log.user?.username && (
                        <span className="font-mono text-[12px] text-[var(--ink-3)]">
                          @{log.user.username}
                        </span>
                      )}
                    </div>
                    {log.user?.email && (
                      <div className="text-[12px] text-[var(--ink-3)] break-all">{log.user.email}</div>
                    )}
                    {log.user_id && (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="break-all font-mono text-[11px] text-[var(--ink-3)]">
                          ID: {log.user_id}
                        </span>
                        <CopyButton
                          text={log.user_id}
                          label="复制 ID"
                          copiedKey={copiedKey}
                          itemKey="user_id"
                          onCopy={handleCopy}
                        />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-1.5 py-3 sm:grid-cols-[112px_minmax(0,1fr)] sm:items-center">
              <div className="text-[12.5px] font-medium text-[var(--ink-3)]">源 IP 与地点</div>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="tnum font-mono text-[13px] font-medium text-[var(--ink-1)] break-all">
                  {log.ip_address || '—'}
                </span>
                {log.location && (
                  <Badge variant="default" dot={false}>
                    {log.location}
                  </Badge>
                )}
                {log.ip_address && (
                  <CopyButton
                    text={log.ip_address}
                    label="复制 IP"
                    copiedKey={copiedKey}
                    itemKey="ip_address"
                    onCopy={handleCopy}
                  />
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-1.5 py-3 sm:grid-cols-[112px_minmax(0,1fr)] sm:items-start">
              <div className="text-[12.5px] font-medium leading-6 text-[var(--ink-3)]">客户端终端</div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium leading-6 text-[var(--ink-1)]">{friendlyUA}</span>
                  {log.user_agent && (
                    <CopyButton
                      text={log.user_agent}
                      label="复制 UA"
                      copiedKey={copiedKey}
                      itemKey="user_agent"
                      onCopy={handleCopy}
                    />
                  )}
                </div>
                {log.user_agent && (
                  <div className="mt-1 break-all font-mono text-[11.5px] leading-relaxed text-[var(--ink-3)]">
                    {log.user_agent}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* 结构化业务详情区块 */}
        {metadataEntries.length > 0 && (
          <section className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-1">
            <div className="border-b border-[var(--border-hairline)] py-2.5 text-[12px] font-semibold text-[var(--ink-2)]">
              业务参数明细
            </div>
            <div className="divide-y divide-[var(--border-hairline)] text-[13px]">
              {metadataEntries.map((item) => (
                <div
                  key={item.key}
                  className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[112px_minmax(0,1fr)] sm:items-center"
                >
                  <div className="text-[12.5px] font-medium text-[var(--ink-3)]">{item.label}</div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {item.badge ? (
                      <Badge variant={item.badge}>{item.value}</Badge>
                    ) : (
                      <span
                        className={
                          item.mono
                            ? 'min-w-0 flex-1 break-all font-mono text-[12px] leading-relaxed text-[var(--ink-1)]'
                            : 'min-w-0 flex-1 break-words leading-relaxed text-[var(--ink-1)]'
                        }
                      >
                        {item.value}
                      </span>
                    )}
                    {item.copyable && (
                      <CopyButton
                        text={item.value}
                        label="复制"
                        copiedKey={copiedKey}
                        itemKey={`meta_${item.key}`}
                        onCopy={handleCopy}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 可折叠原始 JSON */}
        {hasRawMetadata && (
          <details className="group rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/50">
            <summary className="flex cursor-pointer select-none items-center justify-between gap-2 px-4 py-2.5 text-[12.5px] font-medium text-[var(--ink-2)] list-none [&::-webkit-details-marker]:hidden">
              <span className="inline-flex items-center gap-1.5">
                <Icon
                  icon="lucide:chevron-right"
                  width={14}
                  height={14}
                  className="transition-transform duration-150 group-open:rotate-90"
                />
                <span>原始元数据 (JSON)</span>
              </span>
              <span className="text-[11px] text-[var(--ink-3)]">点击展开</span>
            </summary>
            <div className="border-t border-[var(--border-hairline)] p-3">
              <div className="mb-2 flex justify-end">
                <CopyButton
                  text={prettyJSON}
                  label="复制 JSON"
                  copiedKey={copiedKey}
                  itemKey="raw_json"
                  onCopy={handleCopy}
                />
              </div>
              <pre className="m-0 whitespace-pre-wrap break-all rounded-[var(--rad-xs)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 font-mono text-[12px] leading-relaxed text-[var(--ink-1)]">
                {prettyJSON}
              </pre>
            </div>
          </details>
        )}

        <div className="flex justify-end pt-1">
          <Button type="button" variant="secondary" onClick={onClose}>
            关闭
          </Button>
        </div>
      </div>
    </Modal>
  );
}
