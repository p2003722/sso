import type { NextConfig } from 'next';

// 允许外部环境通过 NEXT_ALLOWED_DEV_ORIGINS 注入开发态跨域来源
const ALLOWED_DEV_ORIGINS = (process.env.NEXT_ALLOWED_DEV_ORIGINS || '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

const isDev = process.env.NODE_ENV === 'development';
const enableHSTS = process.env.NODE_ENV === 'production' && process.env.DISABLE_HSTS !== 'true';
const scriptEvalDirective = isDev ? " 'unsafe-eval'" : '';

const nextConfig: NextConfig = {
  experimental: {
    proxyClientMaxBodySize: '20mb',
  },
  ...(isDev && ALLOWED_DEV_ORIGINS.length > 0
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
          {
            key: 'Content-Security-Policy',
            value:
              `default-src 'self'; script-src 'self' 'unsafe-inline'${scriptEvalDirective} https://challenges.cloudflare.com https://res.wx.qq.com https://lf-package-cn.feishucdn.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https://challenges.cloudflare.com https://api.iconify.design https://api.simplesvg.com https://api.unisvg.com; frame-src 'self' https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https: http:;`,
          },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          ...(enableHSTS
            ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]
            : []),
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
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          {
            key: 'Content-Security-Policy',
            value:
              `default-src 'self'; script-src 'self' 'unsafe-inline'${scriptEvalDirective}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; frame-ancestors 'self'; base-uri 'self';`,
          },
        ],
      },
    ];
  },
};

export default nextConfig;
