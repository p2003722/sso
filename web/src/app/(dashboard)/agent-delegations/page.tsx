'use client';

import { useState, useEffect } from 'react';
import { Icon } from '@iconify/react';
import Modal from '@/components/ui/Modal';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import Badge, { type BadgeVariant } from '@/components/ui/Badge';
import Toast from '@/components/ui/Toast';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Pagination from '@/components/ui/Pagination';
import EmptyState from '@/components/ui/EmptyState';
import { AppCardsSkeleton } from '@/components/skeleton/CardListSkeleton';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { InfoModule, LinksModule, ActivityModule } from '@/components/layout/modules';
import { paginate } from '@/lib/pagination';
import { peekPrefetched } from '@/lib/prefetch-pool';

interface AgentDelegation {
  id: string;
  client_id: string;
  app_name: string;
  action: string;
  scopes: string[];
  status: string;
  expires_at: string;
  confirmed_at?: string | null;
  created_at: string;
}

const statusMeta: Record<string, { label: string; variant: BadgeVariant }> = {
  pending: { label: '待确认', variant: 'warning' },
  approved: { label: '已批准', variant: 'success' },
  denied: { label: '已拒绝', variant: 'error' },
  consumed: { label: '已使用', variant: 'primary' },
  expired: { label: '已过期', variant: 'default' },
};

function formatTime(iso: string) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { hour12: false });
}

