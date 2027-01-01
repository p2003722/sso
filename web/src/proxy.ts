import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

const STATIC_FRONTEND_EXT_RE = /\.(?:svg|png|jpg|jpeg|gif|webp|ico|xml|json)$/i;
const ROOT_TXT_RE = /^\/[a-zA-Z0-9_-]+\.txt$/;

function isBackendProxyPath(pathname: string): boolean {
  if (pathname === '/api/admin/ip2region/upload') {
    return false;
  }
  if (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/uploads/') ||
    pathname.startsWith('/.well-known/')
  ) {
    return true;
  }
  if (
    pathname === '/apple-app-site-association' ||
    pathname === '/health' ||
    pathname === '/llms.txt'
  ) {
    return true;
  }
  return ROOT_TXT_RE.test(pathname);
}

export function proxy(request: NextRequest) {
  // 拦截针对未使用 Server Actions 的自动化扫描探测，避免污染错误日志
  if (request.headers.has('next-action')) {
    return new NextResponse('Bad Request', { status: 400 });
  }

  const { pathname, search } = request.nextUrl;

  // 运行时动态反向代理后端（避免 next.config.ts rewrites 在构建期烤死 SSO_BACKEND_ORIGIN）
  if (isBackendProxyPath(pathname)) {
    const backendOrigin = (
      process.env.SSO_BACKEND_ORIGIN || 'http://127.0.0.1:8080'
    ).replace(/\/+$/, '');
    const targetUrl = new URL(pathname + search, backendOrigin);
    const reqHeaders = new Headers(request.headers);
    const fwdHost =
      request.headers.get('x-forwarded-host') || request.headers.get('host');
    if (fwdHost) {
      reqHeaders.set('x-forwarded-host', fwdHost);
    }
    const fwdProto =
      request.headers.get('x-forwarded-proto') ||
      request.nextUrl.protocol.replace(':', '');
    if (fwdProto) {
      reqHeaders.set('x-forwarded-proto', fwdProto);
    }
    return NextResponse.rewrite(targetUrl, {
      request: { headers: reqHeaders },
    });
  }

  // 专用 512MB 上传 Route Handler 与公开静态文件直接放行
  if (
    pathname === '/api/admin/ip2region/upload' ||
    STATIC_FRONTEND_EXT_RE.test(pathname)
  ) {
    return NextResponse.next();
  }

  const sessionCookie = request.cookies.get('sso_session');

  // 根路径：已登录直接进入 /home，未登录放行渲染极简介绍页
  if (pathname === '/') {
    if (sessionCookie) {
      const homeUrl = request.nextUrl.clone();
      homeUrl.pathname = '/home';
      homeUrl.search = '';
      return NextResponse.redirect(homeUrl);
    }
    return NextResponse.next();
  }

  // 检查需要登录的路径
  const protectedPaths = [
    '/home',
    '/profile',
    '/security',
    '/orders',
    '/authorized-apps',
    '/agent-delegations',
    '/logs',
    '/admin',
    '/sessions',
  ];
  const isProtected = protectedPaths.some((p) => pathname.startsWith(p));

  if (isProtected && !sessionCookie) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = '/login';
    loginUrl.search = '';
    loginUrl.searchParams.set('redirect', pathname + search);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon\\.ico|custom/).*)'],
};
