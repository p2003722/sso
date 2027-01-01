/**
 * 全局 fetch 拦截器：为所有受保护的 /api 请求自动注入安全签名请求头
 * 兼容客户端直接调用的原生 fetch 与 api.ts 统一封装
 */
import { EXPLICIT_SIGN_KEY, generateRequestSignature } from './signer';
import { clearPrefetchPool, consumePrefetched } from './prefetch-pool';

// 运行时从服务端拉取的门户临时签名票据（免在构建期暴露主 SSO_SIGN_KEY，实现全网通用预构建镜像）
let runtimeWebTicket = '';
let runtimeTicketExpiresAt = 0;
let inflightTicketPromise: Promise<string> | null = null;

export function setRuntimeWebTicket(ticket?: string, expiresAt?: number) {
  if (!ticket) return;
  runtimeWebTicket = ticket;
  runtimeTicketExpiresAt = typeof expiresAt === 'number' && expiresAt > 0 ? expiresAt : Math.floor(Date.now() / 1000) + 1800;
}

async function ensureRuntimeWebTicket(
  rawFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  forceRefresh = false
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  if (!forceRefresh && runtimeWebTicket && runtimeTicketExpiresAt - nowSec > 300) {
    return runtimeWebTicket;
  }
  if (!forceRefresh && inflightTicketPromise) {
    return inflightTicketPromise;
  }
  inflightTicketPromise = (async () => {
    try {
      const res = await rawFetch('/api/public/web-ticket', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'include',
      });
      if (!res.ok) return runtimeWebTicket;
      const data = (await res.json()) as { ticket?: string; expires_at?: number };
      if (data.ticket) {
        setRuntimeWebTicket(data.ticket, data.expires_at);
        return data.ticket;
      }
      return runtimeWebTicket;
    } catch {
      return runtimeWebTicket;
    } finally {
      inflightTicketPromise = null;
    }
  })();
  return inflightTicketPromise;
}

// 白名单前缀（开放标准与无需验签的接口，与后端 signature.go 保持严格对齐）
const WHITELIST_PREFIXES = [
  '/api/oauth/',
  '/api/agent-auth/',
  '/api/docs/',
  '/health',
  '/metrics',
  '/.well-known/',
  '/uploads/',
];

function isWhitelisted(pathname: string): boolean {
  for (const prefix of WHITELIST_PREFIXES) {
    if (pathname.startsWith(prefix)) {
      return true;
    }
  }
  if (
    pathname === '/api/public/branding' ||
    pathname === '/api/public/web-ticket' ||
    pathname === '/api/setup/status' ||
    pathname === '/api/setup/init' ||
    pathname === '/api/social/wechat-oa-relay'
  ) {
    return true;
  }
  // 第三方社交登录浏览器重定向授权、绑定与回调
  if (
    pathname.startsWith('/api/social/') &&
    (pathname.endsWith('/authorize') || pathname.endsWith('/callback') || pathname.endsWith('/link'))
  ) {
    return true;
  }
  if (pathname === '/api/auth/logout') {
    return true;
  }
  // 大文件/头像/Logo/数据库文件上传（multipart/form-data 流式传输，由登录 Session 保护）
  if (
    pathname === '/api/user/upload-avatar' ||
    pathname === '/api/admin/apps/upload-logo' ||
    pathname === '/api/admin/ip2region/upload'
  ) {
    return true;
  }
  return false;
}

// 公开鉴权端点：返回 401 表示凭证错误而非会话过期，不触发全局跳登录
const AUTH_EXEMPT_401_PATHS = [
  '/api/auth/login',
  '/api/auth/login/code',
  '/api/auth/register',
  '/api/auth/identify',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/auth/send-code',
  '/api/auth/recover-account',
  '/api/auth/2fa/',
  '/api/auth/passkey/login',
  '/api/auth/relay/',
  '/api/auth/accounts',
  '/api/auth/me',
  '/api/auth/logout',
  '/api/social/bind-',
  '/api/social/temp-info',
];

let sessionExpiredLockAt = 0;

