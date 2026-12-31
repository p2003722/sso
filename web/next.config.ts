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
  async redirects() {
    return [
      {
        source: '/auth/reset-password',
        destination: '/reset-password',
        permanent: false,
      },
    ];
  },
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
        source: '/apple-app-site-association',
        destination: `${BACKEND_ORIGIN}/apple-app-site-association`,
      },
      {
        source: '/:filename([a-zA-Z0-9_-]+\\.txt)',
        destination: `${BACKEND_ORIGIN}/:filename`,
      },
      {
        source: '/health',
        destination: `${BACKEND_ORIGIN}/health`,
      },
    ];
  },
  async headers() {
    return [
      // 先为全站默认写入 no-store 与安全响应头；随后对 /_next/static/:path* 覆写为长缓存，避免被通配规则覆盖
      {
        source: '/(.*)',
        headers: [
          { key: 'Cache-Control', value: 'no-store, must-revalidate' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-XSS-Protection', value: '1; mode=block' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
        ],
      },
      // 哈希静态资源：强缓存（放在通配规则之后确保最终生效值为 immutable）
      {
        source: '/_next/static/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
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
