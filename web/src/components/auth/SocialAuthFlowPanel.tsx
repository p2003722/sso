'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import Skeleton from '@/components/ui/Skeleton';
import { getSocialProviderDisplay } from '@/lib/social-providers';
import { openCenteredSocialPopup } from '@/lib/social-auth-bridge';
import { cn } from '@/lib/utils';

const FEISHU_QR_SDK_URL =
  'https://lf-package-cn.feishucdn.com/obj/feishu-static/lark/passport/qrcode/LarkSSOSDKWebQRCode-1.0.3.js';

interface FeishuQRLoginOptions {
  id: string;
  goto: string;
  width: string;
  height: string;
  style?: string;
}

interface FeishuQRLoginInstance {
  matchOrigin: (origin: string) => boolean;
  matchData?: (data: unknown) => boolean;
  goto?: string;
}

type FeishuWindow = Window & {
  QRLogin?: (opts: FeishuQRLoginOptions) => FeishuQRLoginInstance;
};

interface EmbedInitResponse {
  provider: string;
  client_id: string;
  redirect_uri: string;
  state: string;
  auth_url: string;
  wechat_iframe_url?: string;
  feishu_goto_url?: string;
}

let feishuSdkPromise: Promise<void> | null = null;

/**
 * 动态加载飞书官方 Web QR 登录 SDK（单例复用 + 6 秒超时熔断，失败立即抛出以便上层自动回退）。
 */
function loadFeishuQRSdk(timeoutMs = 6000): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('当前环境不支持浏览器脚本加载'));
  }
  if (typeof (window as FeishuWindow).QRLogin === 'function') {
    return Promise.resolve();
  }
  if (feishuSdkPromise) {
    return feishuSdkPromise;
  }

  feishuSdkPromise = new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (err) {
        feishuSdkPromise = null;
        reject(err);
      } else {
        resolve();
      }
    };

    const timer = window.setTimeout(() => {
      finish(new Error('飞书扫码组件加载超时'));
    }, timeoutMs);

    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${FEISHU_QR_SDK_URL}"]`,
    );
    if (existing) {
      existing.addEventListener('load', () => {
        if (typeof (window as FeishuWindow).QRLogin === 'function') {
          finish();
        } else {
          finish(new Error('飞书扫码组件未正确挂载'));
        }
      });
      existing.addEventListener('error', () => {
        finish(new Error('飞书扫码组件加载失败'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = FEISHU_QR_SDK_URL;
    script.async = true;
    script.onload = () => {
      if (typeof (window as FeishuWindow).QRLogin === 'function') {
        finish();
      } else {
        finish(new Error('飞书扫码组件未正确挂载'));
      }
    };
    script.onerror = () => {
      finish(new Error('飞书扫码组件加载失败'));
    };
    document.head.appendChild(script);
  });

  return feishuSdkPromise;
}

export interface SocialAuthFlowPanelProps {
  /** 业务场景：登录页或个人中心账号绑定弹窗 */
  scene: 'login' | 'bind';
  /** 视图层渠道标识（如 wechat / feishu / github） */
  providerKey: string;
  /** 实际请求后端的授权通道标识 */
  targetProvider: string;
  /** 当前运行模式：卡内原生内嵌扫码或独立小窗等待 */
  mode: 'embed' | 'popup';
  /** 后端授权端点路径（如 /api/social/wechat/authorize 或 /api/social/wechat/link） */
  authorizeBasePath: string;
  /** 附加业务查询参数（不含 ui_mode/format/theme） */
  extraQuery?: Record<string, string>;
  /** 当前已打开的独立小窗句柄（mode === 'popup'） */
  popupWindow?: Window | null;
  /** 判断主窗口是否已经收到同源回调广播（防止关窗竞态误报取消） */
  hasReceivedCallback: () => boolean;
  /** 用户返回渠道列表或取消等待 */
  onCancel: () => void;
  /** 触发整页跳转回退（异步降级/手动兜底） */
  onFallbackRedirect: (reason?: string) => void;
  /** 在用户同步点击手势下重新唤起独立小窗 */
  onOpenPopup: (nextPopup: Window) => void;
  /** 当检测到用户主动关闭独立小窗时通知外层恢复列表并提示 */
  onPopupClosedByUser: () => void;
  /** 启动顶部流光进度条 */
  onProgressStart?: () => void;
}

function buildUrl(basePath: string, params: Record<string, string>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v) qs.set(k, v);
  }
  const suffix = qs.toString();
  return suffix ? `${basePath}?${suffix}` : basePath;
}