export default function AgentDelegationsPage() {
  const [initialItems] = useState<AgentDelegation[] | null>(() =>
    peekPrefetched<AgentDelegation[]>('/api/user/agent-delegations'),
  );
  const [items, setItems] = useState<AgentDelegation[]>(() =>
    Array.isArray(initialItems) ? initialItems : [],
  );
  const [loading, setLoading] = useState(() => !initialItems);
  const [loadError, setLoadError] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 5;

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<AgentDelegation | null>(null);
  const [denyTarget, setDenyTarget] = useState<AgentDelegation | null>(null);
  const [displayTarget, setDisplayTarget] = useState<AgentDelegation | null>(null);
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const fetchData = async (manual = false) => {
    if (manual) setRefreshing(true);
    setLoadError('');
    try {
      const res = await fetch('/api/user/agent-delegations', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setItems(Array.isArray(data) ? data : []);
      } else if (res.status === 401) {
        return;
      } else {
        setLoadError('加载委托记录失败，请稍后重试');
        if (manual) {
          setToast({ message: '刷新委托记录失败', type: 'error' });
        }
      }
    } catch {
      setLoadError('网络异常，无法加载委托记录');
      if (manual) {
        setToast({ message: '网络异常，刷新失败', type: 'error' });
      }
    } finally {
      setLoading(false);
      if (manual) setRefreshing(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchData();
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const onPullRefresh = (event: Event) => {
      event.preventDefault();
      const done = (event as CustomEvent<{ done?: () => void }>).detail?.done;
      void fetchData(false).finally(() => done?.());
    };
    window.addEventListener('sso:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('sso:pull-refresh', onPullRefresh);
  });

  const openConfirm = (d: AgentDelegation) => {
    setDisplayTarget(d);
    setConfirmTarget(d);
    setCode('');
  };

  const submitConfirm = async () => {
    if (!confirmTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch('/api/agent-auth/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ delegation_id: confirmTarget.id, code }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '确认失败');
      setToast({ message: '已批准该 Agent 委托', type: 'success' });
      setConfirmTarget(null);
      fetchData();
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : '确认失败', type: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  const submitDeny = async (d: AgentDelegation) => {
    setSubmitting(true);
    try {
      const res = await fetch('/api/agent-auth/deny', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ delegation_id: d.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '操作失败');
      setToast({ message: '已拒绝该委托请求', type: 'success' });
      setDenyTarget(null);
      void fetchData();
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : '操作失败', type: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  const paginatedItems = paginate(items, page, pageSize);

  return (
    <div className="max-w-[860px]">
      <ModulesPortal>
        <InfoModule
          title="Agent 委托安全须知"
          items={[
            { icon: 'lucide:bot', hue: 'accent', text: <span>委托授权用于 <strong>AI Agent 代您执行</strong>特定操作</span> },
            { icon: 'lucide:timer', hue: 'warn', text: <span>委托令牌<strong>短时效、窄范围</strong>，仅覆盖单次动作</span> },
            { icon: 'lucide:alert-triangle', hue: 'err', text: <span>发现陌生 Agent 的委托请求，请立即拒绝并修改密码</span> },
          ]}
        />
        <LinksModule
          title="相关操作"
          links={[
            { href: '/authorized-apps', icon: 'lucide:link', hue: 'accent', label: <span>管理<strong>应用授权</strong></span> },
            { href: '/sessions', icon: 'lucide:monitor', hue: 'accent', label: <span>管理<strong>活跃会话</strong></span> },
          ]}
        />
        <ActivityModule />
      </ModulesPortal>

      <PageHeadPortal>
        <div className="pb-1">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <MobileBackButton />
                <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
                  Agent 委托授权
                </h1>
              </div>
              <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
                查看并处理 AI Agent 代表您发起的操作委托请求
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              loading={refreshing}
              disabled={refreshing || loading}
              icon={<Icon icon="lucide:refresh-cw" width={14} height={14} />}
              onClick={() => void fetchData(true)}
            >
              刷新
            </Button>
          </div>
        </div>
      </PageHeadPortal>

      {loading ? (
        <AppCardsSkeleton rows={3} />
      ) : loadError && items.length === 0 ? (
        <Card padding="lg" className="anim-content-reveal">
          <EmptyState
            size="lg"
            title="加载失败"
            description={loadError}
            action={
              <Button variant="secondary" size="sm" onClick={() => void fetchData(true)}>
                重试
              </Button>
            }
          />
        </Card>
      ) : items.length === 0 ? (
        <Card padding="lg" className="anim-content-reveal">
          <EmptyState
            size="lg"
            title="暂无委托记录"
            description="当有 AI Agent 请求代表您执行敏感操作时，会先通过短信或邮件向您索取确认码，收到后在此输入即可完成批准。"
          />
        </Card>
      ) : (
        <>
          <Card padding="none" className="anim-content-reveal divide-y divide-[var(--border-hairline)] overflow-hidden">
            {paginatedItems.map((d) => {
              const meta = statusMeta[d.status] || statusMeta.pending;
              return (
                <div key={d.id} className="p-5 transition-colors hover:bg-[var(--bg-hover)]">
                  <div className="flex flex-wrap items-start gap-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[var(--accent)]">
                      <Icon icon="lucide:bot" width={20} height={20} />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-[15px] font-semibold text-[var(--ink-1)]">
                          {d.app_name || d.client_id}
                        </strong>
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                      </div>

                      <p className="mt-1.5 text-[13.5px] text-[var(--ink-2)]">
                        请求操作：<span className="font-medium text-[var(--ink-1)]">{d.action || '未说明操作内容'}</span>
                      </p>

                      {d.scopes && d.scopes.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {d.scopes.map((s) => (
                            <code
                              key={s}
                              className="rounded-[var(--rad-xs)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-2)]"
                            >
                              {s}
                            </code>
                          ))}
                        </div>
                      )}

                      <div className="tnum mt-2.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11.5px] text-[var(--ink-3)]">
                        <span>发起：{formatTime(d.created_at)}</span>
                        {d.confirmed_at && <span>确认：{formatTime(d.confirmed_at)}</span>}
                        <span>过期：{formatTime(d.expires_at)}</span>
                      </div>
                    </div>

                    {d.status === 'pending' && (
                      <div className="flex shrink-0 items-center gap-2">
                        <Button size="sm" variant="danger-outline" onClick={() => setDenyTarget(d)} disabled={submitting}>
                          拒绝
                        </Button>
                        <Button size="sm" variant="primary" onClick={() => openConfirm(d)} disabled={submitting}>
                          确认
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </Card>

          {items.length > pageSize && (
            <Pagination
              page={page}
              total={items.length}
              pageSize={pageSize}
              onPageChange={setPage}
              unitLabel="条委托记录"
              showPageNumbers={false}
            />
          )}
        </>
      )}

      <Modal open={!!confirmTarget} onClose={() => setConfirmTarget(null)} title="确认 Agent 委托" size="sm">
        {displayTarget && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!submitting && code.length === 6) {
                void submitConfirm();
              }
            }}
          >
            <p className="mb-4 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
              <strong className="font-semibold text-[var(--ink-1)]">
                {displayTarget.app_name || displayTarget.client_id}
              </strong>{' '}
              请求代表您执行：
              <br />
              <span className="font-medium text-[var(--ink-1)]">{displayTarget.action || '—'}</span>
            </p>
            <Input
              label="确认码"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="输入短信/邮件中的 6 位确认码"
              inputMode="numeric"
              autoFocus
              className="tnum text-center font-mono text-[20px] tracking-[0.25em]"
            />
            <div className="mt-5 flex gap-3">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setConfirmTarget(null)} disabled={submitting}>
                取消
              </Button>
              <Button
                type="submit"
                variant="primary"
                className="flex-1"
                loading={submitting}
                disabled={submitting || code.length !== 6}
              >
                确认授权
              </Button>
            </div>
          </form>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(denyTarget)}
        onClose={() => setDenyTarget(null)}
        title="拒绝 Agent 委托"
        message={`确定要拒绝「${denyTarget?.app_name || denyTarget?.client_id || ''}」发起的委托请求「${denyTarget?.action || '—'}」吗？拒绝后本次委托令牌将无法领取。`}
        confirmLabel="确认拒绝"
        confirmVariant="danger"
        loading={submitting}
        onConfirm={() => {
          if (denyTarget) void submitDeny(denyTarget);
        }}
      />

      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
    </div>
  );
}
