import type { Metadata, Viewport } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import { AuthProvider } from '@/contexts/AuthContext';
import { BrandingProvider } from '@/contexts/BrandingContext';
import ThemeScript from '@/components/ui/ThemeScript';
import ClientInit from '@/components/ClientInit';
import PullToRefresh from '@/components/ui/PullToRefresh';
import { AppTooltipProvider } from '@/components/ui/Tooltip';
import { fetchServerBranding } from '@/lib/brand';
import './globals.css';

// 强制按请求读取服务端最新品牌设置，确保后台修改后刷新即热生效、零构建、零闪烁
export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const branding = await fetchServerBranding();
  return {
    title: branding.site_title,
    description: branding.site_description,
    icons: { icon: branding.favicon_url || '/favicon.svg' },
  };
}

// 移动端自适应视口（保留用户无障碍双指缩放能力，配合输入框 16px 防止 iOS 聚焦自动放大）
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  colorScheme: 'light dark',
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const initialBranding = await fetchServerBranding();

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
        <BrandingProvider initialBranding={initialBranding}>
          <AppTooltipProvider>
            <AuthProvider>{children}</AuthProvider>
          </AppTooltipProvider>
        </BrandingProvider>
      </body>
    </html>
  );
}
