'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import Modal from '@/components/ui/Modal';
import Collapsible from '@/components/ui/Collapsible';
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
  const [rawOpen, setRawOpen] = useState(false);
  const [displayLog, setDisplayLog] = useState<AuditLogDetailRecord | null>(log);
  if (log && log !== displayLog) {
    setDisplayLog(log);
  }
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setRawOpen(false);
  }

  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async (key: string, value: string) => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (!ok) return;
    setCopiedKey(key);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1500);
  };

  if (!displayLog) {
    return (
      <Modal open={open} onClose={onClose} title="日志详情" size="md">
        <div className="py-6 text-center text-[13px] text-[var(--ink-3)]">暂无日志详情</div>
      </Modal>
    );
  }

  const activeLog = displayLog;
  const actionLabel = formatAuditActionLabel(activeLog.action, activeLog.metadata);
  const metadataEntries = formatAuditMetadataEntries(activeLog.metadata);
  const hasRawMetadata = Boolean(activeLog.metadata && activeLog.metadata !== '{}');
  const prettyJSON = hasRawMetadata ? formatPrettyJSON(activeLog.metadata) : '';
  const friendlyUA = formatUA(activeLog.user_agent || '');
  const actorName =
    activeLog.user?.display_name || activeLog.user?.username || (activeLog.user_id ? '未知用户' : '系统自动触发');

  return (
    <Modal open={open} onClose={onClose} title="日志详情" size="md">
      <div className="flex flex-col gap-4">
        {/* 顶部事件摘要卡片 */}
        <section className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge variant={badgeVariant}>{actionLabel}</Badge>
            <span className="tnum font-mono text-[12px] text-[var(--ink-3)]">
              {formatFullTime(activeLog.created_at)}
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
              {activeLog.id}
            </span>
            <CopyButton
              text={activeLog.id}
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
                  <Avatar src={activeLog.user?.avatar_url} name={actorName} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium text-[var(--ink-1)] break-words">{actorName}</span>
                      {activeLog.user?.username && activeLog.user?.display_name !== activeLog.user?.username && (
                        <span className="font-mono text-[12px] text-[var(--ink-3)]">
                          @{activeLog.user.username}
                        </span>
                      )}
                    </div>
                    {activeLog.user?.email && (
                      <div className="text-[12px] text-[var(--ink-3)] break-all">{activeLog.user.email}</div>
                    )}
                    {activeLog.user_id && (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="break-all font-mono text-[11px] text-[var(--ink-3)]">
                          ID: {activeLog.user_id}
                        </span>
                        <CopyButton
                          text={activeLog.user_id}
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
                  {activeLog.ip_address || '—'}
                </span>
                {activeLog.location && (
                  <Badge variant="default" dot={false}>
                    {activeLog.location}
                  </Badge>
                )}
                {activeLog.ip_address && (
                  <CopyButton
                    text={activeLog.ip_address}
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
                  {activeLog.user_agent && (
                    <CopyButton
                      text={activeLog.user_agent}
                      label="复制 UA"
                      copiedKey={copiedKey}
                      itemKey="user_agent"
                      onCopy={handleCopy}
                    />
                  )}
                </div>
                {activeLog.user_agent && (
                  <div className="mt-1 break-all font-mono text-[11.5px] leading-relaxed text-[var(--ink-3)]">
                    {activeLog.user_agent}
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

        {/* 可平滑展开/收起的原始 JSON */}
        {hasRawMetadata && (
          <div className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/50">
            <button
              type="button"
              aria-expanded={rawOpen}
              onClick={() => setRawOpen((prev) => !prev)}
              className="flex w-full cursor-pointer select-none items-center justify-between gap-2 px-4 py-2.5 text-left text-[12.5px] font-medium text-[var(--ink-2)] transition-colors hover:text-[var(--ink-1)]"
            >
              <span className="inline-flex items-center gap-1.5">
                <Icon
                  icon="lucide:chevron-right"
                  width={14}
                  height={14}
                  className={rawOpen ? 'rotate-90 transition-transform duration-200' : 'transition-transform duration-200'}
                />
                <span>原始元数据 (JSON)</span>
              </span>
              <span className="text-[11px] text-[var(--ink-3)]">
                {rawOpen ? '点击收起' : '点击展开'}
              </span>
            </button>
            <Collapsible open={rawOpen}>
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
            </Collapsible>
          </div>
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
