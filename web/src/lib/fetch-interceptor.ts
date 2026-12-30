/**
 * 全局 fetch 拦截器：为所有受保护的 /api 请求自动注入安全签名请求头
 * 兼容客户端直接调用的原生 fetch 与 api.ts 统一封装
 */
import { generateRequestSignature } from './signer';
import { clearPrefetchPool, consumePrefetched } from './prefetch-pool';

// 白名单前缀（开放标准与无需验签的接口）
const WHITELIST_PREFIXES = [
  '/api/oauth/',
  '/api/docs/',
  '/health',
  '/.well-known/',
  '/uploads/',
];

function isWhitelisted(pathname: string): boolean {
  for (const prefix of WHITELIST_PREFIXES) {
    if (pathname.startsWith(prefix)) {
      return true;
    }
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

          const sigHeaders = generateRequestSignature(pathname, queryStr, bodyData, token);

          headers.set('X-Timestamp', sigHeaders['X-Timestamp']);
          headers.set('X-Nonce', sigHeaders['X-Nonce']);
          headers.set('X-Signature', sigHeaders['X-Signature']);
          if (sigHeaders['X-Body-Hash']) {
            headers.set('X-Body-Hash', sigHeaders['X-Body-Hash']);
          }

          const newInit: RequestInit = {
            ...init,
            headers,
          };

          return originalFetch.call(this, input, newInit);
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
