'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { formatUA } from '@/lib/utils';
import Button from '@/components/ui/Button';
import Badge, { type BadgeVariant } from '@/components/ui/Badge';
import TableSkeleton from '@/components/skeleton/TableSkeleton';
import Pagination from '@/components/ui/Pagination';
import EmptyState from '@/components/ui/EmptyState';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { InfoModule, LinksModule } from '@/components/layout/modules';
import AuditLogDetailModal from '@/components/audit/AuditLogDetailModal';
import { formatAuditActionLabel } from '@/lib/audit-labels';
import { peekPrefetched } from '@/lib/prefetch-pool';

interface LogEntry {
  id: string;
  action: string;
  ip_address: string;
  location?: string;
  user_agent: string;
  metadata?: string;
  created_at: string;
}

const actionTypeBadge: Record<string, BadgeVariant> = {
  login: 'success',
  login_failed: 'error',
  login_code: 'success',
  logout: 'default',
  register: 'primary',
  social_login: 'success',
  social_link: 'primary',
  social_unlink: 'warning',
  app_create: 'primary',
  app_update: 'default',
  app_delete: 'error',
  app_authorize: 'success',
  app_login: 'success',
  miniapp_auto_register: 'primary',
  bind_phone_miniapp: 'primary',
  update_app_miniapp_credentials: 'warning',
  miniapp_login: 'success',
  miniapp_authorize: 'success',
  app_unauthorize: 'error',
  user_enable: 'success',
  user_disable: 'error',
  upload_ip2region_db: 'warning',
  admin_test_sms: 'default',
  admin_test_smtp: 'default',
  bind_email: 'primary',
  unbind_email: 'error',
  bind_phone: 'primary',
  unbind_phone: 'error',
  update_password: 'warning',
  cancel_account: 'error',
  recover_account: 'success',
  update_system_settings: 'warning',
  update_social_config: 'warning',
  admin_unbind_social: 'error',
  admin_unbind_email: 'error',
  admin_unbind_phone: 'error',
  admin_delete_user: 'error',
  admin_reset_2fa: 'error',
  login_2fa: 'success',
  login_2fa_failed: 'error',
  enable_2fa: 'success',
  disable_2fa: 'error',
  revoke_other_sessions: 'warning',
  unbind_totp: 'error',
  bind_passkey: 'primary',
  login_passkey: 'success',
  unbind_passkey: 'error',
  security_verify_passkey: 'success',
  login_2fa_passkey: 'success',
  social_bind_passkey: 'success',
  social_bind_exist: 'success',
  social_bind_new: 'success',
  admin_unbind_passkey: 'error',
  admin_generate_password_reset_code: 'warning',
  reset_password_by_admin_code: 'warning',
  relay_login: 'success',
  relay_login_approve: 'warning',
  relay_login_deny: 'warning',
  session_auto_revoke: 'warning',
  session_browser_changed: 'warning',
  device_flow_approve: 'success',
  device_flow_deny: 'warning',
  device_flow_token: 'success',
  agent_delegation_request: 'primary',
  agent_delegation_approve: 'success',
  agent_delegation_deny: 'warning',
  agent_delegation_consume: 'success',
  ai_assistant_chat: 'default',
  ai_assistant_disable_user: 'error',
  ai_assistant_enable_user: 'success',
  ai_assistant_revoke_sessions: 'warning',
  dynamic_client_register: 'primary',
};

function formatActionLabel(log: LogEntry): string {
  let actionLabel = formatAuditActionLabel(log.action, log.metadata);
  if (log.metadata) {
    try {
      const meta = JSON.parse(log.metadata);
      if (meta && typeof meta === 'object') {
        if (meta.requires_2fa) actionLabel += ' (需两步验证)';
        if ((log.action === 'app_login' || log.action === 'miniapp_login') && meta.app_name) {
          actionLabel = `登录应用: ${meta.app_name}`;
        } else if ((log.action === 'app_authorize' || log.action === 'miniapp_authorize') && meta.app_name) {
          actionLabel = `授权应用: ${meta.app_name}`;
        } else if (log.action === 'bind_phone_miniapp' && meta.phone) {
          actionLabel = `小程序绑定手机号: ${meta.phone}`;
        } else if (log.action === 'update_app_miniapp_credentials' && meta.app_name) {
          actionLabel = `更新小程序凭据: ${meta.app_name}`;
        } else if (log.action === 'app_unauthorize' && meta.app_name) {
          actionLabel = `撤销授权: ${meta.app_name}`;
        } else if (log.action === 'logout' && meta.client_name) {
          actionLabel = `退出登录 (${meta.client_name})`;
        }
      }
    } catch {
      // 忽略异常 metadata JSON
    }
  }
  return actionLabel;
}

