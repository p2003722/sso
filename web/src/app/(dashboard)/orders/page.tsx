'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import AppLogo from '@/components/ui/AppLogo';
import Badge, { type BadgeVariant } from '@/components/ui/Badge';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import EmptyState from '@/components/ui/EmptyState';
import Modal from '@/components/ui/Modal';
import Pagination from '@/components/ui/Pagination';
import SegmentedControl from '@/components/ui/SegmentedControl';
import Toast from '@/components/ui/Toast';
import { OrderDetailSkeleton, OrdersListSkeleton } from '@/components/skeleton/CardListSkeleton';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { InfoModule, LinksModule } from '@/components/layout/modules';
import { peekPrefetched } from '@/lib/prefetch-pool';

type OrderStatusFilter = '' | 'pending' | 'paid' | 'partially_refunded' | 'refunded' | 'closed';

interface OrderStatusResp {
  enabled: boolean;
  configured: boolean;
}

interface UserOrder {
  order_no: string;
  merchant_order_no: string;
  app_id: string;
  app_name: string;
  app_logo_url?: string;
  subject: string;
  description?: string;
  amount: number;
  currency: string;
  status: string;
  channel?: string | null;
  scene: string;
  transaction_id?: string;
  refunded_amount: number;
  refunding_amount?: number;
  refund_status?: string;
  expire_at: string;
  paid_at?: string | null;
  closed_at?: string | null;
  created_at: string;
  can_continue_pay: boolean;
  cashier_url?: string;
  merchant_order_url?: string;
}

interface UserRefund {
  refund_no: string;
  amount: number;
  reason: string;
  status: string;
  source: string;
  created_at: string;
  succeeded_at?: string | null;
}

interface UserOrderListResp {
  items: UserOrder[];
  total: number;
  page: number;
  page_size: number;
}

interface UserOrderDetailResp {
  order: UserOrder;
  refunds: UserRefund[];
}

const STATUS_META: Record<string, { label: string; variant: BadgeVariant }> = {
  pending: { label: '待支付', variant: 'warning' },
  paid: { label: '已支付', variant: 'success' },
  partially_refunded: { label: '部分退款', variant: 'primary' },
  refunded: { label: '已退款', variant: 'default' },
  closed: { label: '已关闭', variant: 'default' },
};

const REFUND_STATUS_META: Record<string, { label: string; variant: BadgeVariant }> = {
  processing: { label: '处理中', variant: 'warning' },
  success: { label: '已退款', variant: 'success' },
  closed: { label: '已关闭', variant: 'default' },
  abnormal: { label: '退款异常', variant: 'error' },
};

const SCENE_LABELS: Record<string, string> = {
  web: '网页扫码',
  mp: '微信小程序',
  h5: '手机网页 H5',
  app: 'App 拉起小程序',
};

const CHANNEL_LABELS: Record<string, string> = {
  wxpay_native: '微信 Native 扫码',
  wxpay_jsapi: '微信 JSAPI 支付',
  alipay_f2f: '支付宝当面付扫码',
  alipay_page: '支付宝电脑网站',
  alipay_wap: '支付宝手机网站',
  paypal_checkout: 'PayPal 结账',
  wechat: '微信支付',
  mock: '本地模拟支付',
};

function formatFen(amountFen: number, currency = 'CNY'): string {
  const cur = (currency || 'CNY').toUpperCase();
  const digits = cur === 'JPY' ? 0 : 2;
  const value = (amountFen || 0) / (digits === 0 ? 1 : 100);
  const symbolMap: Record<string, string> = {
    CNY: '¥',
    JPY: '¥',
    USD: '$',
    HKD: 'HK$',
    EUR: '€',
    GBP: '£',
    SGD: 'S$',
  };
  const symbol = symbolMap[cur] || `${cur} `;
  return `${symbol}${value.toFixed(digits)}`;
}

function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { hour12: false });
}

function isSafeHttpUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function OrdersPage() {
  const router = useRouter();
  const { isAdmin } = useAuth();

  const [initialStatus] = useState<OrderStatusResp | null>(() =>
    peekPrefetched<OrderStatusResp>('/api/user/orders/status'),
  );
  const [initialList] = useState<UserOrderListResp | null>(() =>
    peekPrefetched<UserOrderListResp>('/api/user/orders?page=1&page_size=10'),
  );
  const [statusInfo, setStatusInfo] = useState<OrderStatusResp | null>(() => initialStatus);
  const [statusLoading, setStatusLoading] = useState(() => !initialStatus);

  const [filter, setFilter] = useState<OrderStatusFilter>('');
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const [listResp, setListResp] = useState<UserOrderListResp>(() =>
    initialList
      ? {
          items: Array.isArray(initialList.items) ? initialList.items : [],
          total: typeof initialList.total === 'number' ? initialList.total : 0,
          page: typeof initialList.page === 'number' ? initialList.page : 1,
          page_size: typeof initialList.page_size === 'number' ? initialList.page_size : pageSize,
        }
      : { items: [], total: 0, page: 1, page_size: pageSize },
  );
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState('');

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailData, setDetailData] = useState<UserOrderDetailResp | null>(null);
  const [copiedOrderNo, setCopiedOrderNo] = useState('');
  const reqIdRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const lastFetchAtRef = useRef(0);

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const fetchOrders = useCallback(
    async (targetPage: number, targetStatus: OrderStatusFilter, silent = false) => {
      const reqId = ++reqIdRef.current;
      if (!silent) setLoadingList(true);
      if (!silent) setListError('');
      lastFetchAtRef.current = Date.now();
      try {
        const qp = new URLSearchParams({
          page: String(targetPage),
          page_size: String(pageSize),
        });
        if (targetStatus) {
          qp.set('status', targetStatus);
        }
        const res = await fetch(`/api/user/orders?${qp.toString()}`, {
          credentials: 'include',
        });
        if (reqId !== reqIdRef.current) return;
        if (res.status === 401) {
          router.replace('/login?redirect=%2Forders');
          return;
        }
        const data = await res.json();
        if (reqId !== reqIdRef.current) return;
        if (!res.ok) {
          if (!silent) setListError(data.error || '查询支付订单失败，请稍后重试');
          return;
        }
        setListResp({
          items: Array.isArray(data.items) ? data.items : [],
          total: typeof data.total === 'number' ? data.total : 0,
          page: typeof data.page === 'number' ? data.page : targetPage,
          page_size: typeof data.page_size === 'number' ? data.page_size : pageSize,
        });
      } catch {
        if (!silent && reqId === reqIdRef.current) {
          setListError('网络异常，无法读取订单列表');
        }
      } finally {
        if (!silent && reqId === reqIdRef.current) {
          setLoadingList(false);
        }
      }
    },
    [router],
  );

  useEffect(() => {
    let active = true;
    fetch('/api/user/orders/status', { credentials: 'include' })
      .then(async (res) => {
        if (!active) return;
        if (res.status === 401) {
          router.replace('/login?redirect=%2Forders');
          return;
        }
        if (!res.ok) {
          setStatusInfo({ enabled: false, configured: false });
          return;
        }
        const data = (await res.json()) as OrderStatusResp;
        setStatusInfo(data);
        if (data.enabled && data.configured) {
          void fetchOrders(1, '');
        }
      })
      .catch(() => {
        if (active) setStatusInfo({ enabled: false, configured: false });
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [router, fetchOrders]);

  const handleFilterChange = (next: OrderStatusFilter) => {
    setFilter(next);
    setPage(1);
    void fetchOrders(1, next);
  };

  const handlePageChange = (nextPage: number) => {
    setPage(nextPage);
    void fetchOrders(nextPage, filter);
  };

  const detailReqRef = useRef<AbortController | null>(null);

  // 订阅移动端 PullToRefresh 局部静默刷新事件，绝不整页重载
  useEffect(() => {
    const onPullRefresh = (e: Event) => {
      const ce = e as CustomEvent<{ done?: () => void }>;
      ce.preventDefault();
      void fetchOrders(page, filter, true).finally(() => ce.detail?.done?.());
    };
    window.addEventListener('sso:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('sso:pull-refresh', onPullRefresh);
  }, [fetchOrders, page, filter]);

  const openOrderDetail = async (orderNo: string) => {
    detailReqRef.current?.abort();
    const ctrl = new AbortController();
    detailReqRef.current = ctrl;
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailData(null);
    try {
      const res = await fetch(`/api/user/orders/${encodeURIComponent(orderNo)}`, {
        credentials: 'include',
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      if (res.status === 401) {
        return;
      }
      const data = await res.json();
      if (ctrl.signal.aborted) return;
      if (!res.ok) {
        setToast({ message: data.error || '加载订单详情失败', type: 'error' });
        setDetailOpen(false);
        return;
      }
      setDetailData(data as UserOrderDetailResp);
    } catch {
      if (ctrl.signal.aborted) return;
      setToast({ message: '网络异常，无法加载订单详情', type: 'error' });
      setDetailOpen(false);
    } finally {
      if (!ctrl.signal.aborted) {
        setDetailLoading(false);
      }
    }
  };

  const handleCopy = async (text: string, label: string) => {
    const markCopied = () => {
      setCopiedOrderNo(text);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(
        () => setCopiedOrderNo((prev) => (prev === text ? '' : prev)),
        2000,
      );
      setToast({ message: `已复制${label}`, type: 'success' });
    };
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        markCopied();
        return;
      }
    } catch {
      // 继续尝试传统降级复制
    }
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (ok) {
        markCopied();
        return;
      }
    } catch {
      // 忽略异常并提示手动复制
    }
    setToast({ message: '当前环境不支持自动复制，请手动选择内容', type: 'error' });
  };

  const ready = Boolean(statusInfo?.enabled && statusInfo?.configured);
  const hasPendingOrders = listResp.items.some((item) => item.status === 'pending');

  // 从收银台切回当前标签页且存在待支付订单时，静默刷新状态（距上次拉取 >= 3s）
  useEffect(() => {
    if (!ready || !hasPendingOrders) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchAtRef.current >= 3000) {
        void fetchOrders(page, filter, true);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [ready, hasPendingOrders, page, filter, fetchOrders]);

  return (
    <div className="flex flex-col gap-5">
      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast(null)}
        />
      )}

      <PageHeadPortal>
        <div className="pb-1">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <MobileBackButton />
                <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
                  付款与订单
                </h1>
              </div>
              <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
                统一查看你在各接入应用下发起的支付订单、交易单号与退款进度
              </p>
            </div>
            {ready && (
              <Button
                variant="secondary"
                size="sm"
                disabled={loadingList}
                icon={
                  <Icon
                    icon="lucide:refresh-cw"
                    width={14}
                    height={14}
                    className={loadingList ? 'anim-spin' : undefined}
                  />
                }
                onClick={() => void fetchOrders(page, filter)}
              >
                {loadingList ? '刷新中' : '刷新'}
              </Button>
            )}
          </div>
        </div>
      </PageHeadPortal>

      <ModulesPortal>
        <InfoModule
          title="账单安全说明"
          items={[
            {
              icon: 'lucide:shield-check',
              hue: 'accent',
              text: <span>仅展示归属当前账号 <strong>OIDC sub</strong> 的订单</span>,
            },
            {
              icon: 'lucide:eye-off',
              hue: 'accent',
              text: <span>已自动脱敏付款人 OpenID、IP 与回调地址</span>,
            },
            {
              icon: 'lucide:clock',
              hue: 'warn',
              text: <span>临近过期不足 1 分钟的待支付单不提供继续支付</span>,
            },
          ]}
        />
        <LinksModule
          title="快捷入口"
          links={[
            { href: '/profile', icon: 'lucide:user-round', hue: 'accent', label: <span>返回<strong>个人信息</strong></span> },
            { href: '/authorized-apps', icon: 'lucide:blocks', hue: 'accent', label: <span>管理<strong>应用授权</strong></span> },
            ...(isAdmin
              ? [{ href: '/admin/settings', icon: 'lucide:wallet', hue: 'accent' as const, label: <span>配置<strong>支付网关</strong></span> }]
              : []),
          ]}
        />
      </ModulesPortal>

      {statusLoading ? (
        <OrdersListSkeleton rows={5} />
      ) : !ready ? (
        <Card padding="lg">
          <EmptyState
            size="lg"
            title="付款与订单中心暂未启用"
            description={
              isAdmin
                ? '请在「系统设置 → 支付网关 (PayGate)」中开启开关、填写网关地址与共享签名密钥，并确认 PayGate 端已开启 SSO 订单查询。'
                : '管理员尚未配置或开启统一支付网关订单查询服务，如需查询历史账单请联系对应应用。'
            }
            action={
              isAdmin ? (
                <Link
                  href="/admin/settings"
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-[var(--rad-pill)] border border-transparent bg-[var(--ink-btn)] px-4.5 text-[14px] font-medium leading-none text-[var(--on-ink-btn)] transition-[background-color,transform,opacity] duration-150 hover:bg-[var(--accent-hover)] active:scale-[0.98]"
                >
                  <Icon icon="lucide:wallet" width={15} height={15} />
                  <span>前往配置支付网关</span>
                </Link>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="max-w-full overflow-x-auto sm:w-fit">
              <SegmentedControl<OrderStatusFilter>
                wrap={false}
                size="sm"
                options={[
                  { key: '', label: '全部' },
                  { key: 'pending', label: '待支付' },
                  { key: 'paid', label: '已支付' },
                  { key: 'partially_refunded', label: '部分退款' },
                  { key: 'refunded', label: '已退款' },
                  { key: 'closed', label: '已关闭' },
                ]}
                value={filter}
                onChange={handleFilterChange}
              />
            </div>
          </div>

          {listError && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-4 py-3 text-[13px] text-[var(--err)]"
            >
              <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" />
              <span>{listError}</span>
            </div>
          )}

          {loadingList && listResp.items.length === 0 ? (
            <OrdersListSkeleton rows={5} />
          ) : listResp.items.length === 0 ? (
            <Card padding="lg" className="anim-tab-panel">
              <EmptyState
                size="md"
                title="暂无符合条件的订单"
                description="当你在接入 PayGate 且传递 buyer_sub 的应用中下单后，订单会自动汇总到此处。"
              />
            </Card>
          ) : (
            <div key={`${filter}-${page}`} className="anim-tab-panel">
              {/* 桌面端表格视图 */}
              <Card padding="none" className="hidden overflow-hidden @2xl:block">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] border-collapse text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/65 text-[12px] font-medium text-[var(--ink-3)]">
                        <th className="px-5 py-3">商品 / 应用</th>
                        <th className="px-4 py-3">金额</th>
                        <th className="px-4 py-3">状态</th>
                        <th className="px-4 py-3">创建时间</th>
                        <th className="px-5 py-3 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)]">
                      {listResp.items.map((item) => {
                        const st = STATUS_META[item.status] || { label: item.status, variant: 'default' as BadgeVariant };
                        return (
                          <tr
                            key={item.order_no}
                            className="transition-colors hover:bg-[var(--bg-hover)]/50"
                          >
                            <td className="px-5 py-3.5">
                              <div className="flex items-center gap-3">
                                <AppLogo
                                  src={item.app_logo_url}
                                  name={item.app_name || item.app_id}
                                  size="sm"
                                />
                                <div className="min-w-0">
                                  <div className="truncate font-medium text-[var(--ink-1)]">{item.subject}</div>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[var(--ink-3)]">
                                    <span>{item.app_name || item.app_id}</span>
                                    <span>·</span>
                                    <span>{SCENE_LABELS[item.scene] || item.scene}</span>
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="tnum px-4 py-3.5 font-medium text-[var(--ink-1)]">
                              <div>{formatFen(item.amount, item.currency)}</div>
                              {item.refunded_amount > 0 && (
                                <div className="text-[11.5px] font-normal text-[var(--accent)]">
                                  已退 {formatFen(item.refunded_amount, item.currency)}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3.5">
                              <div className="flex shrink-0 flex-col items-end gap-1">
                          <Badge variant={st.variant}>{st.label}</Badge>
                          {item.refund_status === 'processing' && (
                            <Badge variant="warning">
                              退款中{item.refunding_amount ? ` ${formatFen(item.refunding_amount, item.currency)}` : ''}
                            </Badge>
                          )}
                          {item.refund_status === 'abnormal' && (
                            <Badge variant="error">退款异常</Badge>
                          )}
                        </div>
                            </td>
                            <td className="tnum whitespace-nowrap px-4 py-3.5 text-[12.5px] text-[var(--ink-3)]">
                              {formatTime(item.created_at)}
                            </td>
                            <td className="px-5 py-3.5 text-right">
                              <div className="inline-flex items-center gap-2">
                                {item.can_continue_pay && isSafeHttpUrl(item.cashier_url) && (
                                  <a
                                    href={item.cashier_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--ink-btn)] px-3 text-[12px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)]"
                                  >
                                    继续支付
                                  </a>
                                )}
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => void openOrderDetail(item.order_no)}
                                >
                                  详情
                                </Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>

              {/* 移动端与窄容器微缝分段卡片列表（整卡点击直开详情） */}
              <div className="m3-seg-list @2xl:hidden">
                {listResp.items.map((item) => {
                  const st = STATUS_META[item.status] || { label: item.status, variant: 'default' as BadgeVariant };
                  return (
                    <div
                      key={item.order_no}
                      role="button"
                      tabIndex={0}
                      onClick={() => void openOrderDetail(item.order_no)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void openOrderDetail(item.order_no);
                        }
                      }}
                      className="m3-seg-item cursor-pointer space-y-2.5 p-4 transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <AppLogo
                            src={item.app_logo_url}
                            name={item.app_name || item.app_id}
                            size="sm"
                            className="mt-0.5"
                          />
                          <div className="min-w-0">
                            <div className="truncate text-[15px] font-medium text-[var(--ink-1)]">
                              {item.subject}
                            </div>
                            <div className="mt-0.5 text-[12.5px] text-[var(--ink-2)]">
                              {item.app_name || item.app_id} · {SCENE_LABELS[item.scene] || item.scene}
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <Badge variant={st.variant}>{st.label}</Badge>
                          {item.refund_status === 'processing' && (
                            <Badge variant="warning">
                              退款中{item.refunding_amount ? ` ${formatFen(item.refunding_amount, item.currency)}` : ''}
                            </Badge>
                          )}
                          {item.refund_status === 'abnormal' && (
                            <Badge variant="error">退款异常</Badge>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="tnum text-[15.5px] font-medium text-[var(--ink-1)]">
                          {formatFen(item.amount, item.currency)}
                          {item.refunded_amount > 0 && (
                            <span className="ml-2 text-[12px] font-normal text-[var(--accent)]">
                              已退 {formatFen(item.refunded_amount, item.currency)}
                            </span>
                          )}
                        </div>
                        <span className="tnum text-[12px] text-[var(--ink-3)]">
                          {formatTime(item.created_at)}
                        </span>
                      </div>

                      {item.can_continue_pay && isSafeHttpUrl(item.cashier_url) && (
                        <div className="flex items-center justify-end pt-1">
                          <a
                            href={item.cashier_url}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--ink-btn)] px-3.5 text-[12px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)]"
                          >
                            继续支付
                          </a>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {listResp.total > 0 && (
            <Pagination
              page={page}
              total={listResp.total}
              pageSize={pageSize}
              loading={loadingList}
              unitLabel="笔订单"
              onPageChange={handlePageChange}
            />
          )}
        </>
      )}

      {/* 订单详情弹窗 */}
      <Modal
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        title="订单详情"
        size="md"
      >
        {detailLoading || !detailData ? (
          <OrderDetailSkeleton />
        ) : (
          <div className="anim-content-reveal space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--rad-md)] bg-[var(--bg-sunken)]/80 p-4">
              <div className="min-w-0">
                <div className="text-[15.5px] font-medium text-[var(--ink-1)]">
                  {detailData.order.subject}
                </div>
                <div className="mt-1 text-[12.5px] text-[var(--ink-3)]">
                  {detailData.order.app_name || detailData.order.app_id}
                  {detailData.order.description ? ` · ${detailData.order.description}` : ''}
                </div>
              </div>
              <div className="text-right">
                <div className="tnum text-[22px] font-medium leading-tight text-[var(--ink-1)]">
                  {formatFen(detailData.order.amount, detailData.order.currency)}
                </div>
                <div className="mt-1.5">
                  <Badge
                    variant={
                      (STATUS_META[detailData.order.status] || { variant: 'default' as BadgeVariant }).variant
                    }
                  >
                    {(STATUS_META[detailData.order.status] || { label: detailData.order.status }).label}
                  </Badge>
                </div>
              </div>
            </div>

            <dl className="divide-y divide-[var(--border-hairline)] text-[13px]">
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="shrink-0 text-[var(--ink-3)]">网关订单号</dt>
                <dd className="flex min-w-0 items-center gap-1.5">
                  <span className="tnum truncate font-mono text-[12px] text-[var(--ink-1)]">
                    {detailData.order.order_no}
                  </span>
                  <button
                    type="button"
                    aria-label="复制网关订单号"
                    onClick={() => void handleCopy(detailData.order.order_no, '网关订单号')}
                    className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
                  >
                    {copiedOrderNo === detailData.order.order_no ? (
                      <Icon
                        key="copied"
                        icon="lucide:check"
                        width={13}
                        height={13}
                        className="anim-icon-pop text-[var(--ok)]"
                      />
                    ) : (
                      <Icon icon="lucide:copy" width={13} height={13} />
                    )}
                  </button>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="shrink-0 text-[var(--ink-3)]">商户订单号</dt>
                <dd className="flex min-w-0 items-center gap-1.5">
                  <span className="tnum truncate font-mono text-[12px] text-[var(--ink-1)]">
                    {detailData.order.merchant_order_no}
                  </span>
                  <button
                    type="button"
                    aria-label="复制商户订单号"
                    onClick={() => void handleCopy(detailData.order.merchant_order_no, '商户订单号')}
                    className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
                  >
                    {copiedOrderNo === detailData.order.merchant_order_no ? (
                      <Icon
                        key="copied"
                        icon="lucide:check"
                        width={13}
                        height={13}
                        className="anim-icon-pop text-[var(--ok)]"
                      />
                    ) : (
                      <Icon icon="lucide:copy" width={13} height={13} />
                    )}
                  </button>
                </dd>
              </div>
              {detailData.order.transaction_id && (
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-[var(--ink-3)]">渠道交易单号</dt>
                  <dd className="flex min-w-0 items-center gap-1.5">
                    <span className="tnum truncate font-mono text-[12px] text-[var(--ink-1)]">
                      {detailData.order.transaction_id}
                    </span>
                    <button
                      type="button"
                      aria-label="复制渠道交易单号"
                      onClick={() =>
                        void handleCopy(detailData.order.transaction_id as string, '渠道交易单号')
                      }
                      className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
                    >
                      {copiedOrderNo === detailData.order.transaction_id ? (
                        <Icon
                          key="copied-tx"
                          icon="lucide:check"
                          width={13}
                          height={13}
                          className="anim-icon-pop text-[var(--ok)]"
                        />
                      ) : (
                        <Icon icon="lucide:copy" width={13} height={13} />
                      )}
                    </button>
                  </dd>
                </div>
              )}
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="shrink-0 text-[var(--ink-3)]">支付方式 / 场景</dt>
                <dd className="text-[var(--ink-1)]">
                  {(detailData.order.channel && CHANNEL_LABELS[detailData.order.channel]) || '待选择'} ·{' '}
                  {SCENE_LABELS[detailData.order.scene] || detailData.order.scene}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="shrink-0 text-[var(--ink-3)]">创建时间</dt>
                <dd className="tnum text-[var(--ink-1)]">{formatTime(detailData.order.created_at)}</dd>
              </div>
              {detailData.order.paid_at && (
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-[var(--ink-3)]">支付时间</dt>
                  <dd className="tnum text-[var(--ink-1)]">{formatTime(detailData.order.paid_at)}</dd>
                </div>
              )}
              {detailData.order.closed_at && (
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-[var(--ink-3)]">关闭时间</dt>
                  <dd className="tnum text-[var(--ink-1)]">{formatTime(detailData.order.closed_at)}</dd>
                </div>
              )}
              {detailData.order.status === 'pending' && (
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-[var(--ink-3)]">过期时间</dt>
                  <dd className="tnum text-[var(--ink-1)]">{formatTime(detailData.order.expire_at)}</dd>
                </div>
              )}
              {detailData.order.refunded_amount > 0 && (
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-[var(--ink-3)]">累计已退款</dt>
                  <dd className="tnum font-medium text-[var(--accent)]">
                    {formatFen(detailData.order.refunded_amount, detailData.order.currency)}
                  </dd>
                </div>
              )}
            </dl>

            {/* Stripe 式资金事件时间轴 */}
            <div>
              <h3 className="mb-3 text-[13.5px] font-medium text-[var(--ink-1)]">资金事件时间轴</h3>
              <ol className="relative space-y-3.5 border-l border-[var(--border-hairline)] pl-5 text-[12.5px]">
                <li className="relative">
                  <span className="absolute -left-[25px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-elevated)] bg-[var(--ink-3)]" />
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium text-[var(--ink-1)]">订单创建</span>
                    <span className="tnum text-[11.5px] text-[var(--ink-3)]">
                      {formatTime(detailData.order.created_at)}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[var(--ink-3)]">
                    应付金额 {formatFen(detailData.order.amount, detailData.order.currency)}
                  </div>
                </li>

                {detailData.order.paid_at && (
                  <li className="relative">
                    <span className="absolute -left-[25px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-elevated)] bg-[var(--ok)]" />
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-medium text-[var(--ink-1)]">支付成功</span>
                      <span className="tnum text-[11.5px] text-[var(--ink-3)]">
                        {formatTime(detailData.order.paid_at)}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[var(--ink-3)]">
                      {(detailData.order.channel && CHANNEL_LABELS[detailData.order.channel]) || '支付完成'}
                      {detailData.order.transaction_id ? ` · ${detailData.order.transaction_id}` : ''}
                    </div>
                  </li>
                )}

                {detailData.refunds.map((ref) => {
                  const rst = REFUND_STATUS_META[ref.status] || {
                    label: ref.status,
                    variant: 'default' as BadgeVariant,
                  };
                  return (
                    <li key={ref.refund_no} className="relative">
                      <span className="absolute -left-[25px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-elevated)] bg-[var(--accent)]" />
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="inline-flex flex-wrap items-center gap-2 font-medium text-[var(--ink-1)]">
                          <span>退款 {formatFen(ref.amount, detailData.order.currency)}</span>
                          <Badge variant={rst.variant}>{rst.label}</Badge>
                        </span>
                        <span className="tnum text-[11.5px] text-[var(--ink-3)]">
                          {formatTime(ref.succeeded_at || ref.created_at)}
                        </span>
                      </div>
                      <div className="tnum mt-0.5 break-all text-[var(--ink-3)]">
                        {ref.refund_no}
                        {ref.reason ? ` · ${ref.reason}` : ''}
                      </div>
                    </li>
                  );
                })}

                {detailData.order.closed_at && (
                  <li className="relative">
                    <span className="absolute -left-[25px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-elevated)] bg-[var(--ink-3)]" />
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-medium text-[var(--ink-1)]">订单关闭</span>
                      <span className="tnum text-[11.5px] text-[var(--ink-3)]">
                        {formatTime(detailData.order.closed_at)}
                      </span>
                    </div>
                  </li>
                )}
              </ol>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--border-hairline)] pt-4">
              {isSafeHttpUrl(detailData.order.merchant_order_url) && (
                <a
                  href={detailData.order.merchant_order_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--border-default)] px-4 text-[13px] font-medium text-[var(--ink-1)] transition hover:bg-[var(--bg-hover)]"
                >
                  <span>返回商户订单</span>
                  <Icon icon="lucide:external-link" width={13} height={13} />
                </a>
              )}
              {detailData.order.can_continue_pay && isSafeHttpUrl(detailData.order.cashier_url) && (
                <a
                  href={detailData.order.cashier_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--ink-btn)] px-4 text-[13px] font-medium text-[var(--on-ink-btn)] transition hover:bg-[var(--accent-hover)]"
                >
                  <span>继续支付</span>
                  <Icon icon="lucide:arrow-right" width={14} height={14} />
                </a>
              )}
              <Button variant="secondary" size="sm" onClick={() => setDetailOpen(false)}>
                关闭
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
