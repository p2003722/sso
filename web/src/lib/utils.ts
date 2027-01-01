import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * 合并并去重 Tailwind CSS 类名。
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/**
 * Parse a User-Agent string into browser, OS, and device type.
 */
export function parseUA(ua: string): { browser: string; os: string; device: string } {
  if (!ua) return { browser: '未知', os: '', device: '' };

  // Check for common non-browser API clients / backend runtimes
  if (/go-http-client|golang|curl|postman|java|python|httpclient|axios|node-fetch|okhttp|ureq|rust|wget|urllib|requests/i.test(ua)) {
    let browser = '应用后端服务';
    if (/curl/i.test(ua)) browser = 'curl 命令行工具';
    else if (/postman/i.test(ua)) browser = 'Postman 测试工具';
    else if (/ureq/i.test(ua) || /rust/i.test(ua)) browser = 'Rust ureq 客户端 (后端)';
    else if (/python|requests|urllib/i.test(ua)) browser = 'Python HTTP 客户端 (后端)';
    else if (/go-http-client|golang/i.test(ua)) browser = 'Go HTTP 客户端 (后端)';
    else if (/okhttp|java|spring/i.test(ua)) browser = 'Java HTTP 客户端 (后端)';
    else if (/axios|node-fetch|node/i.test(ua)) browser = 'Node.js HTTP 客户端 (后端)';
    else if (/wget/i.test(ua)) browser = 'wget 下载工具';
    else if (/home-assistant|hass/i.test(ua)) browser = 'Home Assistant 服务 (后端)';

    return { browser, os: '后端服务', device: 'API 请求' };
  }

  let os = '';
  if (ua.includes('Windows')) os = 'Windows';
  else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';
  else if (ua.includes('Macintosh') || ua.includes('Mac OS X')) os = 'macOS';
  else if (ua.includes('Android')) os = 'Android';
  else if (ua.includes('Linux')) os = 'Linux';

  let browser = '';
  if (ua.includes('MicroMessenger')) browser = '微信内置浏览器';
  else if (ua.includes('MQQBrowser')) browser = 'QQ浏览器';
  else if (ua.includes('QQ/') || ua.includes('QQ ')) browser = 'QQ内置浏览器';
  else if (ua.includes('Weibo')) browser = '微博';
  else if (ua.includes('AlipayClient')) browser = '支付宝';
  else if (ua.includes('Edg/') || ua.includes('EdgA/') || ua.includes('EdgiOS/') || ua.includes('Edge')) browser = 'Edge';
  else if (ua.includes('OPR/') || ua.includes('Opera')) browser = 'Opera';
  else if (ua.includes('Firefox') || ua.includes('FxiOS')) browser = 'Firefox';
  else if (ua.includes('Chrome') || ua.includes('CriOS')) browser = 'Chrome';
  else if (ua.includes('Safari') && !ua.includes('Chrome')) browser = 'Safari';

  if (!browser && !os) {
    return { browser: '未知', os: '', device: '' };
  }

  return {
    browser: browser || '未知浏览器',
    os: os || '未知系统',
    device:
      ua.includes('Mobi') || ua.includes('Android') || ua.includes('iPhone')
        ? '移动设备'
        : '桌面设备',
  };
}

/**
 * Format a User-Agent string into a clean human-readable name.
 */
export function formatUA(ua: string): string {
  const { browser, os } = parseUA(ua);
  if (browser === '未知' || (browser === '未知浏览器' && os === '未知系统')) {
    return '未知';
  }
  if (os === '后端服务') {
    return browser;
  }
  if (browser === '未知浏览器') {
    return os ? `${os} 设备` : '未知';
  }
  if (os === '未知系统') {
    return browser;
  }
  return `${browser} · ${os}`;
}

/**
 * Validate a redirect URL to prevent open-redirect attacks.
 * Only allows same-origin relative paths.
 */
export function validateRedirect(redirect: string | null): string {
  const fallback = '/home';
  if (!redirect) return fallback;

  // 禁止反斜杠与控制字符（防止 /\localhost 或 CRLF 绕过同源校验）
  if (/[\\\r\n\t\0]/.test(redirect)) return fallback;

  // Only allow relative paths starting with /
  if (!redirect.startsWith('/')) return fallback;

  // Reject protocol-relative URLs
  if (redirect.startsWith('//')) return fallback;

  // Reject any URL with a protocol
  try {
    const url = new URL(redirect, 'http://localhost');
    if (url.origin !== 'http://localhost') return fallback;
    // 禁止登录后整页跳转到非授权类 /api/* 接口（如 /api/auth/logout、/api/social/*/link）
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/oauth/authorize') {
      return fallback;
    }
  } catch {
    return fallback;
  }

  return redirect;
}