export default function LogsPage() {
  const router = useRouter();
  const [initialLogsResp] = useState<{ logs?: LogEntry[]; total?: number } | null>(() =>
    peekPrefetched<{ logs?: LogEntry[]; total?: number }>('/api/user/logs?page=1&page_size=10'),
  );
  const [logs, setLogs] = useState<LogEntry[]>(() => initialLogsResp?.logs || []);
  const [logsPage, setLogsPage] = useState(1);
  const [logsTotal, setLogsTotal] = useState(() => initialLogsResp?.total || 0);
  const [pageSize, setPageSize] = useState(10);
  const [loadingLogs, setLoadingLogs] = useState(() => !initialLogsResp);
  const [selectedLog, setSelectedLog] = useState<LogEntry | null>(null);
  const [logsError, setLogsError] = useState('');
  const reqIdRef = useRef(0);

  const fetchLogs = async (page: number, size: number = pageSize) => {
    const reqId = ++reqIdRef.current;
    setLoadingLogs(true);
    setLogsError('');
    try {
      const res = await fetch(`/api/user/logs?page=${page}&page_size=${size}`, { credentials: 'include' });
      if (reqId !== reqIdRef.current) return;
      if (res.ok) {
        const data = await res.json();
        if (reqId !== reqIdRef.current) return;
        setLogs(data.logs || []);
        setLogsTotal(data.total || 0);
        setLogsPage(page);
      } else if (res.status === 401) {
        router.replace('/login?redirect=%2Flogs');
      } else {
        setLogsError('加载安全日志失败，请稍后重试');
      }
    } catch {
      if (reqId === reqIdRef.current) {
        setLogsError('网络异常，无法加载安全日志');
      }
    } finally {
      if (reqId === reqIdRef.current) {
        setLoadingLogs(false);
      }
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchLogs(1, pageSize);
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loadingLogs && logs.length === 0) {
    return (
      <TableSkeleton
        columns={4}
        rows={8}
        headerTitle="安全日志"
        headerSubtitle="查看您账号的最近登录和安全敏感操作记录（IP 地址已适当隐藏）"
      />
    );
  }

  return (
    <div>
      <ModulesPortal>
        <InfoModule
          title="状态编码说明"
          items={[
            { icon: 'lucide:check', hue: 'accent', text: <span>绿色实心点 = 正常登录与安全凭据确认</span> },
            { icon: 'lucide:alert-triangle', hue: 'warn', text: <span>琥珀菱形 = 异地验证、会话清理与浏览器变更</span> },
            { icon: 'lucide:shield-alert', hue: 'err', text: <span>砖红方块 = 凭据解绑、撤销授权与高危操作</span> },
          ]}
        />
        <LinksModule
          title="相关操作"
          links={[
            { href: '/sessions', icon: 'lucide:monitor', hue: 'accent', label: <span>管理<strong>活跃会话</strong></span> },
            { href: '/authorized-apps', icon: 'lucide:link', hue: 'accent', label: <span>管理<strong>应用授权</strong></span> },
            { href: '/security', icon: 'lucide:key-round', hue: 'accent', label: <span>管理<strong>通行密钥</strong>与 2FA</span> },
          ]}
        />
      </ModulesPortal>

      <PageHeadPortal>
        <div className="pb-1">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <MobileBackButton />
              <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
                安全日志
              </h1>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => fetchLogs(logsPage, pageSize)}
              loading={loadingLogs}
              className="md:hidden"
            >
              <Icon icon="lucide:refresh-cw" width={13} height={13} />
              <span>刷新</span>
            </Button>
          </div>
          <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
            查看您账号的最近登录和安全敏感操作记录（IP 地址已适当隐藏）
          </p>
        </div>
      </PageHeadPortal>

      {logsError && (
        <div
          role="alert"
          className="mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-4 py-3 text-[13px] text-[var(--err)]"
        >
          <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" />
          <span>{logsError}</span>
        </div>
      )}

      {/* 桌面端表格 */}
      <div className="m3-seg-card hidden overflow-hidden md:block">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-4">
          <h2 className="text-[15px] font-semibold text-[var(--ink-1)]">登录与安全历史</h2>
          <Button variant="secondary" size="sm" onClick={() => fetchLogs(logsPage, pageSize)} loading={loadingLogs}>
            <Icon icon="lucide:refresh-cw" width={13} height={13} />
            <span>刷新</span>
          </Button>
        </div>

        {logs.length === 0 ? (
          <EmptyState size="md" title="暂无活动日志记录" />
        ) : (
          <div className="overflow-x-auto">
            <table className="tnum w-full min-w-[600px] border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/65 text-[12px] font-medium text-[var(--ink-3)]">
                  <th scope="col" className="px-5 py-3">操作类型</th>
                  <th scope="col" className="px-4 py-3">IP 地址</th>
                  <th scope="col" className="px-4 py-3">登录设备 / 浏览器</th>
                  <th scope="col" className="px-5 py-3">时间</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {logs.map((log) => (
                  <tr
                    key={log.id}
                    tabIndex={0}
                    onClick={() => setSelectedLog(log)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedLog(log);
                      }
                    }}
                    className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]/50 focus-visible:bg-[var(--bg-hover)]/60 focus-visible:outline-none"
                  >
                    <td className="px-5 py-3.5 align-middle">
                      <Badge variant={actionTypeBadge[log.action] || 'default'}>
                        {formatActionLabel(log)}
                      </Badge>
                    </td>
                    <td className="px-4 py-3.5 align-middle">
                      <div className="font-mono text-[12.5px] text-[var(--ink-1)]">
                        {log.ip_address || '—'}
                      </div>
                      {log.location && (
                        <div className="mt-0.5 text-[11.5px] text-[var(--ink-3)]">{log.location}</div>
                      )}
                    </td>
                    <td className="px-4 py-3.5 align-middle text-[var(--ink-2)]" title={log.user_agent}>
                      {formatUA(log.user_agent)}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 align-middle font-mono text-[12px] text-[var(--ink-3)]">
                      {new Date(log.created_at).toLocaleString('zh-CN')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 手机端微缝分段卡片 */}
      <div className="md:hidden">
        {logs.length === 0 ? (
          <div className="m3-seg-card">
            <EmptyState size="md" title="暂无活动日志记录" />
          </div>
        ) : (
          <div className="m3-seg-list">
            {logs.map((log) => (
              <button
                key={log.id}
                type="button"
                onClick={() => setSelectedLog(log)}
                className="m3-seg-item flex w-full cursor-pointer items-start justify-between gap-3 px-4 py-3.5 text-left transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={actionTypeBadge[log.action] || 'default'}>
                      {formatActionLabel(log)}
                    </Badge>
                  </div>
                  <div className="tnum truncate text-[13px] text-[var(--ink-2)]">
                    <span className="font-mono">{log.ip_address || '—'}</span>
                    {log.location ? ` · ${log.location}` : ''}
                  </div>
                  <div className="truncate text-[12px] text-[var(--ink-3)]">
                    {formatUA(log.user_agent)}
                  </div>
                </div>
                <span className="tnum shrink-0 font-mono text-[11.5px] text-[var(--ink-3)]">
                  {new Date(log.created_at).toLocaleString('zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {logsTotal > 0 && (
        <Pagination
          page={logsPage}
          total={logsTotal}
          pageSize={pageSize}
          onPageChange={(p) => fetchLogs(p, pageSize)}
          onPageSizeChange={(size) => {
            setPageSize(size);
            fetchLogs(1, size);
          }}
          loading={loadingLogs}
        />
      )}
      <AuditLogDetailModal
        open={Boolean(selectedLog)}
        onClose={() => setSelectedLog(null)}
        log={selectedLog}
        badgeVariant={selectedLog ? actionTypeBadge[selectedLog.action] || 'default' : 'default'}
        description={selectedLog ? formatActionLabel(selectedLog) : undefined}
        hideUserSection
      />
    </div>
  );
}
