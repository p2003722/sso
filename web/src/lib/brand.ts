// 站点品牌元数据默认值与服务端 SSR 拉取辅助（优先取后端系统设置，其次环境变量，最后通用默认值）
export interface BrandingConfig {
  site_title: string;
  site_description: string;
  brand_name: string;
  site_subtitle: string;
  copyright_text: string;
  logo_url: string;
  favicon_url: string;
  web_ticket?: string;
  web_ticket_expires_at?: number;
  needs_setup?: boolean;
}

export const SITE_TITLE = process.env.NEXT_PUBLIC_SITE_TITLE || '账号中心';
export const SITE_DESCRIPTION =
  process.env.NEXT_PUBLIC_SITE_DESCRIPTION ||
  '一个账号，尽享所有服务 - 安全便捷的统一身份认证中心';
export const BRAND_NAME = process.env.NEXT_PUBLIC_BRAND_NAME || 'SSO 账号';
export const SITE_SUBTITLE = process.env.NEXT_PUBLIC_SITE_SUBTITLE ?? '统一身份认证中心';
export const COPYRIGHT_TEXT = process.env.NEXT_PUBLIC_COPYRIGHT || '© 2026 SSO Portal';

export const DEFAULT_BRANDING: BrandingConfig = {
  site_title: SITE_TITLE,
  site_description: SITE_DESCRIPTION,
  brand_name: BRAND_NAME,
  site_subtitle: SITE_SUBTITLE,
  copyright_text: COPYRIGHT_TEXT,
  logo_url: process.env.NEXT_PUBLIC_LOGO_URL || '/custom/logo.jpg',
  favicon_url: process.env.NEXT_PUBLIC_FAVICON_URL || '/custom/favicon.ico',
};

/**
 * 仅在 Next.js 服务端（SSR / generateMetadata）调用，直连本机 Go 后端拉取最新热更新品牌配置。
 * 超时或异常时静默回落至环境变量默认值，确保首屏零报错、零闪烁。
 */
export async function fetchServerBranding(): Promise<BrandingConfig> {
  const origin = (process.env.SSO_BACKEND_ORIGIN || 'http://127.0.0.1:8080').replace(/\/+$/, '');
  try {
    const res = await fetch(`${origin}/api/public/branding`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return DEFAULT_BRANDING;
    const data = (await res.json()) as Partial<BrandingConfig>;
    return {
      site_title: data.site_title || DEFAULT_BRANDING.site_title,
      site_description: data.site_description || DEFAULT_BRANDING.site_description,
      brand_name: data.brand_name || DEFAULT_BRANDING.brand_name,
      site_subtitle: typeof data.site_subtitle === 'string' ? data.site_subtitle : DEFAULT_BRANDING.site_subtitle,
      copyright_text: data.copyright_text || DEFAULT_BRANDING.copyright_text,
      logo_url: data.logo_url || DEFAULT_BRANDING.logo_url,
      favicon_url: data.favicon_url || DEFAULT_BRANDING.favicon_url,
      web_ticket: typeof data.web_ticket === 'string' ? data.web_ticket : undefined,
      web_ticket_expires_at: typeof data.web_ticket_expires_at === 'number' ? data.web_ticket_expires_at : undefined,
      needs_setup: typeof data.needs_setup === 'boolean' ? data.needs_setup : undefined,
    };
  } catch {
    return DEFAULT_BRANDING;
  }
}
