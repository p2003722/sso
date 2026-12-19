import type { Metadata, Viewport } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import { AuthProvider } from '@/contexts/AuthContext';
import ThemeScript from '@/components/ui/ThemeScript';
import ClientInit from '@/components/ClientInit';
import { AppTooltipProvider } from '@/components/ui/Tooltip';
import './globals.css';

export const metadata: Metadata = {
  title: '账号中心',
  description: '一个账号，尽享所有服务 - 安全便捷的个人账号中心',
  icons: { icon: process.env.NEXT_PUBLIC_FAVICON_URL || '/favicon.svg' },
};

// 允许用户无障碍双指缩放；输入框移动端已采用 16px 字号避免 iOS 聚焦自动放大
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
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
        <AppTooltipProvider>
          <AuthProvider>{children}</AuthProvider>
        </AppTooltipProvider>
      </body>
    </html>
  );
}
