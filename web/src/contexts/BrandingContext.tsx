'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { DEFAULT_BRANDING, type BrandingConfig } from '@/lib/brand';
import { setRuntimeWebTicket } from '@/lib/fetch-interceptor';

interface BrandingContextValue extends BrandingConfig {
  refreshBranding: () => Promise<BrandingConfig | null>;
}

const BrandingContext = createContext<BrandingContextValue>({
  ...DEFAULT_BRANDING,
  refreshBranding: async () => null,
});

export function BrandingProvider({
  initialBranding,
  children,
}: {
  initialBranding: BrandingConfig;
  children: ReactNode;
}) {
  // 在惰性初始化回调与 effect 中同步门户临时票据，避免在 render 顶层执行裸副作用
  const [branding, setBranding] = useState<BrandingConfig>(() => {
    if (typeof window !== 'undefined' && initialBranding.web_ticket) {
      setRuntimeWebTicket(initialBranding.web_ticket, initialBranding.web_ticket_expires_at);
    }
    return initialBranding;
  });

  useEffect(() => {
    if (initialBranding.web_ticket) {
      setRuntimeWebTicket(initialBranding.web_ticket, initialBranding.web_ticket_expires_at);
    }
  }, [initialBranding.web_ticket, initialBranding.web_ticket_expires_at]);

  const refreshBranding = useCallback(async (): Promise<BrandingConfig | null> => {
    try {
      const res = await fetch('/api/public/branding', { cache: 'no-store' });
      if (!res.ok) return null;
      const data = (await res.json()) as Partial<BrandingConfig>;
      if (data.web_ticket) {
        setRuntimeWebTicket(data.web_ticket, data.web_ticket_expires_at);
      }
      const next: BrandingConfig = {
        site_title: data.site_title || DEFAULT_BRANDING.site_title,
        site_description: data.site_description || DEFAULT_BRANDING.site_description,
        brand_name: data.brand_name || DEFAULT_BRANDING.brand_name,
        site_subtitle:
          typeof data.site_subtitle === 'string' ? data.site_subtitle : DEFAULT_BRANDING.site_subtitle,
        copyright_text: data.copyright_text || DEFAULT_BRANDING.copyright_text,
        logo_url: data.logo_url || DEFAULT_BRANDING.logo_url,
        favicon_url: data.favicon_url || DEFAULT_BRANDING.favicon_url,
        web_ticket: typeof data.web_ticket === 'string' ? data.web_ticket : undefined,
        web_ticket_expires_at:
          typeof data.web_ticket_expires_at === 'number' ? data.web_ticket_expires_at : undefined,
        needs_setup: typeof data.needs_setup === 'boolean' ? data.needs_setup : undefined,
      };
      setBranding(next);
      if (typeof document !== 'undefined') {
        document.title = next.site_title;
        if (next.favicon_url) {
          let link = document.querySelector("link[rel='icon']") as HTMLLinkElement | null;
          if (!link) {
            link = document.createElement('link');
            link.rel = 'icon';
            document.head.appendChild(link);
          }
          link.href = next.favicon_url;
        }
      }
      return next;
    } catch {
      return null;
    }
  }, []);

  return (
    <BrandingContext.Provider value={{ ...branding, refreshBranding }}>
      {children}
    </BrandingContext.Provider>
  );
}

export function useBranding(): BrandingContextValue {
  return useContext(BrandingContext);
}
