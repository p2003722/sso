import type { NextConfig } from 'next';

// 后端源可用环境变量覆盖（本地多项目端口冲突时用备用端口；生产默认 8080 不变）
const BACKEND_ORIGIN = process.env.SSO_BACKEND_ORIGIN || 'http://localhost:8080';
const ALLOWED_DEV_ORIGINS = (process.env.NEXT_ALLOWED_DEV_ORIGINS || '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  ...(process.env.NODE_ENV === 'development' && ALLOWED_DEV_ORIGINS.length > 0
    ? { allowedDevOrigins: ALLOWED_DEV_ORIGINS }
    : {}),
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${BACKEND_ORIGIN}/api/:path*`,
      },
      {
        source: '/uploads/:path*',
        destination: `${BACKEND_ORIGIN}/uploads/:path*`,
      },
      {
        source: '/.well-known/:path*',
        destination: `${BACKEND_ORIGIN}/.well-known/:path*`,
      },
      {
        source: '/:filename([a-zA-Z0-9_-]+\\.txt)',
        destination: `${BACKEND_ORIGIN}/:filename`,
      },
    ];
  },
  async headers() {
    return [
      // 哈希静态资源：长缓存；其余（HTML/API）一律 no-store——
      // Safari 启发式缓存 HTML 会锁死旧 chunk 引用，导致部署后仍跑旧 CSS/JS
      {
        source: '/_next/static/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        source: '/:path*((?!_next).*)',
        headers: [{ key: 'Cache-Control', value: 'no-store, must-revalidate' }],
      },
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-XSS-Protection', value: '1; mode=block' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
        ],
      },
      // 仅允许同源内嵌回调页在极少数子 iframe 回退场景下被父卡片接收 postMessage
      {
        source: '/auth/callback',
        headers: [{ key: 'X-Frame-Options', value: 'SAMEORIGIN' }],
      },
    ];
  },
};

export default nextConfig;
