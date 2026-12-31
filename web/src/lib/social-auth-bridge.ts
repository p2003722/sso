import { validateRedirect } from './utils';

export type SocialAuthUIMode = 'embed' | 'popup' | 'redirect';

/**
 * 桌面端支持在页面卡片内合法内嵌扫码的第三方渠道（经官方 Web QR / JSSDK 验证）。
 * 其余 12 个渠道均因 X-Frame-Options / CSP / Passkey / 跨站 Cookie 限制严禁 iframe 内嵌，
 * 统一走桌面独立弹出小窗，并在不兼容环境下自动回退为当前页整页跳转。
 */
export const EMBEDDABLE_SOCIAL_PROVIDERS: ReadonlySet<string> = new Set(['wechat', 'feishu']);

const SOCIAL_CALLBACK_CHANNEL = 'sso_social_auth_v1';
const SOCIAL_CALLBACK_STORAGE_KEY = 'sso_social_auth_callback_v1';
const SOCIAL_CALLBACK_EVENT_TYPE = 'SSO_SOCIAL_AUTH_CALLBACK';

const MOBILE_UA_RE = /Android|iPhone|iPad|iPod|HarmonyOS|Mobile/i;
const IN_APP_WEBVIEW_RE = /MicroMessenger|QQ\/|TIM\/|Feishu|Lark|DingTalk|AlipayClient|Weibo|ByteLocale/i;

export type SocialAuthIntent = 'login' | 'link';

export interface SocialAuthCallbackMessage {
  type: typeof SOCIAL_CALLBACK_EVENT_TYPE;
  eventId: string;
  search: string;
  timestamp: number;
  intent: SocialAuthIntent;
}

export type SocialCallbackAction =
  | { type: 'login_success'; redirect: string }
  | { type: 'bind_success'; provider: string }
  | { type: 'bind_error'; error: string }
  | { type: 'navigate'; href: string }
  | { type: 'error'; error: string; redirect: string };

function getRuntimeUserAgent(ua?: string): string {
  if (typeof ua === 'string') return ua;
  if (typeof window !== 'undefined') return window.navigator.userAgent || '';
  return '';
}

function getRuntimeViewportWidth(viewportWidth?: number): number {
  if (typeof viewportWidth === 'number') return viewportWidth;
  if (typeof window !== 'undefined') return window.innerWidth || 1280;
  return 1280;
}

/**
 * 统一解析实际发起授权的后端 provider 标识（处理微信开放平台网站应用与公众号网页授权分流）。
 */
export function resolveTargetSocialProvider(
  providerKey: string,
  activeProviders: string[],
  ua?: string,
): string {
  if (providerKey !== 'wechat') return providerKey;
  const userAgent = getRuntimeUserAgent(ua);
  const isWeChatClient = /MicroMessenger/i.test(userAgent);
  if (isWeChatClient && activeProviders.includes('wechat_mp')) {
    return 'wechat_mp';
  }
  if (activeProviders.includes('wechat')) {
    return 'wechat';
  }
  return activeProviders.includes('wechat_mp') ? 'wechat_mp' : 'wechat';
}

/**
 * 判断当前桌面环境是否可以对指定渠道启用「卡片内原生内嵌扫码」。
 */
export function canEmbedSocialProvider(
  providerKey: string,
  activeProviders: string[],
  ua?: string,
): boolean {
  if (!EMBEDDABLE_SOCIAL_PROVIDERS.has(providerKey)) {
    return false;
  }
  const userAgent = getRuntimeUserAgent(ua);
  if (providerKey === 'wechat') {
    // 仅配置了 wechat_mp 而未配置开放平台网站应用 wechat 时，不可走桌面 qrconnect 内嵌
    return activeProviders.includes('wechat') && !/MicroMessenger/i.test(userAgent);
  }
  if (providerKey === 'feishu') {
    return activeProviders.includes('feishu') && !/Feishu|Lark/i.test(userAgent);
  }
  return false;
}

/**
 * 判断当前环境是否必须自动回退到第三级「当前页整页跳转」（移动端、窄屏、内置 WebView）。
 */
export function shouldForceFullPageSocialRedirect(
  ua?: string,
  viewportWidth?: number,
): boolean {
  if (getRuntimeViewportWidth(viewportWidth) < 768) {
    return true;
  }
  const userAgent = getRuntimeUserAgent(ua);
  return MOBILE_UA_RE.test(userAgent) || IN_APP_WEBVIEW_RE.test(userAgent);
}

