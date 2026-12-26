import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function proxy(request: NextRequest) {
  const sessionCookie = request.cookies.get('sso_session');
  const { pathname, searchParams } = request.nextUrl;

  // 根路径直接按登录态分流（对齐 Google / Microsoft 账号中心）：
  // 已登录直入 /home，未登录直跳 /login 并透传 redirect 深链参数
  if (pathname === '/') {
    if (sessionCookie) {
      return NextResponse.redirect(new URL('/home', request.url));
    }
    const loginUrl = new URL('/login', request.url);
    const redirectParam = searchParams.get('redirect');
    if (redirectParam) {
      loginUrl.searchParams.set('redirect', redirectParam);
    }
    return NextResponse.redirect(loginUrl);
  }

  // 检查需要登录的路径
  const protectedPaths = [
    '/home',
    '/profile',
    '/security',
    '/orders',
    '/authorized-apps',
    '/logs',
    '/admin',
    '/sessions',
  ];
  const isProtected = protectedPaths.some((p) => pathname.startsWith(p));

  if (isProtected && !sessionCookie) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('redirect', pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/',
    '/home/:path*',
    '/profile/:path*',
    '/security/:path*',
    '/orders/:path*',
    '/authorized-apps/:path*',
    '/logs/:path*',
    '/admin/:path*',
    '/sessions/:path*',
  ],
};
