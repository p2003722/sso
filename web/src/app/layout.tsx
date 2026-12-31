import type { Metadata, Viewport } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import { AuthProvider } from '@/contexts/AuthContext';
import ThemeScript from '@/components/ui/ThemeScript';
import ClientInit from '@/components/ClientInit';
import PullToRefresh from '@/components/ui/PullToRefresh';
import { AppTooltipProvider } from '@/components/ui/Tooltip';
import './globals.css';

export const metadata: Metadata = {
  title: '账号中心',
  description: '一个账号，尽享所有服务 - 安全便捷的个人账号中心',
  icons: { icon: process.env.NEXT_PUBLIC_FAVICON_URL || '/favicon.svg' },
};

// 移动端强制锁定 1:1 视口禁止缩放（配合全局手势守卫与触屏 16px 输入兜底）
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  minimumScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
  colorScheme: 'light dark',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="zh-CN"
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <meta name="google" content="notranslate" />
        <ThemeScript />
      </head>
      <body>
        <ClientInit />
        <PullToRefresh />
        <AppTooltipProvider>
          <AuthProvider>{children}</AuthProvider>
        </AppTooltipProvider>
      </body>
    </html>
  );
}
