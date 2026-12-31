'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Spinner from '@/components/ui/Spinner';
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

export interface SocialEmbedInitResponse {
  provider: string;
  client_id: string;
  redirect_uri: string;
  state: string;
  auth_url: string;
  wechat_iframe_url?: string;
  feishu_goto_url?: string;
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
 * 预初始化内嵌扫码授权参数（供外层页面在顶部流光进度条期间并发调用，实现飞入首帧零等待）。
 */
export async function fetchSocialEmbedInit(
  authorizeBasePath: string,
  extraQuery?: Record<string, string>,
): Promise<SocialEmbedInitResponse> {
  const initUrl = buildUrl(authorizeBasePath, {
    ...(extraQuery ?? {}),
    ui_mode: 'embed',
    format: 'json',
    theme: 'light',
  });
  const res = await fetch(initUrl, { credentials: 'include' });
  if (!res.ok) {
    throw new Error(`初始化扫码失败（HTTP ${res.status}）`);
  }
  return (await res.json()) as SocialEmbedInitResponse;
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
  /** 外部预取好的内嵌扫码初始化元数据（传入后飞入首帧即直出 iframe） */
  initialEmbedData?: SocialEmbedInitResponse | null;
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

/**
 * 第三方登录/绑定统一舞台卡面板（严格对标 RelayLoginStep 与 Google M3 规范）：
 * - embed 模式：左码右文沉降舞台卡，188×188 纯白瓷片四边光学等距居中，无冗余重复标题；
 * - popup 模式：左标右文沉降等待卡，提供重开小窗与改用当前页跳转；
 * - 底部动作栏统一右对齐，仅保留单一「选择其他登录方式」/「取消」操作。
 */
export default function SocialAuthFlowPanel({
  scene,
  providerKey,
  targetProvider,
  mode,
  authorizeBasePath,
  extraQuery,
  initialEmbedData = null,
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

  const [wechatIframeUrl, setWechatIframeUrl] = useState<string>(
    () => initialEmbedData?.wechat_iframe_url ?? '',
  );
  const [embedReady, setEmbedReady] = useState(false);
  const [fallbackHint, setFallbackHint] = useState('');

  const fallbackTriggeredRef = useRef(false);
  const iframeLoadedRef = useRef(false);
  const extraQueryKey = JSON.stringify(extraQuery ?? {});

  // 监听微信官方 qrconnect 的 wxQRcodeReady 消息，保证二维码淡入时机精准
  useEffect(() => {
    if (mode !== 'embed' || targetProvider !== 'wechat') return;
    const handleWeChatMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== 'https://open.weixin.qq.com') return;
      if (typeof event.data !== 'string') return;
      try {
        const parsed = JSON.parse(event.data) as { type?: unknown; status?: unknown };
        if (parsed.type === 'status' && parsed.status === 'wxQRcodeReady') {
          iframeLoadedRef.current = true;
          setEmbedReady(true);
        }
      } catch {
        // 忽略非 JSON 消息
      }
    };
    window.addEventListener('message', handleWeChatMessage, false);
    return () => {
      window.removeEventListener('message', handleWeChatMessage, false);
    };
  }, [mode, targetProvider]);

  // embed 模式：获取或复用预初始化元数据，挂载官方二维码并挂接加载超时自动回退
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

    let removeFeishuListener: (() => void) | null = null;
    let watchTimer: number | null = null;

    const initPromise = initialEmbedData
      ? Promise.resolve(initialEmbedData)
      : fetchSocialEmbedInit(authorizeBasePath, parsedExtra);

    initPromise
      .then(async (data) => {
        if (!active) return;

        if (targetProvider === 'wechat') {
          if (!data.wechat_iframe_url) {
            throw new Error('未返回微信扫码页面地址');
          }
          setWechatIframeUrl((prev) => prev || data.wechat_iframe_url || '');
          watchTimer = window.setTimeout(() => {
            if (active && !iframeLoadedRef.current) {
              triggerSafeFallback('微信二维码加载超时，正在切换至授权页面…');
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
            width: '188',
            height: '188',
            style: 'width:188px;height:188px;border:0;display:block;',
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
            try {
              const target = new URL(gotoUrl);
              if (target.protocol !== 'https:' && target.protocol !== 'http:') return;
              target.searchParams.set('tmp_code', tmpCode);
              window.location.replace(target.toString());
            } catch {
              triggerSafeFallback('回调地址异常，正在跳转授权页面…');
            }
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
        triggerSafeFallback(`无法在卡片内加载${displayName}二维码，正在跳转授权页面…`);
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
    initialEmbedData,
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
        <div className="flex flex-col gap-3">
          {/* 左码右文沉降舞台卡：全宽贴合标题轴线，明暗双主题统一纯白瓷片承载二维码 */}
          <div className="flex flex-col items-center gap-5 rounded-[20px] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/55 p-5 sm:flex-row sm:items-center">
            <div className="relative h-[188px] w-[188px] shrink-0 overflow-hidden rounded-[16px] bg-white shadow-[var(--shadow-ambient)] ring-1 ring-black/[0.05]">
              {/* 柔和骨架遮罩，直至微信/飞书二维码就绪后淡出 */}
              <div
                aria-hidden={embedReady}
                className={cn(
                  'pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-white transition-opacity duration-200',
                  embedReady ? 'opacity-0' : 'opacity-100',
                )}
              >
                <div className="h-[140px] w-[140px] animate-pulse rounded-[12px] bg-[#eef2f6]" />
              </div>

              {targetProvider === 'wechat' && wechatIframeUrl ? (
                <iframe
                  src={wechatIframeUrl}
                  title="微信扫码授权"
                  scrolling="no"
                  sandbox="allow-scripts allow-top-navigation allow-same-origin allow-forms"
                  onLoad={() => {
                    iframeLoadedRef.current = true;
                    setEmbedReady(true);
                  }}
                  // 实测微信 stylelite=1 黑码位于 iframe 顶部 11px..150px（高 139px），
                  // 偏移 top-[13px] 可让黑码在 188×188 纯白瓷片内四边白边严格等距（24.5px）
                  className={cn(
                    'absolute left-1/2 top-[13px] h-[175px] w-[220px] -translate-x-1/2 border-0 bg-white transition-opacity duration-200',
                    embedReady ? 'opacity-100' : 'opacity-0',
                  )}
                />
              ) : targetProvider === 'feishu' ? (
                <div
                  id={feishuContainerId}
                  className={cn(
                    'flex h-[188px] w-[188px] items-center justify-center bg-white transition-opacity duration-200',
                    embedReady ? 'opacity-100' : 'opacity-0',
                  )}
                />
              ) : null}
            </div>

            <div className="flex w-full min-w-0 flex-1 flex-col gap-2.5 text-center sm:text-left">
              <div className="inline-flex items-center justify-center gap-2 sm:justify-start">
                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-xs">
                  {meta.icon}
                </span>
                <span className="text-[15px] font-medium text-[var(--ink-1)]">
                  {displayName}扫一扫
                </span>
              </div>

              <p className="text-[13px] leading-[1.6] text-[var(--ink-2)]">
                打开手机{displayName}扫描二维码，在手机端确认后即可自动完成{actionVerb}。
              </p>

              {fallbackHint ? (
                <div className="flex items-center justify-center gap-1.5 pt-1 text-[12.5px] text-[var(--ink-2)] sm:justify-start">
                  <Spinner size="sm" />
                  <span>{fallbackHint}</span>
                </div>
              ) : (
                <p className="pt-1 text-[12.5px] text-[var(--ink-3)]">
                  二维码未显示？{' '}
                  <button
                    type="button"
                    onClick={handleOpenPopupSync}
                    className="cursor-pointer font-medium text-[var(--accent)] transition-opacity hover:underline hover:opacity-85"
                  >
                    改用授权页打开
                  </button>
                </p>
              )}
            </div>
          </div>
        </div>

        {/* 底部操作区：100% 对齐全站 Google M3 右下角蓝色文字胶囊 */}
        <div className="mt-auto flex items-center justify-end pt-8">
          {scene === 'bind' ? (
            <Button type="button" variant="secondary" size="sm" onClick={handleCancelClick}>
              取消
            </Button>
          ) : (
            <button
              type="button"
              onClick={handleCancelClick}
              className="inline-flex h-10 cursor-pointer items-center rounded-full px-4 text-[14px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
            >
              选择其他登录方式
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col justify-between">
      <div className="flex flex-col items-center gap-5 rounded-[20px] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]/55 p-5 sm:flex-row sm:items-start">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-[var(--shadow-ambient)]">
          {meta.icon}
        </div>

        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-2 text-center sm:items-start sm:text-left">
          <div className="inline-flex items-center gap-2 text-[15px] font-medium text-[var(--ink-1)]">
            <Spinner size="sm" />
            <span>正在等待 {displayName} 授权确认</span>
          </div>
          <p className="text-[13px] leading-[1.6] text-[var(--ink-2)]">
            请在弹出的独立窗口中完成{displayName}账号验证，完成后当前页面将自动继续。
          </p>

          <div className="mt-2 flex flex-wrap items-center justify-center gap-2 sm:justify-start">
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={handleOpenPopupSync}
              icon={<Icon icon="lucide:refresh-cw" width={13} height={13} aria-hidden="true" />}
              className="h-9 px-4"
            >
              重新唤起窗口
            </Button>
            <button
              type="button"
              onClick={() => onFallbackRedirect()}
              className="inline-flex h-9 cursor-pointer items-center rounded-full px-3 text-[13px] font-medium text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]"
            >
              改用当前页跳转
            </button>
          </div>
        </div>
      </div>

      <div className="mt-auto flex items-center justify-end pt-8">
        {scene === 'bind' ? (
          <Button type="button" variant="secondary" size="sm" onClick={handleCancelClick}>
            取消
          </Button>
        ) : (
          <button
            type="button"
            onClick={handleCancelClick}
            className="inline-flex h-10 cursor-pointer items-center rounded-full px-4 text-[14px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
          >
            选择其他登录方式
          </button>
        )}
      </div>
    </div>
  );
}