/**
 * 综合判定当前环境下点击某第三方渠道应采用的呈现模式。
 */
export function pickSocialAuthMode(
  providerKey: string,
  activeProviders: string[],
  ua?: string,
  viewportWidth?: number,
): SocialAuthUIMode {
  if (shouldForceFullPageSocialRedirect(ua, viewportWidth)) {
    return 'redirect';
  }
  if (canEmbedSocialProvider(providerKey, activeProviders, ua)) {
    return 'embed';
  }
  return 'popup';
}

/**
 * 在多屏感知的桌面屏幕居中位置同步打开独立授权小窗。
 * 必须在用户点击事件的同步调用栈内调用；若被浏览器拦截返回 null，调用方应立即回退整页跳转。
 */
export function openCenteredSocialPopup(
  url: string,
  windowName = 'sso_social_auth_popup',
): Window | null {
  if (typeof window === 'undefined') return null;
  const popupWidth = 520;
  const popupHeight = 660;
  const dualScreenLeft = window.screenLeft ?? window.screenX ?? 0;
  const dualScreenTop = window.screenTop ?? window.screenY ?? 0;
  const outerW = window.outerWidth || window.innerWidth || 1280;
  const outerH = window.outerHeight || window.innerHeight || 800;
  const left = Math.max(0, Math.round(dualScreenLeft + (outerW - popupWidth) / 2));
  const top = Math.max(0, Math.round(dualScreenTop + (outerH - popupHeight) / 2));

  const features = [
    `width=${popupWidth}`,
    `height=${popupHeight}`,
    `left=${left}`,
    `top=${top}`,
    'resizable=yes',
    'scrollbars=yes',
    'toolbar=no',
    'menubar=no',
    'location=yes',
    'status=no',
  ].join(',');

  try {
    const popup = window.open(url, windowName, features);
    if (!popup || popup.closed || typeof popup.closed === 'undefined') {
      return null;
    }
    try {
      popup.focus();
    } catch {
      // 忽略部分浏览器禁止跨窗口聚焦的限制
    }
    return popup;
  } catch {
    return null;
  }
}

/**
 * 清理回调查询串中的 ui_mode 内部标记，防止在顶层兜底跳转时循环识别为小窗。
 */
export function stripUIModeFromSearch(search: string): string {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(raw);
  params.delete('ui_mode');
  const next = params.toString();
  return next ? `?${next}` : '';
}

/**
 * 解析 /auth/callback 回传参数为统一的前端落地动作，供回调页与主窗口原地接管共用。
 */
export function resolveSocialCallbackAction(searchParams: URLSearchParams): SocialCallbackAction {
  const status = searchParams.get('status');
  const error = searchParams.get('error') || '';
  const tempToken = searchParams.get('temp_token') || '';
  const userId = searchParams.get('user_id') || '';
  const provider = searchParams.get('provider') || '';
  const addAccount = searchParams.get('add_account') === '1';
  const rawRedirect = (searchParams.get('redirect') || '').trim();
  const safeRedirect =
    rawRedirect && rawRedirect.startsWith('/') && !rawRedirect.startsWith('//') && !/[\\\r\n\t\0]/.test(rawRedirect)
      ? rawRedirect
      : '';
  const landingRedirect = validateRedirect(safeRedirect || null);
  const addAccountQuery = addAccount ? '&add_account=1' : '';
  const redirectQuery = `&redirect=${encodeURIComponent(landingRedirect)}`;

  if (status === 'login_success') {
    return { type: 'login_success', redirect: landingRedirect || '/home' };
  }
  if (status === 'bind_success') {
    return { type: 'bind_success', provider };
  }
  if (status === 'bind_error') {
    return { type: 'bind_error', error: error || '绑定第三方账号失败' };
  }
  if (status === '2fa') {
    return {
      type: 'navigate',
      href: `/2fa?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}${redirectQuery}${addAccountQuery}`,
    };
  }
  if (status === '2fa_setup') {
    return {
      type: 'navigate',
      href: `/2fa/setup?user_id=${encodeURIComponent(userId)}&temp_token=${encodeURIComponent(tempToken)}${redirectQuery}${addAccountQuery}`,
    };
  }
  if (status === 'social_bind') {
    return {
      type: 'navigate',
      href: `/social-bind?temp_token=${encodeURIComponent(tempToken)}&provider=${encodeURIComponent(provider)}${redirectQuery}${addAccountQuery}`,
    };
  }
  if (status === 'account_pending_deletion') {
    const username = searchParams.get('username') || '';
    return {
      type: 'navigate',
      href: `/recover-account?user_id=${encodeURIComponent(userId)}&username=${encodeURIComponent(username)}&temp_token=${encodeURIComponent(tempToken)}${redirectQuery}${addAccountQuery}`,
    };
  }
  if (error) {
    return { type: 'error', error, redirect: landingRedirect };
  }
  return { type: 'login_success', redirect: landingRedirect || '/home' };
}

