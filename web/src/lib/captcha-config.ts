'use client';

import { useEffect, useState } from 'react';

export type TurnstileMode = 'off' | 'smart' | 'always';
export type TurnstileAppearance = 'interaction-only' | 'always';

export interface CaptchaConfig {
  enabled: boolean;
  mode: TurnstileMode;
  siteKey: string;
  appearance: TurnstileAppearance;
  loaded: boolean;
}

const DEFAULT_CONFIG: CaptchaConfig = {
  enabled: false,
  mode: 'off',
  siteKey: '',
  appearance: 'interaction-only',
  loaded: false,
};

let cachedConfig: CaptchaConfig | null = null;
let inflightPromise: Promise<CaptchaConfig> | null = null;

/**
 * 清除人机验证配置缓存（后台保存 Turnstile 配置后调用，让本地切换立即可见）。
 */
export function invalidateCaptchaConfigCache(): void {
  cachedConfig = null;
  inflightPromise = null;
}

async function fetchCaptchaConfig(): Promise<CaptchaConfig> {
  if (cachedConfig) return cachedConfig;
  if (inflightPromise) return inflightPromise;

  inflightPromise = fetch('/api/auth/captcha-config', { credentials: 'include' })
    .then(async (res) => {
      if (!res.ok) throw new Error('fetch captcha config failed');
      const data = (await res.json()) as {
        enabled?: boolean;
        mode?: string;
        site_key?: string;
        appearance?: string;
      };
      const mode: TurnstileMode =
        data.mode === 'always' || data.mode === 'smart' ? data.mode : 'off';
      const appearance: TurnstileAppearance =
        data.appearance === 'always' ? 'always' : 'interaction-only';
      const next: CaptchaConfig = {
        enabled: Boolean(data.enabled && data.site_key),
        mode,
        siteKey: (data.site_key || '').trim(),
        appearance,
        loaded: true,
      };
      cachedConfig = next;
      return next;
    })
    .catch(() => ({ ...DEFAULT_CONFIG, loaded: true }))
    .finally(() => {
      inflightPromise = null;
    });

  return inflightPromise;
}

/**
 * 拉取并缓存后端公开的 Cloudflare Turnstile 配置（绝不含 Secret Key）。
 */
export function useCaptchaConfig(): CaptchaConfig {
  const [config, setConfig] = useState<CaptchaConfig>(() => cachedConfig || DEFAULT_CONFIG);

  useEffect(() => {
    let active = true;
    fetchCaptchaConfig().then((next) => {
      if (active) setConfig(next);
    });
    return () => {
      active = false;
    };
  }, []);

  return config;
}