/**
 * 第三方登录/绑定统一交互面板：
 * - embed 模式：在卡片或弹窗内直接渲染微信（stylelite=1）或飞书官方 QRLogin 扫码框，加载失败/超时自动回退整页跳转；
 * - popup 模式：展示简洁的独立小窗等待状态卡，监听关窗状态并提供重开窗口、改用整页跳转与取消返回。
 */
export default function SocialAuthFlowPanel({
  scene,
  providerKey,
  targetProvider,
  mode,
  authorizeBasePath,
  extraQuery,
  popupWindow = null,
  hasReceivedCallback,
  onCancel,
  onFallbackRedirect,
  onOpenPopup,
  onPopupClosedByUser,
  onProgressStart,
}: SocialAuthFlowPanelProps) {
  const meta = getSocialProviderDisplay(providerKey);
  const displayName = providerKey === 'twitter' ? 'X' : meta.name;
  const actionVerb = scene === 'bind' ? '绑定' : '登录';
  const feishuContainerId = `feishu-qr-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const [wechatIframeUrl, setWechatIframeUrl] = useState<string>('');
  const [embedReady, setEmbedReady] = useState(false);
  const [fallbackHint, setFallbackHint] = useState('');

  const fallbackTriggeredRef = useRef(false);
  const iframeLoadedRef = useRef(false);

  // 稳定化查询参数依赖，避免父组件重渲染导致重复请求后端刷新 state
  const extraQueryKey = JSON.stringify(extraQuery ?? {});

  // embed 模式：向后端获取签好名的公开授权初始化元数据，再渲染微信/飞书官方二维码
  useEffect(() => {
    if (mode !== 'embed') return;
    let active = true;
    fallbackTriggeredRef.current = false;
    iframeLoadedRef.current = false;

    let parsedExtra: Record<string, string> = {};
    try {
      parsedExtra = JSON.parse(extraQueryKey) as Record<string, string>;
    } catch {
      parsedExtra = {};
    }

    const triggerSafeFallback = (hint: string) => {
      if (!active || fallbackTriggeredRef.current) return;
      fallbackTriggeredRef.current = true;
      setFallbackHint(hint);
      window.setTimeout(() => {
        if (active) {
          onFallbackRedirect(hint);
        }
      }, 250);
    };

    const isDark =
      typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
    const initUrl = buildUrl(authorizeBasePath, {
      ...parsedExtra,
      ui_mode: 'embed',
      format: 'json',
      theme: isDark ? 'dark' : 'light',
    });

    let removeFeishuListener: (() => void) | null = null;
    let watchTimer: number | null = null;

    fetch(initUrl, { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`初始化扫码失败（HTTP ${res.status}）`);
        }
        return (await res.json()) as EmbedInitResponse;
      })
      .then(async (data) => {
        if (!active) return;

        if (targetProvider === 'wechat') {
          if (!data.wechat_iframe_url) {
            throw new Error('未返回微信扫码页面地址');
          }
          setWechatIframeUrl(data.wechat_iframe_url);
          watchTimer = window.setTimeout(() => {
            if (active && !iframeLoadedRef.current) {
              triggerSafeFallback('微信扫码组件加载超时，正在自动切换至完整授权页面…');
            }
          }, 8000);
          return;
        }

        if (targetProvider === 'feishu') {
          if (!data.feishu_goto_url) {
            throw new Error('未返回飞书扫码授权地址');
          }
          const gotoUrl = data.feishu_goto_url;
          await loadFeishuQRSdk(6000);
          if (!active) return;
          const qrLoginFn = (window as FeishuWindow).QRLogin;
          if (typeof qrLoginFn !== 'function') {
            throw new Error('飞书扫码 SDK 初始化异常');
          }

          const containerEl = document.getElementById(feishuContainerId);
          if (containerEl) {
            containerEl.innerHTML = '';
          }

          const qrObj = qrLoginFn({
            id: feishuContainerId,
            goto: gotoUrl,
            width: '248',
            height: '248',
            style: 'width:248px;height:248px;border:0;display:block;margin:0 auto;',
          });

          const handleFeishuMessage = (event: MessageEvent<unknown>) => {
            if (!qrObj.matchOrigin(event.origin)) return;
            let tmpCode = '';
            if (typeof event.data === 'string' && event.data.trim()) {
              tmpCode = event.data.trim();
            } else if (
              event.data &&
              typeof event.data === 'object' &&
              (!qrObj.matchData || qrObj.matchData(event.data))
            ) {
              const maybeCode = (event.data as { tmp_code?: unknown }).tmp_code;
              if (typeof maybeCode === 'string' && maybeCode.trim()) {
                tmpCode = maybeCode.trim();
              }
            }
            if (!tmpCode) return;
            onProgressStart?.();
            window.location.assign(`${gotoUrl}&tmp_code=${encodeURIComponent(tmpCode)}`);
          };

          window.addEventListener('message', handleFeishuMessage, false);
          removeFeishuListener = () => {
            window.removeEventListener('message', handleFeishuMessage, false);
          };
          setEmbedReady(true);
          return;
        }

        throw new Error('当前通道不支持卡片内嵌扫码');
      })
      .catch(() => {
        if (!active) return;
        triggerSafeFallback(`无法在当前卡片内加载${displayName}二维码，正在自动跳转授权页面…`);
      });

    return () => {
      active = false;
      if (watchTimer !== null) {
        window.clearTimeout(watchTimer);
      }
      if (removeFeishuListener) {
        removeFeishuListener();
      }
    };
  }, [
    mode,
    authorizeBasePath,
    extraQueryKey,
    targetProvider,
    feishuContainerId,
    displayName,
    onFallbackRedirect,
    onProgressStart,
  ]);

  // popup 模式：定时检测独立小窗是否被用户手动关闭（带 650ms 防竞态宽限期）
  useEffect(() => {
    if (mode !== 'popup' || !popupWindow) return;
    let active = true;
    let confirmTimer: number | null = null;

    const pollTimer = window.setInterval(() => {
      if (!active || hasReceivedCallback()) {
        window.clearInterval(pollTimer);
        return;
      }
      let isClosed = false;
      try {
        isClosed = popupWindow.closed;
      } catch {
        isClosed = false;
      }
      if (isClosed) {
        window.clearInterval(pollTimer);
        confirmTimer = window.setTimeout(() => {
          if (active && !hasReceivedCallback()) {
            onPopupClosedByUser();
          }
        }, 650);
      }
    }, 450);

    return () => {
      active = false;
      window.clearInterval(pollTimer);
      if (confirmTimer !== null) {
        window.clearTimeout(confirmTimer);
      }
    };
  }, [mode, popupWindow, hasReceivedCallback, onPopupClosedByUser]);

  const handleOpenPopupSync = () => {
    const popupUrl = buildUrl(authorizeBasePath, {
      ...(extraQuery ?? {}),
      ui_mode: 'popup',
    });
    const nextPopup = openCenteredSocialPopup(popupUrl);
    if (!nextPopup) {
      onFallbackRedirect('浏览器已拦截弹出窗口，正在切换至当前页直接授权…');
      return;
    }
    onOpenPopup(nextPopup);
  };

  const handleCancelClick = () => {
    if (mode === 'popup' && popupWindow) {
      try {
        if (!popupWindow.closed) {
          popupWindow.close();
        }
      } catch {
        // 忽略跨源关窗权限异常
      }
    }
    onCancel();
  };

  if (mode === 'embed') {
    return (
      <div className="flex w-full min-w-0 flex-1 flex-col justify-between">
        <div className="flex flex-col items-center">
          <div className="mb-4 flex w-full items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]">
                {meta.icon}
              </span>
              <div className="min-w-0">
                <div className="truncate text-[14.5px] font-medium text-[var(--ink-1)]">
                  {displayName}扫码{actionVerb}
                </div>
                <div className="truncate text-[12.5px] text-[var(--ink-3)]">
                  打开手机{displayName}扫一扫，确认后自动完成{actionVerb}
                </div>
              </div>
            </div>
          </div>

          <div
            className={cn(
              'relative flex h-[288px] w-full max-w-[300px] items-center justify-center overflow-hidden rounded-[20px] border border-[var(--border-default)] p-2',
              'bg-[var(--bg-surface)]',
            )}
          >
            {!embedReady && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[var(--bg-surface)] px-5 text-center">
                <Skeleton className="h-[188px] w-[188px] rounded-[16px]" />
                <span className="text-[12.5px] text-[var(--ink-3)]">
                  {fallbackHint || `正在加载${displayName}安全二维码…`}
                </span>
              </div>
            )}

            {targetProvider === 'wechat' && wechatIframeUrl ? (
              <iframe
                src={wechatIframeUrl}
                title="微信扫码授权"
                sandbox="allow-scripts allow-top-navigation allow-same-origin allow-forms"
                onLoad={() => {
                  iframeLoadedRef.current = true;
                  setEmbedReady(true);
                }}
                className="h-[272px] w-[280px] border-0 bg-transparent"
              />
            ) : targetProvider === 'feishu' ? (
              <div
                id={feishuContainerId}
                className="flex h-[256px] w-[256px] items-center justify-center overflow-hidden rounded-[12px]"
              />
            ) : null}
          </div>

          {fallbackHint && (
            <p className="mt-3 flex items-center gap-1.5 text-[12.5px] text-[var(--ink-2)]">
              <Icon icon="lucide:loader-2" width={13} height={13} className="animate-spin text-[var(--accent)]" aria-hidden="true" />
              <span>{fallbackHint}</span>
            </p>
          )}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 pt-2">
          <button
            type="button"
            onClick={handleCancelClick}
            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13.5px] font-medium text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
          >
            <Icon icon="lucide:arrow-left" width={15} height={15} aria-hidden="true" />
            <span>{scene === 'bind' ? '返回' : '返回其他方式'}</span>
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleOpenPopupSync}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
            >
              <Icon icon="lucide:external-link" width={14} height={14} aria-hidden="true" />
              <span>新窗口打开</span>
            </button>
            <button
              type="button"
              onClick={() => onFallbackRedirect()}
              className="inline-flex h-9 cursor-pointer items-center rounded-full px-3 text-[13px] font-medium text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
            >
              直接跳转
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col justify-between">
      <div className="flex flex-col items-center rounded-[20px] border border-[var(--border-default)] bg-[var(--bg-canvas)]/50 px-6 py-8 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-xs">
          {meta.icon}
        </div>
        <h2 className="text-[17px] font-medium tracking-[-0.01em] text-[var(--ink-1)]">
          正在等待 {displayName} 授权
        </h2>
        <p className="mt-2 max-w-[340px] text-[13.5px] leading-[1.6] text-[var(--ink-2)]">
          请在弹出的独立窗口中完成{displayName}账号确认，授权完成后本页面会自动继续。
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={handleOpenPopupSync}
            className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-5 text-[13.5px] font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
          >
            <Icon icon="lucide:refresh-cw" width={14} height={14} aria-hidden="true" />
            <span>重新打开窗口</span>
          </button>
          <button
            type="button"
            onClick={() => onFallbackRedirect()}
            className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 text-[13.5px] font-medium text-[var(--ink-1)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
          >
            <span>改用当前页跳转</span>
          </button>
        </div>
      </div>

      <div className="mt-6 flex items-center justify-between pt-2">
        <button
          type="button"
          onClick={handleCancelClick}
          className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13.5px] font-medium text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
        >
          <Icon icon="lucide:arrow-left" width={15} height={15} aria-hidden="true" />
          <span>{scene === 'bind' ? '取消绑定' : '取消并选择其他方式'}</span>
        </button>
      </div>
    </div>
  );
}