function createCallbackEventId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isSocialAuthCallbackMessage(value: unknown): value is SocialAuthCallbackMessage {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<SocialAuthCallbackMessage>;
  return (
    candidate.type === SOCIAL_CALLBACK_EVENT_TYPE &&
    typeof candidate.eventId === 'string' &&
    typeof candidate.search === 'string' &&
    typeof candidate.timestamp === 'number'
  );
}

/**
 * 通过三通道（BroadcastChannel + localStorage storage 事件 + postMessage）
 * 向主窗口投递同源授权回调参数，彻底克服跨站 COOP 清空 window.opener 导致的断联。
 */
function inferIntentFromSearch(search: string): SocialAuthIntent {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  const status = new URLSearchParams(raw).get('status');
  if (status === 'bind_success' || status === 'bind_error') {
    return 'link';
  }
  return 'login';
}

export function publishSocialAuthCallback(search: string, mode: 'popup' | 'embed'): void {
  if (typeof window === 'undefined') return;
  const message: SocialAuthCallbackMessage = {
    type: SOCIAL_CALLBACK_EVENT_TYPE,
    eventId: createCallbackEventId(),
    search,
    timestamp: Date.now(),
    intent: inferIntentFromSearch(search),
  };

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const channel = new BroadcastChannel(SOCIAL_CALLBACK_CHANNEL);
      channel.postMessage(message);
      channel.close();
    } catch {
      // 忽略受限隐私环境下的通道异常
    }
  }

  try {
    const serialized = JSON.stringify(message);
    window.localStorage.setItem(SOCIAL_CALLBACK_STORAGE_KEY, serialized);
    window.localStorage.removeItem(SOCIAL_CALLBACK_STORAGE_KEY);
  } catch {
    // 忽略禁用本地存储时的异常
  }

  if (mode === 'embed' && window.parent && window.parent !== window) {
    try {
      window.parent.postMessage(message, window.location.origin);
    } catch {
      // 忽略跨源投递异常
    }
  }

  if (mode === 'popup' && window.opener && window.opener !== window) {
    try {
      window.opener.postMessage(message, window.location.origin);
    } catch {
      // 忽略 COOP 隔离后的 opener 访问异常
    }
  }
}

/**
 * 订阅同源弹出小窗或内嵌 iframe 回传的第三方授权回调事件，并基于 eventId 严格去重。
 */
export function subscribeSocialAuthCallback(
  onReceive: (params: URLSearchParams) => void,
  options?: { expectedIntent?: SocialAuthIntent },
): () => void {
  if (typeof window === 'undefined') return () => {};
  const seenEventIds = new Set<string>();
  const expectedIntent = options?.expectedIntent;

  const deliver = (payload: unknown) => {
    if (!isSocialAuthCallbackMessage(payload)) return;
    if (seenEventIds.has(payload.eventId)) return;
    if (expectedIntent && payload.intent && payload.intent !== expectedIntent) return;
    seenEventIds.add(payload.eventId);
    const raw = payload.search.startsWith('?') ? payload.search.slice(1) : payload.search;
    onReceive(new URLSearchParams(raw));
  };

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(SOCIAL_CALLBACK_CHANNEL);
      channel.onmessage = (event: MessageEvent<unknown>) => {
        deliver(event.data);
      };
    } catch {
      channel = null;
    }
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== SOCIAL_CALLBACK_STORAGE_KEY || !event.newValue) return;
    try {
      const parsed: unknown = JSON.parse(event.newValue);
      deliver(parsed);
    } catch {
      // 忽略无效 JSON
    }
  };

  const handleMessage = (event: MessageEvent<unknown>) => {
    if (event.origin !== window.location.origin) return;
    deliver(event.data);
  };

  window.addEventListener('storage', handleStorage);
  window.addEventListener('message', handleMessage);

  return () => {
    window.removeEventListener('storage', handleStorage);
    window.removeEventListener('message', handleMessage);
    if (channel) {
      try {
        channel.close();
      } catch {
        // 忽略重复关闭
      }
    }
  };
}