function isExemptFromGlobal401(pathname: string): boolean {
  return AUTH_EXEMPT_401_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

const SIGNATURE_ERROR_CODES = new Set([
  'REQUEST_EXPIRED',
  'INVALID_TIMESTAMP',
  'SIGNATURE_MISMATCH',
  'MISSING_SIGNATURE',
  'NONCE_REPLAY',
  'BODY_TAMPERED',
  'WEB_TICKET_EXPIRED',
  'WEB_TICKET_INVALID',
  'INVALID_WEB_TICKET',
]);

async function maybeNotifySessionExpired(pathname: string, response: Response) {
  if (response.status !== 401 || typeof window === 'undefined') return;
  if (isExemptFromGlobal401(pathname)) return;
  try {
    const errBody = (await response.clone().json()) as { code?: string };
    if (errBody.code && SIGNATURE_ERROR_CODES.has(errBody.code)) {
      return;
    }
  } catch {
    // 非 JSON 401 按会话过期处理
  }
  const now = Date.now();
  // 单飞防重（3 秒内仅派发一次）
  if (now - sessionExpiredLockAt < 3000) return;
  sessionExpiredLockAt = now;
  window.dispatchEvent(new CustomEvent('sso:session-expired', { detail: { pathname } }));
}

let isInitialized = false;

export function setupFetchInterceptor() {
  if (typeof window === 'undefined' || isInitialized) {
    return;
  }
  isInitialized = true;

  const originalFetch = window.fetch;

  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    try {
      let urlStr = '';
      if (typeof input === 'string') {
        urlStr = input;
      } else if (input instanceof URL) {
        urlStr = input.toString();
      } else if (input instanceof Request) {
        urlStr = input.url;
      }

      // 解析 pathname 与 query，并严格校验同源，避免向第三方跨域接口注入签名头
      let pathname = urlStr;
      let queryStr = '';
      let isSameOrigin = true;

      if (urlStr.startsWith('http://') || urlStr.startsWith('https://')) {
        try {
          const parsed = new URL(urlStr);
          isSameOrigin = parsed.origin === window.location.origin;
          pathname = parsed.pathname;
          queryStr = parsed.search;
        } catch {
          isSameOrigin = false;
        }
      } else {
        const qIdx = urlStr.indexOf('?');
        if (qIdx !== -1) {
          pathname = urlStr.substring(0, qIdx);
          queryStr = urlStr.substring(qIdx);
        }
      }

      // 仅对同源 /api/ 且不在白名单中的请求处理预取复用与注入加签
      if (isSameOrigin && pathname.startsWith('/api/') && !isWhitelisted(pathname)) {
        const reqMethod = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
        if (reqMethod === 'GET' || reqMethod === 'HEAD') {
          if (reqMethod === 'GET') {
            const hit = consumePrefetched(`${pathname}${queryStr}`);
            if (hit) {
              return new Response(JSON.stringify(hit.data), {
                status: hit.status,
                headers: { 'Content-Type': 'application/json' },
              });
            }
          }
        } else {
          clearPrefetchPool();
        }

        const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : {}));
        const contentType = (headers.get('Content-Type') || '').toLowerCase();
        const rawBodyData: unknown = init?.body ?? null;
        // FormData 或显式 multipart/form-data 直接放行，避免摘要不匹配与破坏 boundary
        if (rawBodyData instanceof FormData || contentType.includes('multipart/form-data')) {
          return originalFetch.call(this, input, init);
        }

        // 如果调用方已经显式提供了 X-Signature，不重复加签
        if (!headers.has('X-Signature')) {
          let bodyData: unknown = rawBodyData;
          if (bodyData === null && input instanceof Request && reqMethod !== 'GET' && reqMethod !== 'HEAD') {
            try {
              const clonedText = await input.clone().text();
              bodyData = clonedText || null;
            } catch {
              bodyData = null;
            }
          }
          const token = headers.get('Authorization') || '';

          // 若 Body 为 FormData 或 ReadableStream，留空让服务端不校验 BodyHash
          if (bodyData instanceof FormData || (typeof ReadableStream !== 'undefined' && bodyData instanceof ReadableStream)) {
            bodyData = null;
          }

          const useWebTicket = !EXPLICIT_SIGN_KEY;
          let activeKey = EXPLICIT_SIGN_KEY;
          if (useWebTicket) {
            activeKey = await ensureRuntimeWebTicket(originalFetch);
          }

          const isRequestObj = input instanceof Request;
          const sendSigned = async (keyToUse: string, withTicketHeader: boolean): Promise<Response> => {
            const reqHeaders = new Headers(headers);
            const sigHeaders = generateRequestSignature(pathname, queryStr, bodyData, token, keyToUse);
            reqHeaders.set('X-Timestamp', sigHeaders['X-Timestamp']);
            reqHeaders.set('X-Nonce', sigHeaders['X-Nonce']);
            reqHeaders.set('X-Signature', sigHeaders['X-Signature']);
            if (sigHeaders['X-Body-Hash']) {
              reqHeaders.set('X-Body-Hash', sigHeaders['X-Body-Hash']);
            } else {
              reqHeaders.delete('X-Body-Hash');
            }
            if (withTicketHeader && keyToUse) {
              reqHeaders.set('X-Web-Ticket', keyToUse);
            } else {
              reqHeaders.delete('X-Web-Ticket');
            }
            if (isRequestObj) {
              const reqInit: RequestInit = {
                ...init,
                method: reqMethod,
                headers: reqHeaders,
                credentials: init?.credentials ?? input.credentials,
              };
              if (reqMethod !== 'GET' && reqMethod !== 'HEAD' && bodyData !== null) {
                reqInit.body = bodyData as BodyInit;
              }
              return originalFetch.call(this, urlStr, reqInit);
            }
            const newInit: RequestInit = {
              ...init,
              headers: reqHeaders,
            };
            return originalFetch.call(this, input, newInit);
          };

          if (useWebTicket && !activeKey) {
            return new Response(
              JSON.stringify({ code: 'WEB_TICKET_UNAVAILABLE', error: '无法获取安全签名票据，请检查网络后重试' }),
              { status: 503, headers: { 'Content-Type': 'application/json' } }
            );
          }

          let response = await sendSigned(activeKey, useWebTicket);

          // 门户临时票据跨小时过期或服务重启轮换密钥时，自动刷新票据并仅重放 1 次
          if (useWebTicket && response.status === 401) {
            let errCode = '';
            try {
              const errBody = (await response.clone().json()) as { code?: string };
              errCode = errBody.code || '';
            } catch {
              errCode = '';
            }
            if (errCode === 'WEB_TICKET_EXPIRED' || errCode === 'WEB_TICKET_INVALID' || errCode === 'INVALID_WEB_TICKET') {
              runtimeWebTicket = '';
              runtimeTicketExpiresAt = 0;
              const refreshed = await ensureRuntimeWebTicket(originalFetch, true);
              if (refreshed) {
                response = await sendSigned(refreshed, true);
              }
            }
          }

          await maybeNotifySessionExpired(pathname, response);
          return response;
        }
      }
    } catch (e) {
      console.warn('SSO Signature Interceptor warning:', e);
    }

    return originalFetch.call(this, input, init);
  };
}

// 客户端环境直接自动初始化
if (typeof window !== 'undefined') {
  setupFetchInterceptor();
}
