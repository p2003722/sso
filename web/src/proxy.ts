import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function proxy(request: NextRequest) {
  const sessionCookie = request.cookies.get('sso_session');
  const { pathname } = request.nextUrl;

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
