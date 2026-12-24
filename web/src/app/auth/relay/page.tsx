'use client';

import { useState, useEffect, useCallback, useSyncExternalStore, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Avatar from '@/components/ui/Avatar';
import Card from '@/components/ui/Card';
import Spinner from '@/components/ui/Spinner';
import { formatUA } from '@/lib/utils';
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

function RelayConfirmContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const relayId = searchParams.get('id') || '';
  const urlError = searchParams.get('error') || '';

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
        setReadyDeadlineMs(Date.now() + rem);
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
    const timer = setTimeout(() => {
      void fetchDetail();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchDetail]);

  // 高频刷新冷静期倒计时显示（100ms 步进，保障 3s -> 2s -> 1s -> 0s 流畅精准）
  useEffect(() => {
    if (detail?.status !== 'awaiting_confirm' || readyDeadlineMs <= 0) {
      return;
    }

    const tick = () => {
      const rem = Math.max(0, readyDeadlineMs - Date.now());
      setRemainingMs(rem);
      return rem;
    };

    if (readyDeadlineMs - Date.now() <= 0) return;

    const timer = setInterval(() => {
      if (tick() <= 0) {
        clearInterval(timer);
      }
    }, 100);

    return () => clearInterval(timer);
  }, [detail?.status, readyDeadlineMs]);

  // 在微信内置浏览器打开 wechat_mp 跨端链接时，自动发起微信 JSAPI 网页授权（回调后一定会进入二次确认页并等待 3 秒冷静期）
  useEffect(() => {
    if (!autoRedirecting || !detail) return;
    const timer = setTimeout(() => {
      window.location.assign(`/api/social/wechat_mp/authorize?relay=${encodeURIComponent(detail.id)}`);
    }, 350);
    return () => clearTimeout(timer);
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
    window.location.assign(`/api/social/${encodeURIComponent(target)}/authorize?relay=${encodeURIComponent(detail.id)}`);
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
      setReadyDeadlineMs(Date.now() + rem);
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
        setReadyDeadlineMs(Date.now() + rem);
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
      setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      setError('复制失败，请手动复制浏览器地址栏链接');
    }
  };

  if (loading || autoRedirecting) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--labs-paper)] px-4 py-8">
        <Card variant="elevated" padding="lg" className="w-full max-w-[440px] rounded-[var(--rad-xl)] text-center">
          <div className="flex flex-col items-center gap-4 py-8">
            <Spinner size="lg" />
            <p className="text-[14px] text-[var(--ink-2)]">
              {autoRedirecting ? '已检测到微信环境，正在发起微信网页授权…' : '正在加载授权请求详情…'}
            </p>
          </div>
        </Card>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--labs-paper)] px-4 py-8">
        <Card variant="elevated" padding="lg" className="anim-page-in w-full max-w-[440px] rounded-[var(--rad-xl)] text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--err-soft)] text-[var(--err)]">
            <Icon icon="lucide:link-2-off" width={24} height={24} />
          </div>
          <h1 className="text-[20px] font-semibold text-[var(--ink-1)]">链接无效或已过期</h1>
          <p className="mt-2 mb-6 text-[13.5px] text-[var(--ink-2)]">
            {error || '该跨端授权链接不存在、已过期或已完成登录，请在原浏览器重新生成。'}
          </p>
          <Link href="/login">
            <Button variant="primary" shape="pill" fullWidth>
              返回登录页
            </Button>
          </Link>
        </Card>
      </div>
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
  if (detail.status === 'approved' || detail.status === 'consumed' || detail.status === 'denied' || detail.status === 'expired') {
    const isOk = detail.status === 'approved' || detail.status === 'consumed';
    const isDenied = detail.status === 'denied';
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--labs-paper)] px-4 py-8">
        <Card variant="elevated" padding="lg" className="anim-page-in w-full max-w-[440px] rounded-[var(--rad-xl)] text-center">
          <div
            className={
              isOk
                ? 'mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--ok-soft)] text-[var(--ok)]'
                : 'mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--err-soft)] text-[var(--err)]'
            }
          >
            <Icon
              icon={isOk ? 'lucide:check-circle-2' : isDenied ? 'lucide:shield-off' : 'lucide:clock-alert'}
              width={26}
              height={26}
            />
          </div>
          <h1 className="text-[20px] font-semibold text-[var(--ink-1)]">
            {isOk
              ? '已确认授权登录'
              : isDenied
                ? '已拒绝本次登录请求'
                : '跨端登录链接已过期'}
          </h1>
          <p className="mt-2 mb-6 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
            {isOk
              ? '原浏览器将在数秒内自动完成登录，您可以安全关闭此页面。'
              : isDenied
                ? '已拦截并作废本次请求。如非您本人操作，建议及时检查账号安全。'
                : '该授权链接超过 5 分钟有效期已自动失效，请回到原设备重新生成。'}
          </p>
          <Link href="/">
            <Button variant="secondary" shape="pill" fullWidth>
              返回账号中心
            </Button>
          </Link>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--labs-paper)] px-4 py-8">
      <Card variant="elevated" padding="lg" className="anim-page-in w-full max-w-[440px] rounded-[var(--rad-xl)]">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-[var(--rad-md)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]">
          {providerMeta.icon}
        </div>

        <h1 className="text-center text-[22px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
          {detail.status === 'awaiting_confirm' ? '确认登录到此设备' : '跨端身份授权'}
        </h1>
        <p className="mt-1.5 mb-5 text-center text-[13.5px] text-[var(--ink-2)]">
          {detail.status === 'awaiting_confirm'
            ? '身份核验已完成，请仔细核对来源设备并完成二次确认'
            : '请先验证您的身份，随后经二次确认即可放行原浏览器登录'}
        </p>

        {error && (
          <div className="mb-4 flex items-center gap-2 rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]">
            <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* 来源设备核对面板 */}
        <div className="mb-4 rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-3.5 text-[13px]">
          <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-3)]">
            <Icon icon="lucide:monitor-smartphone" width={14} height={14} />
            <span>发起登录的请求端信息</span>
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[var(--ink-3)]">客户端设备</span>
              <span className="truncate font-medium text-[var(--ink-1)]">{requesterDeviceText}</span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[var(--ink-3)]">IP 与归属地</span>
              <span className="tnum truncate font-mono text-[12px] text-[var(--ink-2)]">
                {requesterPlaceText}
              </span>
            </div>
            {detail.status === 'awaiting_confirm' && detail.auth_provider && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--ink-3)]">认证方式</span>
                <span className="font-medium text-[var(--ink-1)]">{providerMeta.name}</span>
              </div>
            )}
          </div>
        </div>

        {detail.status === 'awaiting_confirm' ? (
          detail.can_confirm ? (
            <div className="flex flex-col gap-4">
              {detail.target_user && (
                <div className="flex items-center gap-3 rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5">
                  <Avatar
                    src={detail.target_user.avatar_url}
                    name={detail.target_user.display_name || detail.target_user.username}
                    size="md"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-semibold text-[var(--ink-1)]">
                      {detail.target_user.display_name || detail.target_user.username}
                    </div>
                    <div className="truncate text-[12px] text-[var(--ink-3)]">
                      @{detail.target_user.username}（即将登录该账号）
                    </div>
                  </div>
                </div>
              )}

              {/* 防钓鱼警示区 */}
              <div className="flex items-start gap-2.5 rounded-[var(--rad-sm)] border border-[var(--warn)]/35 bg-[var(--warn-soft)] px-3.5 py-3 text-[12.5px] leading-relaxed text-[var(--warn)]">
                <Icon icon="lucide:shield-alert" width={16} height={16} className="mt-0.5 shrink-0" />
                <span>
                  安全提示：请务必确认是您本人正在另一台设备上登录。如该链接由陌生人或可疑客服转发，请立即点击下方「拒绝登录」。
                </span>
              </div>

              <div className="mt-1 grid grid-cols-2 gap-3">
                <Button
                  type="button"
                  variant="secondary"
                  shape="pill"
                  fullWidth
                  onClick={handleDeny}
                  disabled={submitting}
                >
                  拒绝登录
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  shape="pill"
                  fullWidth
                  onClick={handleApprove}
                  loading={submitting}
                  disabled={submitting || displayRemainingMs > 0}
                >
                  {displayRemainingMs > 0 ? `请核对信息 (${cooldownSeconds}s)` : '确认授权登录'}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4 text-center">
              <div className="rounded-[var(--rad-sm)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-3 text-[13px] text-[var(--err)]">
                当前浏览器未持有该授权会话的确认凭证。请使用刚才完成第三方验证的浏览器页面进行二次确认。
              </div>
              <Button type="button" variant="secondary" shape="pill" fullWidth onClick={handleDeny} disabled={submitting}>
                作废此请求
              </Button>
            </div>
          )
        ) : (
          /* pending 阶段：根据配置渠道与当前环境引导用户验证身份 */
          <div className="flex flex-col gap-3">
            {detail.provider === 'wechat_mp' ? (
              isWeChat ? (
                <Button
                  type="button"
                  variant="primary"
                  shape="pill"
                  fullWidth
                  onClick={() => startSocialAuth('wechat_mp')}
                >
                  使用微信授权验证身份
                </Button>
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="rounded-[var(--rad-sm)] border border-[var(--warn)]/30 bg-[var(--warn-soft)] px-3.5 py-3 text-[12.5px] leading-relaxed text-[var(--warn)]">
                    当前未在微信内置浏览器内。请复制本页链接发送给微信好友或「文件传输助手」，在微信中打开即可直接完成免扫码授权。
                  </div>
                  <Button
                    type="button"
                    variant="primary"
                    shape="pill"
                    fullWidth
                    onClick={handleCopyCurrentLink}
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
                icon={providerMeta.icon}
              >
                使用 {providerMeta.name} 验证身份
              </Button>
            ) : (
              /* 通用模式 any */
              <>
                {detail.current_user ? (
                  <div className="flex flex-col gap-3 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5">
                    <div className="flex items-center gap-3">
                      <Avatar
                        src={detail.current_user.avatar_url}
                        name={detail.current_user.display_name || detail.current_user.username}
                        size="md"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-semibold text-[var(--ink-1)]">
                          {detail.current_user.display_name || detail.current_user.username}
                        </div>
                        <div className="truncate text-[12px] text-[var(--ink-3)]">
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
                      onClick={handlePrepareWithCurrentSession}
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
                    onClick={() => {
                      router.push(`/login?redirect=${encodeURIComponent('/auth/relay?id=' + detail.id)}`);
                    }}
                  >
                    使用账号密码登录并授权
                  </Button>
                )}

                {activeProviderMetas.length > 0 && (
                  <div className="pt-1">
                    <div className="mb-2 text-center text-[12px] text-[var(--ink-3)]">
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

            {/* 若指定了具体第三方渠道但当前浏览器恰巧已登录 SSO，仍提供直接以当前账号进入二次确认的快捷入口 */}
            {detail.provider !== 'any' && detail.current_user && (
              <Button
                type="button"
                variant="secondary"
                shape="pill"
                fullWidth
                loading={submitting}
                onClick={handlePrepareWithCurrentSession}
              >
                改用当前已登录账号 ({detail.current_user.display_name || detail.current_user.username}) 继续
              </Button>
            )}

            <Button
              type="button"
              variant="ghost"
              shape="pill"
              fullWidth
              onClick={handleDeny}
              disabled={submitting}
              className="mt-1 text-[var(--ink-3)]"
            >
              非本人操作，拒绝此登录请求
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}

export default function AuthRelayPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--labs-paper)] px-4">
          <Spinner size="lg" />
        </div>
      }
    >
      <RelayConfirmContent />
    </Suspense>
  );
}
