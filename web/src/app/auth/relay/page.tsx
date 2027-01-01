'use client';

import { useState, useEffect, useCallback, useSyncExternalStore, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import Avatar from '@/components/ui/Avatar';
import { BrandMark } from '@/components/ui/BrandMark';
import Button from '@/components/ui/Button';
import { GoogleProgressBar } from '@/components/ui/GoogleProgressBar';
import Skeleton from '@/components/ui/Skeleton';
import { AuthSplitCardSkeleton } from '@/components/skeleton/AuthSplitCardSkeleton';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { cn, formatUA, sanitizeAuthErrorParam } from '@/lib/utils';
import { useBranding } from '@/contexts/BrandingContext';
import {
  filterActiveSocialProviders,
  getSocialProviderDisplay,
} from '@/lib/social-providers';
import '@/lib/fetch-interceptor';

interface RelayUserSummary {
  id: string;
  username: string;
  display_name: string;
  avatar_url?: string;
}

interface RelayDetail {
  id: string;
  provider: string;
  auth_provider: string;
  status: 'pending' | 'awaiting_confirm' | 'approved' | 'denied' | 'consumed' | 'expired';
  requester_ip: string;
  requester_ua: string;
  requester_location?: string;
  cooldown_seconds: number;
  cooldown_remaining_ms: number;
  can_confirm: boolean;
  expires_at: string;
  target_user?: RelayUserSummary;
  current_user?: RelayUserSummary;
  active_providers?: string[];
}

const subscribeNoop = () => () => {};
const getIsWeChatSnapshot = () => /MicroMessenger/i.test(window.navigator.userAgent);
const getIsWeChatServerSnapshot = () => false;

/** 移出组件避免触发 React 19 ESLint react-hooks/purity */
function nowEpochMs(): number {
  return Date.now();
}

function RelayShell({
  busy,
  stageKey,
  left,
  right,
}: {
  busy: boolean;
  stageKey: string;
  left: React.ReactNode;
  right: React.ReactNode;
}) {
  const { copyright_text } = useBranding();
  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-between bg-[var(--bg-surface)] px-0 py-0 sm:justify-center sm:bg-[var(--bg-canvas)] sm:px-6 sm:py-8">
      <main className="anim-page-in relative flex w-full max-w-[1040px] flex-1 flex-col overflow-hidden bg-[var(--bg-surface)] sm:flex-initial sm:rounded-[28px] lg:min-h-[416px] sm:dark:ring-1 sm:dark:ring-white/[0.06]">
        <GoogleProgressBar active={busy} label="正在处理跨端授权" />

        {/* Google 顶部固定协议横线栏 */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-6 py-3.5 sm:px-9">
          <BrandMark size={20} />
          <span className="text-[14px] font-normal text-[var(--ink-2)]">跨端身份接力授权</span>
        </div>

        <div
          key={stageKey}
          className={cn(
            'anim-step-forward grid flex-1 grid-cols-1 items-stretch gap-8 p-6 transition-opacity duration-150 sm:p-9 lg:grid-cols-2 lg:gap-12',
            busy && 'pointer-events-none select-none opacity-45',
          )}
        >
          <div className="min-w-0">{left}</div>
          <div className="flex w-full min-w-0 flex-col lg:pt-2">{right}</div>
        </div>
      </main>

      <footer className="flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-3 px-6 pb-5 pt-2 text-[12px] text-[var(--ink-3)] sm:mt-4 sm:px-5 sm:pb-0 sm:pt-0">
        <ThemeToggle showLabel placement="top-start" />

        <div className="flex flex-wrap items-center gap-5">
          <a
            href="/.well-known/openid-configuration"
            target="_blank"
            rel="noreferrer"
            className="transition-colors hover:text-[var(--ink-1)]"
          >
            OIDC 发现
          </a>
          <a
            href="/api/docs/ai"
            target="_blank"
            rel="noreferrer"
            className="transition-colors hover:text-[var(--ink-1)]"
          >
            接入文档
          </a>
          <span className="tnum">{copyright_text}</span>
        </div>
      </footer>
    </div>
  );
}

function RelayConfirmContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const relayId = searchParams.get('id') || '';
  const urlError = sanitizeAuthErrorParam(searchParams.get('error'));

  const isWeChat = useSyncExternalStore(
    subscribeNoop,
    getIsWeChatSnapshot,
    getIsWeChatServerSnapshot,
  );
  const [detail, setDetail] = useState<RelayDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(urlError);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // 冷静期倒计时（基于服务端返回剩余毫秒计算本地截止时间）
  const [readyDeadlineMs, setReadyDeadlineMs] = useState<number>(0);
  const [remainingMs, setRemainingMs] = useState<number>(0);

  const autoRedirecting = Boolean(
    detail && detail.status === 'pending' && !urlError && detail.provider === 'wechat_mp' && isWeChat,
  );

  const fetchDetail = useCallback(async () => {
    if (!relayId) {
      setLoading(false);
      setError('缺少跨端授权参数');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/auth/relay/${encodeURIComponent(relayId)}`, {
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '跨端登录链接不存在或已失效');
      }
      setDetail(data);
      const rem = Number(data.cooldown_remaining_ms) || 0;
      if (data.status === 'awaiting_confirm' && rem > 0) {
        setReadyDeadlineMs(nowEpochMs() + rem);
        setRemainingMs(rem);
      } else {
        setReadyDeadlineMs(0);
        setRemainingMs(0);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载跨端登录信息失败');
    } finally {
      setLoading(false);
    }
  }, [relayId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchDetail();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchDetail]);

  // 高频刷新冷静期倒计时显示（100ms 步进，保障 3s -> 2s -> 1s -> 0s 流畅精准）
  useEffect(() => {
    if (detail?.status !== 'awaiting_confirm' || readyDeadlineMs <= 0) {
      return;
    }

    const tick = () => {
      const rem = Math.max(0, readyDeadlineMs - nowEpochMs());
      setRemainingMs(rem);
      return rem;
    };

    if (readyDeadlineMs - nowEpochMs() <= 0) return;

    const timer = window.setInterval(() => {
      if (tick() <= 0) {
        window.clearInterval(timer);
      }
    }, 100);

    return () => window.clearInterval(timer);
  }, [detail?.status, readyDeadlineMs]);

  // 在微信内置浏览器打开 wechat_mp 跨端链接时，自动发起微信 JSAPI 网页授权（回调后进入二次确认页并等待 3 秒冷静期）
  useEffect(() => {
    if (!autoRedirecting || !detail) return;
    const timer = window.setTimeout(() => {
      window.location.assign(`/api/social/wechat_mp/authorize?relay=${encodeURIComponent(detail.id)}`);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [autoRedirecting, detail]);

  const startSocialAuth = (providerKey: string) => {
    if (!detail) return;
    let target = providerKey;
    if (providerKey === 'wechat') {
      const hasMP = detail.active_providers?.includes('wechat_mp');
      const hasOpen = detail.active_providers?.includes('wechat');
      if (isWeChat && hasMP) {
        target = 'wechat_mp';
      } else if (hasOpen) {
        target = 'wechat';
      } else if (hasMP) {
        target = 'wechat_mp';
      }
    }
    window.location.assign(
      `/api/social/${encodeURIComponent(target)}/authorize?relay=${encodeURIComponent(detail.id)}`,
    );
  };

  const handlePrepareWithCurrentSession = async () => {
    if (!detail) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch(`/api/auth/relay/${encodeURIComponent(detail.id)}/prepare`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '准备确认失败');
      }
      setDetail(data);
      const rem = Number(data.cooldown_remaining_ms) || 3000;
      setReadyDeadlineMs(nowEpochMs() + rem);
      setRemainingMs(rem);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApprove = async () => {
    if (!detail) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch(`/api/auth/relay/${encodeURIComponent(detail.id)}/approve`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (res.status === 425) {
        const rem = Number(data.remaining_ms) || 1000;
        setReadyDeadlineMs(nowEpochMs() + rem);
        setRemainingMs(rem);
        setError(data.error || '安全冷静期尚未结束，请稍等倒计时结束');
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || '确认授权失败');
      }
      setDetail((prev) => (prev ? { ...prev, status: 'approved' } : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : '确认授权失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeny = async () => {
    if (!detail) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch(`/api/auth/relay/${encodeURIComponent(detail.id)}/deny`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '拒绝请求失败');
      }
      setDetail((prev) => (prev ? { ...prev, status: 'denied' } : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : '拒绝请求失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyCurrentLink = async () => {
    if (typeof window === 'undefined') return;
    const url = window.location.href;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = url;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      setError('复制失败，请手动复制浏览器地址栏链接');
    }
  };

  if (loading || autoRedirecting) {
    return (
      <RelayShell
        busy
        stageKey="loading"
        left={
          <>
            <h1 className="text-[32px] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)] sm:text-[36px] sm:leading-[1.222] 2xl:text-[44px] 2xl:leading-[1.182]">
              跨端身份授权
            </h1>
            <p className="mt-4 max-w-[32ch] text-[16px] leading-[1.5] text-[var(--ink-1)]">
              {autoRedirecting ? '已检测到微信环境，正在发起微信网页授权…' : '正在安全加载授权请求详情…'}
            </p>
          </>
        }
        right={
          <div aria-busy="true" className="flex flex-1 flex-col gap-4 py-4">
            <span className="sr-only" role="status">
              正在安全加载授权请求详情…
            </span>
            <Skeleton variant="rectangular" width="100%" height="84px" borderRadius="16px" />
            <Skeleton variant="text" width="76%" height="14px" />
            <Skeleton variant="text" width="58%" height="14px" />
            <div className="mt-4 flex justify-end gap-3">
              <Skeleton variant="rectangular" width="88px" height="40px" borderRadius="9999px" />
              <Skeleton variant="rectangular" width="108px" height="40px" borderRadius="9999px" />
            </div>
          </div>
        }
      />
    );
  }

  if (!detail) {
    return (
      <RelayShell
        busy={false}
        stageKey="invalid"
        left={
          <>
            <h1 className="text-[32px] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)] sm:text-[36px] sm:leading-[1.222] 2xl:text-[44px] 2xl:leading-[1.182]">
              链接无效或已过期
            </h1>
            <p className="mt-4 max-w-[32ch] text-[16px] leading-[1.5] text-[var(--ink-1)]">
              该跨端授权链接不存在、已过期或已完成登录
            </p>
          </>
        }
        right={
          <div className="flex flex-1 flex-col justify-between">
            <div className="flex items-start gap-3.5 rounded-[20px] bg-[var(--err-soft)]/75 p-5 text-[var(--err)]">
              <Icon icon="lucide:link-2-off" width={22} height={22} className="mt-0.5 shrink-0" />
              <p className="text-[14px] leading-relaxed text-[var(--ink-1)]">
                {error || '请在原浏览器重新生成跨端接力链接后重试。'}
              </p>
            </div>
            <div className="mt-auto flex justify-end pt-8">
              <Link
                href="/login"
                className="inline-flex h-10 min-w-[104px] items-center justify-center rounded-[var(--rad-pill)] bg-[var(--ink-btn)] px-6 text-[14px] font-medium text-[var(--on-ink-btn)] transition-colors hover:bg-[var(--accent-hover)]"
              >
                返回登录页
              </Link>
            </div>
          </div>
        }
      />
    );
  }

  const requesterDeviceText = detail.requester_ua ? formatUA(detail.requester_ua) : '未知浏览器设备';
  const requesterPlaceText = [detail.requester_ip || '未知 IP', detail.requester_location]
    .filter(Boolean)
    .join(' · ');
  const providerMeta = getSocialProviderDisplay(detail.auth_provider || detail.provider);
  const displayRemainingMs =
    detail.status === 'awaiting_confirm' && readyDeadlineMs > 0 ? remainingMs : 0;
  const cooldownSeconds = Math.ceil(displayRemainingMs / 1000);
  const activeProviderMetas = filterActiveSocialProviders(detail.active_providers || []);

  // 终态视图（已确认、已消费、已拒绝、已过期）
  if (
    detail.status === 'approved' ||
    detail.status === 'consumed' ||
    detail.status === 'denied' ||
    detail.status === 'expired'
  ) {
    const isOk = detail.status === 'approved' || detail.status === 'consumed';
    const isDenied = detail.status === 'denied';
    const heading = isOk
      ? '已确认授权登录'
      : isDenied
        ? '已拒绝本次登录请求'
        : '跨端登录链接已过期';
    const bodyText = isOk
      ? '原浏览器将在数秒内自动完成登录，您可以安全关闭此页面。'
      : isDenied
        ? '已拦截并作废本次请求。如非您本人操作，建议及时检查账号安全。'
        : '该授权链接超过 5 分钟有效期已自动失效，请回到原设备重新生成。';

    return (
      <RelayShell
        busy={false}
        stageKey={`done-${detail.status}`}
        left={
          <>
            <h1 className="text-[32px] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)] sm:text-[36px] sm:leading-[1.222] 2xl:text-[44px] 2xl:leading-[1.182]">
              {heading}
            </h1>
            <p className="mt-4 max-w-[32ch] text-[16px] leading-[1.5] text-[var(--ink-1)]">
              {isOk ? '跨端身份接力已完成' : isDenied ? '已保护您的账号安全' : '请重新发起登录接力'}
            </p>
          </>
        }
        right={
          <div className="flex flex-1 flex-col justify-between">
            <div
              className={cn(
                'flex items-start gap-3.5 rounded-[20px] p-5',
                isOk
                  ? 'bg-[var(--ok-soft)]/75 text-[var(--ok)]'
                  : 'bg-[var(--err-soft)]/75 text-[var(--err)]',
              )}
            >
              <Icon
                icon={isOk ? 'lucide:check-circle-2' : isDenied ? 'lucide:shield-off' : 'lucide:clock-alert'}
                width={24}
                height={24}
                className="mt-0.5 shrink-0"
              />
              <p className="text-[14px] leading-relaxed text-[var(--ink-1)]">{bodyText}</p>
            </div>
            <div className="mt-auto flex justify-end pt-8">
              <Link
                href="/"
                className="inline-flex h-10 min-w-[112px] items-center justify-center rounded-[var(--rad-pill)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-6 text-[14px] font-medium text-[var(--ink-1)] transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-sunken)]"
              >
                返回账号中心
              </Link>
            </div>
          </div>
        }
      />
    );
  }

  return (
    <RelayShell
      busy={submitting}
      stageKey={detail.status}
      left={
        <>
          <div className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/70">
            {providerMeta.icon}
          </div>
          <h1 className="text-[32px] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)] sm:text-[36px] sm:leading-[1.222] 2xl:text-[44px] 2xl:leading-[1.182]">
            {detail.status === 'awaiting_confirm' ? '确认登录到此设备' : '跨端身份授权'}
          </h1>
          <p className="mt-4 max-w-[34ch] text-[15.5px] leading-[1.55] text-[var(--ink-1)]">
            {detail.status === 'awaiting_confirm'
              ? '身份核验已完成，请仔细核对下方来源设备信息并完成二次确认'
              : '请先验证您的身份，随后经二次确认即可放行原浏览器登录'}
          </p>

          {/* 来源设备核对面板（置于左栏方便大屏对照右侧操作区） */}
          <div className="mt-6 rounded-[20px] bg-[var(--bg-sunken)]/70 p-4 text-[13px]">
            <div className="mb-2.5 flex items-center gap-1.5 text-[12px] font-medium text-[var(--ink-3)]">
              <Icon icon="lucide:monitor-smartphone" width={14} height={14} />
              <span>发起登录的请求端信息</span>
            </div>
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <span className="shrink-0 text-[var(--ink-3)]">客户端设备</span>
                <span className="truncate font-medium text-[var(--ink-1)]">{requesterDeviceText}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="shrink-0 text-[var(--ink-3)]">IP 与归属地</span>
                <span className="tnum truncate font-mono text-[12px] text-[var(--ink-2)]">
                  {requesterPlaceText}
                </span>
              </div>
              {detail.status === 'awaiting_confirm' && detail.auth_provider && (
                <div className="flex items-center justify-between gap-3">
                  <span className="shrink-0 text-[var(--ink-3)]">认证方式</span>
                  <span className="font-medium text-[var(--ink-1)]">{providerMeta.name}</span>
                </div>
              )}
            </div>
          </div>
        </>
      }
      right={
        <div className="flex flex-1 flex-col">
          {error && (
            <div
              role="alert"
              className="mb-4 flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
            >
              <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {detail.status === 'awaiting_confirm' ? (
            detail.can_confirm ? (
              <div className="flex flex-1 flex-col justify-between gap-5">
                <div className="flex flex-col gap-4">
                  {detail.target_user && (
                    <div className="flex items-center gap-3.5 rounded-[20px] bg-[var(--bg-sunken)]/70 p-4">
                      <Avatar
                        src={detail.target_user.avatar_url}
                        name={detail.target_user.display_name || detail.target_user.username}
                        size="md"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14.5px] font-medium text-[var(--ink-1)]">
                          {detail.target_user.display_name || detail.target_user.username}
                        </div>
                        <div className="truncate text-[12.5px] text-[var(--ink-2)]">
                          @{detail.target_user.username}（即将登录该账号）
                        </div>
                      </div>
                    </div>
                  )}

                  {/* 防钓鱼警示区 */}
                  <div className="flex items-start gap-2.5 rounded-[16px] bg-[var(--warn-soft)] px-4 py-3.5 text-[13px] leading-relaxed text-[var(--warn)]">
                    <Icon icon="lucide:shield-alert" width={17} height={17} className="mt-0.5 shrink-0" />
                    <span>
                      安全提示：请务必确认是您本人正在另一台设备上登录。如该链接由陌生人或可疑客服转发，请立即点击下方「拒绝登录」。
                    </span>
                  </div>
                </div>

                <div className="mt-auto grid grid-cols-2 gap-3.5 pt-6">
                  <Button
                    type="button"
                    variant="secondary"
                    shape="pill"
                    fullWidth
                    onClick={() => void handleDeny()}
                    disabled={submitting}
                    className="h-11"
                  >
                    拒绝登录
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    shape="pill"
                    fullWidth
                    onClick={() => void handleApprove()}
                    loading={submitting}
                    disabled={submitting || displayRemainingMs > 0}
                    className="min-h-11 h-auto whitespace-normal py-2.5 text-center leading-tight"
                  >
                    {displayRemainingMs > 0 ? `请核对信息 (${cooldownSeconds}s)` : '确认授权登录'}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-1 flex-col justify-between gap-4">
                <div className="rounded-[16px] border border-[var(--err)]/25 bg-[var(--err-soft)] px-4 py-3.5 text-[13.5px] leading-relaxed text-[var(--err)]">
                  当前浏览器未持有该授权会话的确认凭证。请使用刚才完成第三方验证的浏览器页面进行二次确认。
                </div>
                <div className="mt-auto flex justify-end pt-6">
                  <Button
                    type="button"
                    variant="secondary"
                    shape="pill"
                    onClick={() => void handleDeny()}
                    disabled={submitting}
                    className="h-10 px-6"
                  >
                    作废此请求
                  </Button>
                </div>
              </div>
            )
          ) : (
            /* pending 阶段：根据配置渠道与当前环境引导用户验证身份 */
            <div className="flex flex-1 flex-col justify-between gap-4">
              <div className="flex flex-col gap-3.5">
                {detail.provider === 'wechat_mp' ? (
                  isWeChat ? (
                    <Button
                      type="button"
                      variant="primary"
                      shape="pill"
                      fullWidth
                      onClick={() => startSocialAuth('wechat_mp')}
                      className="h-11"
                    >
                      使用微信授权验证身份
                    </Button>
                  ) : (
                    <div className="flex flex-col gap-3.5">
                      <div className="rounded-[16px] bg-[var(--warn-soft)] px-4 py-3.5 text-[13px] leading-relaxed text-[var(--warn)]">
                        当前未在微信内置浏览器内。请复制本页链接发送给微信好友或「文件传输助手」，在微信中打开即可直接完成免扫码授权。
                      </div>
                      <Button
                        type="button"
                        variant="primary"
                        shape="pill"
                        fullWidth
                        onClick={() => void handleCopyCurrentLink()}
                        className="h-11"
                        icon={<Icon icon={copiedUrl ? 'lucide:check' : 'lucide:copy'} width={15} height={15} />}
                      >
                        {copiedUrl ? '已复制，去微信粘贴打开' : '一键复制当前链接到微信打开'}
                      </Button>
                    </div>
                  )
                ) : detail.provider !== 'any' ? (
                  <Button
                    type="button"
                    variant="primary"
                    shape="pill"
                    fullWidth
                    onClick={() => startSocialAuth(detail.provider)}
                    className="h-11"
                    icon={providerMeta.icon}
                  >
                    使用 {providerMeta.name} 验证身份
                  </Button>
                ) : (
                  /* 通用模式 any */
                  <>
                    {detail.current_user ? (
                      <div className="flex flex-col gap-3.5 rounded-[20px] bg-[var(--bg-sunken)]/70 p-4">
                        <div className="flex items-center gap-3">
                          <Avatar
                            src={detail.current_user.avatar_url}
                            name={detail.current_user.display_name || detail.current_user.username}
                            size="md"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[14.5px] font-medium text-[var(--ink-1)]">
                              {detail.current_user.display_name || detail.current_user.username}
                            </div>
                            <div className="truncate text-[12.5px] text-[var(--ink-2)]">
                              @{detail.current_user.username} · 当前已登录
                            </div>
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="primary"
                          shape="pill"
                          fullWidth
                          loading={submitting}
                          onClick={() => void handlePrepareWithCurrentSession()}
                          className="h-11"
                        >
                          使用当前账号继续（需二次确认）
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="primary"
                        shape="pill"
                        fullWidth
                        className="h-11"
                        onClick={() => {
                          router.push(
                            `/login?redirect=${encodeURIComponent('/auth/relay?id=' + detail.id)}`,
                          );
                        }}
                      >
                        使用账号密码登录并授权
                      </Button>
                    )}

                    {activeProviderMetas.length > 0 && (
                      <div className="pt-2">
                        <div className="mb-2.5 text-center text-[12px] text-[var(--ink-3)]">
                          或选择第三方账号验证身份
                        </div>
                        <div className="flex flex-wrap justify-center gap-2">
                          {activeProviderMetas.map((p) => (
                            <Button
                              key={p.key}
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => startSocialAuth(p.key)}
                              icon={p.icon}
                            >
                              {p.name}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {detail.provider !== 'any' && detail.current_user && (
                  <Button
                    type="button"
                    variant="secondary"
                    shape="pill"
                    fullWidth
                    loading={submitting}
                    onClick={() => void handlePrepareWithCurrentSession()}
                    className="h-10"
                  >
                    改用当前已登录账号 ({detail.current_user.display_name || detail.current_user.username}) 继续
                  </Button>
                )}
              </div>

              <div className="mt-auto flex justify-end pt-6">
                <Button
                  type="button"
                  variant="ghost"
                  shape="pill"
                  onClick={() => void handleDeny()}
                  disabled={submitting}
                  className="text-[var(--ink-2)]"
                >
                  非本人操作，拒绝此登录请求
                </Button>
              </div>
            </div>
          )}
        </div>
      }
    />
  );
}

export default function AuthRelayPage() {
  return (
    <Suspense fallback={<AuthSplitCardSkeleton withHeaderBar />}>
      <RelayConfirmContent />
    </Suspense>
  );
}
