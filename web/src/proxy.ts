import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function proxy(request: NextRequest) {
  const sessionCookie = request.cookies.get('sso_session');
  const { pathname } = request.nextUrl;

  // 根路径：已登录直接进入 /home，未登录放行渲染极简介绍页（对齐 Google myaccount.google.com/intro）
  if (pathname === '/') {
    if (sessionCookie) {
      return NextResponse.redirect(new URL('/home', request.url));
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
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('redirect', pathname + request.nextUrl.search);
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
    '/agent-delegations/:path*',
    '/logs/:path*',
    '/admin/:path*',
    '/sessions/:path*',
  ],
};
