'use client';

import { useState, useEffect } from 'react';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import Badge from '@/components/ui/Badge';
import Toast from '@/components/ui/Toast';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Pagination from '@/components/ui/Pagination';
import EmptyState from '@/components/ui/EmptyState';
import AppLogo from '@/components/ui/AppLogo';
import { AppCardsSkeleton } from '@/components/skeleton/CardListSkeleton';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { InfoModule, LinksModule, ActivityModule } from '@/components/layout/modules';
import { readPageCache, writePageCache } from '@/lib/page-cache';
import { paginate, pageAfterDelete } from '@/lib/pagination';

interface AuthorizedApp {
  consent_id: string;
  app_id: string;
  app_name: string;
  logo_url?: string;
  client_id: string;
  homepage_url?: string;
  granted_scopes: string;
  authorized_at: string;
}

const scopeDescriptions: Record<string, string> = {
  openid: '账户唯一标识',
  profile: '基础资料 (昵称、头像)',
  email: '电子邮箱',
  phone: '手机号码',
  offline_access: '离线访问权限',
};

function isSafeHttpUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function AuthorizedAppsPage() {
  const { user } = useAuth();
  const userId = user?.id;
  const [initialCache] = useState<AuthorizedApp[] | null>(() =>
    readPageCache<AuthorizedApp[]>(userId, 'authorized-apps'),
  );
  const [apps, setApps] = useState<AuthorizedApp[]>(() => initialCache ?? []);
  const [loading, setLoading] = useState(() => !initialCache);
  const [loadError, setLoadError] = useState('');
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    open: boolean;
    appToRevoke: AuthorizedApp | null;
  }>({ open: false, appToRevoke: null });
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const pageSize = 5;

  const fetchApps = async () => {
    setLoadError('');
    try {
      const res = await fetch('/api/user/consents', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data) ? (data as AuthorizedApp[]) : [];
        setApps(list);
        writePageCache(userId, 'authorized-apps', list);
      } else if (res.status === 401) {
        return;
      } else {
        setLoadError('加载授权应用列表失败，请稍后重试');
      }
    } catch {
      setLoadError('网络异常，无法加载授权应用列表');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchApps();
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onPullRefresh = (event: Event) => {
      event.preventDefault();
      const done = (event as CustomEvent<{ done?: () => void }>).detail?.done;
      void fetchApps().finally(() => done?.());
    };
    window.addEventListener('sso:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('sso:pull-refresh', onPullRefresh);
  });

  const handleRevokeClick = (app: AuthorizedApp) => {
    setConfirmModal({ open: true, appToRevoke: app });
  };

  const performRevoke = async () => {
    const app = confirmModal.appToRevoke;
    if (!app) return;

    setConfirmModal({ open: false, appToRevoke: null });
    setRevokingId(app.consent_id);

    try {
      const res = await fetch(`/api/user/consents/${app.consent_id}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        const nextApps = apps.filter((item) => item.consent_id !== app.consent_id);
        setApps(nextApps);
        writePageCache(userId, 'authorized-apps', nextApps);
        setToast({ message: `已撤销对应用 [${app.app_name}] 的授权`, type: 'success' });
        setPage((prev) => pageAfterDelete(nextApps.length, prev, pageSize));
      } else {
        const errData = await res.json();
        setToast({ message: errData.error || '撤销授权失败', type: 'error' });
      }
    } catch {
      setToast({ message: '操作发生异常，请重试', type: 'error' });
    } finally {
      setRevokingId(null);
    }
  };

  const paginatedApps = paginate(apps, page, pageSize);

  return (
    <div>
      <ModulesPortal>
        <InfoModule
          title="授权安全须知"
          items={[
            { icon: 'lucide:shield-check', hue: 'accent', text: <span>只授权<strong>信任的应用</strong>，留意请求的权限范围</span> },
            { icon: 'lucide:link', hue: 'accent', text: <span>定期清理不再使用的应用授权</span> },
            { icon: 'lucide:alert-triangle', hue: 'warn', text: <span>发现陌生授权立即撤销并修改密码</span> },
          ]}
        />
        <LinksModule
          title="相关操作"
          links={[
            { href: '/sessions', icon: 'lucide:monitor', hue: 'accent', label: <span>管理<strong>活跃会话</strong></span> },
            { href: '/security', icon: 'lucide:key-round', hue: 'accent', label: <span>管理<strong>通行密钥</strong>与 2FA</span> },
          ]}
        />
        <ActivityModule />
      </ModulesPortal>

      <PageHeadPortal>
        <div className="pb-1">
          <div className="flex items-center gap-2">
            <MobileBackButton />
            <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
              应用授权管理
            </h1>
          </div>
          <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
            查看和撤销您授权接入此账号的第三方及关联应用
          </p>
        </div>
      </PageHeadPortal>

      {loading ? (
        <AppCardsSkeleton rows={3} />
      ) : loadError && apps.length === 0 ? (
        <Card padding="lg" className="anim-content-reveal">
          <EmptyState
            size="lg"
            title="加载失败"
            description={loadError}
            action={
              <Button variant="secondary" size="sm" onClick={() => void fetchApps()}>
                重试
              </Button>
            }
          />
        </Card>
      ) : apps.length === 0 ? (
        <Card padding="lg" className="anim-content-reveal">
          <EmptyState
            size="lg"
            title="暂无授权应用"
            description="目前没有任何应用使用您的账号进行单点登录授权。访问支持 SSO 的系统并同意授权后将显示在此处。"
          />
        </Card>
      ) : (
        <>
          {loadError && (
            <div
              role="alert"
              className="mb-4 flex items-center justify-between gap-3 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-4 py-3 text-[13px] text-[var(--err)]"
            >
              <span>{loadError}</span>
              <Button variant="secondary" size="sm" onClick={() => void fetchApps()}>
                重试
              </Button>
            </div>
          )}
          <div
            className={
              initialCache
                ? 'm3-seg-list'
                : 'anim-content-reveal m3-seg-list'
            }
          >
            {paginatedApps.map((app) => (
              <div key={app.consent_id} className="m3-seg-item p-5 transition-colors hover:bg-[var(--bg-hover)]/45">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 items-center gap-3.5">
                    <AppLogo src={app.logo_url} name={app.app_name} size="md" />

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-[15px] font-semibold text-[var(--ink-1)]">
                          {app.app_name}
                        </h3>
                        <Badge variant="success">已授权</Badge>
                      </div>
                      {app.homepage_url && isSafeHttpUrl(app.homepage_url) ? (
                        <div className="mt-1 text-[12px]">
                          <a
                            href={app.homepage_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline"
                          >
                            <span className="truncate">{app.homepage_url}</span>
                            <Icon icon="lucide:external-link" width={11} height={11} className="shrink-0" />
                          </a>
                        </div>
                      ) : (
                        <div className="mt-1 text-[12px] text-[var(--ink-3)]">
                          客户端 ID：<code className="font-mono text-[11.5px]">{app.client_id}</code>
                        </div>
                      )}
                    </div>
                  </div>

                  <Button
                    variant="danger-outline"
                    size="sm"
                    onClick={() => handleRevokeClick(app)}
                    loading={revokingId === app.consent_id}
                    disabled={revokingId !== null}
                  >
                    撤销访问授权
                  </Button>
                </div>

                <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-[12px] font-medium text-[var(--ink-3)]">已授予权限：</span>
                    {app.granted_scopes
                      .split(' ')
                      .filter(Boolean)
                      .map((scope) => (
                        <span
                          key={scope}
                          className="inline-flex items-center gap-1 rounded-[var(--rad-pill)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--ink-1)]"
                        >
                          <Icon icon="lucide:check" width={12} height={12} className="text-[var(--ok)]" />
                          <span>{scopeDescriptions[scope] || scope}</span>
                        </span>
                      ))}
                  </div>

                  <div className="tnum whitespace-nowrap font-mono text-[12px] text-[var(--ink-3)]">
                    首次授权：{new Date(app.authorized_at).toLocaleDateString('zh-CN')}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {apps.length > pageSize && (
            <Pagination
              page={page}
              total={apps.length}
              pageSize={pageSize}
              onPageChange={setPage}
              unitLabel="个授权应用"
              showPageNumbers={false}
            />
          )}
        </>
      )}

      <ConfirmDialog
        open={confirmModal.open}
        onClose={() => setConfirmModal({ open: false, appToRevoke: null })}
        title="撤销应用授权"
        message={`确定要撤销对应用 [${confirmModal.appToRevoke?.app_name || ''}] 的访问授权吗？撤销后，若再次使用该应用登录系统，将需要重新确认授权。`}
        onConfirm={performRevoke}
      />

      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
    </div>
  );
}