/**
 * 净化 URL query 中的 error 参数，防止攻击者在官方域名下注入钓鱼客服电话或外部链接文案。
 */
export function sanitizeAuthErrorParam(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (
    trimmed.length > 80 ||
    /https?:\/\/|\/\/|www\.|[\r\n\t]|(?<!\d)\d{7,}(?!\d)|(?:客服|转账|汇款|vx|weixin|qq|telegram|tg)/i.test(
      trimmed,
    )
  ) {
    return '认证请求失败，请重新尝试';
  }
  return trimmed;
}

/**
 * 从 URLSearchParams 统一安全读取 redirect / return_to / next 参数（仅允许合法同源相对路径，不强塞默认值）。
 */
export function getSafeRedirectParam(
  searchParams: { get: (name: string) => string | null } | null | undefined,
): string {
  if (!searchParams) return '';
  const raw = (
    searchParams.get('redirect') ||
    searchParams.get('return_to') ||
    searchParams.get('next') ||
    ''
  ).trim();
  if (!raw || /[\\\r\n\t\0]/.test(raw) || !raw.startsWith('/') || raw.startsWith('//')) {
    return '';
  }
  try {
    const parsed = new URL(raw, 'http://localhost');
    if (parsed.origin !== 'http://localhost') return '';
    if (parsed.pathname.startsWith('/api/') && parsed.pathname !== '/api/oauth/authorize') {
      return '';
    }
  } catch {
    return '';
  }
  return raw;
}

/**
 * 构建认证子页查询串（保留合法站内 redirect 与 add_account=1，排除恶意外部地址）。
 */
export function buildAuthQuerySuffix(params: {
  redirect?: string | null;
  addAccount?: boolean;
  extra?: Record<string, string | null | undefined>;
}): string {
  const qs = new URLSearchParams();
  if (params.addAccount) {
    qs.set('add_account', '1');
  }
  const rawRedirect = (params.redirect || '').trim();
  if (
    rawRedirect &&
    !/[\\\r\n\t\0]/.test(rawRedirect) &&
    rawRedirect.startsWith('/') &&
    !rawRedirect.startsWith('//')
  ) {
    try {
      const parsed = new URL(rawRedirect, 'http://localhost');
      if (parsed.origin === 'http://localhost') {
        qs.set('redirect', rawRedirect);
      }
    } catch {
      // 忽略非法 redirect
    }
  }
  if (params.extra) {
    for (const [k, v] of Object.entries(params.extra)) {
      if (v && v.trim()) {
        qs.set(k, v.trim());
      }
    }
  }
  return qs.toString();
}

/**
 * 统一构建认证子页返回登录页的地址，确保不丢失 redirect 与 add_account=1。
 */
export function buildLoginBackHref(params: {
  redirect?: string | null;
  addAccount?: boolean;
}): string {
  const query = buildAuthQuerySuffix({
    redirect: params.redirect,
    addAccount: params.addAccount,
  });
  return query ? `/login?${query}` : '/login';
}

const DISALLOWED_OR_WEB_SCHEMES = new Set([
  'http',
  'https',
  'javascript',
  'data',
  'vbscript',
  'file',
  'blob',
  'about',
]);

/**
 * 判断 URL 是否为原生 App 的自定义协议（如 myapp://callback），排除 http(s) 与危险伪协议。
 */
export function isCustomAppScheme(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (/[\r\n\0]/.test(trimmed)) return false;
  const match = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  if (!match) return false;
  return !DISALLOWED_OR_WEB_SCHEMES.has(match[1].toLowerCase());
}

/**
 * 计算登录/验证完成后的目标 URL 与导航模式：
 * 若目标是 /api/*（特别是 /api/oauth/authorize），强制走整页跳转而非 Next.js 客户端软路由，
 * 避免 RSC fetch 吞掉后端 302 或自定义 Scheme 回调。
 */
export function preparePostAuthRedirectUrl(
  rawTarget: string | null | undefined,
  options?: { fromLogin?: boolean },
): { url: string; hardNavigate: boolean } {
  const safe = validateRedirect(rawTarget ?? null);
  if (!safe.startsWith('/api/')) {
    return { url: safe, hardNavigate: false };
  }

  let finalUrl = safe;
  const shouldMarkFromLogin = options?.fromLogin ?? true;
  const isOAuthAuthorize =
    safe === '/api/oauth/authorize' || safe.startsWith('/api/oauth/authorize?');
  if (shouldMarkFromLogin && isOAuthAuthorize) {
    try {
      const parsed = new URL(safe, 'http://localhost');
      if (!parsed.searchParams.has('from_login')) {
        parsed.searchParams.set('from_login', '1');
      }
      finalUrl = parsed.pathname + parsed.search + parsed.hash;
    } catch {
      finalUrl = safe;
    }
  }

  return { url: finalUrl, hardNavigate: true };
}

/**
 * 在登录、2FA、社交回调或跨端授权完成后执行重定向。
 */
export function navigateAfterAuth(
  router: { replace: (href: string) => void },
  rawTarget: string | null | undefined,
  options?: { fromLogin?: boolean },
): void {
  const { url, hardNavigate } = preparePostAuthRedirectUrl(rawTarget, options);
  if (hardNavigate && typeof window !== 'undefined') {
    window.location.replace(url);
    return;
  }
  router.replace(url);
}

/**
 * Format an ISO date string into a human-readable relative/absolute time.
 */
export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Format an ISO date string into a short date.
 */
export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('zh-CN');
}

/**
 * Format an ISO date string into a relative time string.
 */
export function formatRelativeTime(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const diff = now.getTime() - d.getTime();

  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  return d.toLocaleDateString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Format a WebAuthn/Passkey DOMException into a friendly Chinese message.
 */
export function formatWebAuthnError(err: unknown): string {
  if (!err) return '未知错误';

  // If it's a string, return it directly
  if (typeof err === 'string') return err;

  const name = err instanceof Error ? err.name : '';
  const message = (err instanceof Error ? err.message : '').toLowerCase();

  // Classify standard DOMExceptions
  if (name === 'NotAllowedError' || message.includes('not allowed') || message.includes('denied')) {
    return '用户取消了验证，或未授予通行密钥使用权限';
  }
  if (name === 'InvalidStateError' || message.includes('invalid state') || message.includes('already registered')) {
    return '该设备或钥匙尚未注册此通行密钥，或已存在匹配的凭证';
  }
  if (name === 'NotSupportedError' || message.includes('not supported') || message.includes('notimplemented')) {
    return '当前设备或浏览器不支持通行密钥，请确保已启用指纹/人脸识别';
  }
  if (name === 'SecurityError' || message.includes('security')) {
    return '安全验证失败，通行密钥必须在 HTTPS 连接或安全环境下使用';
  }
  if (name === 'AbortError' || message.includes('abort')) {
    return '验证操作已被中止，请重试';
  }
  if (name === 'ConstraintError') {
    return '不满足验证约束条件，验证失败';
  }
  if (name === 'TimeoutError') {
    return '验证操作超时，请重新发起验证';
  }
  if (name === 'UnknownError') {
    return '发生未知安全错误，请稍后再试';
  }

  return err instanceof Error ? err.message : '通行密钥验证失败，请重试';
}

/**
 * Convert an ArrayBuffer to a URL-safe base64 string (no padding).
 */
export function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 = window.btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

/**
 * Convert a URL-safe base64 string (no padding) to an ArrayBuffer.
 */
export function base64UrlToBuffer(base64url: string): ArrayBuffer {
  if (typeof base64url !== 'string') {
    devError('[base64UrlToBuffer] Invalid input type:', typeof base64url);
    return new ArrayBuffer(0);
  }

  // Clean whitespace/newlines
  const cleaned = base64url.trim().replace(/\s/g, '');

  let base64 = cleaned.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }

  try {
    const binary = window.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  } catch (err) {
    devError('[base64UrlToBuffer] Failed to decode base64 string:', {
      length: base64.length,
      error: err,
    });
    throw err;
  }
}

/**
 * 仅在开发环境输出错误日志
 */
export function devError(...args: unknown[]) {
  if (process.env.NODE_ENV === 'development') {
    console.error(...args);
  }
}

/**
 * 将三方渠道标识转为友好中文名
 */
export function formatProviderName(provider: string): string {
  if (!provider) return '第三方';
  const map: Record<string, string> = {
    wechat: '微信',
    wechat_mp: '微信公众号',
    wechat_miniapp: '微信小程序',
    github: 'GitHub',
    google: 'Google',
    feishu: '飞书',
    dingtalk: '钉钉',
  };
  return map[provider.toLowerCase()] || provider;
}

/**
 * 判断键盘事件是否处于输入法（IME）组词确认阶段（兼容 Safari 的 keyCode === 229）。
 */
export function isIMEComposingEvent(e: {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}): boolean {
  return Boolean(
    e.isComposing ||
      e.nativeEvent?.isComposing ||
      e.keyCode === 229 ||
      e.nativeEvent?.keyCode === 229,
  );
}
