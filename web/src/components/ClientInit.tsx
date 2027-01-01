'use client';

import { useEffect } from 'react';
import { setupFetchInterceptor } from '@/lib/fetch-interceptor';
import { applyThemeMode, getThemeMode } from '@/lib/theme';
import { registerOfflineIcons } from '@/lib/icons-bundle';

// 模块加载即注册离线图标子集，确保首帧与无外网/内网代理环境下图标零闪烁立即可用
registerOfflineIcons();

export default function ClientInit() {
  useEffect(() => {
    setupFetchInterceptor();

    // 全局监听系统明暗主题切换及跨标签页主题变更（覆盖 /login、/consent 等独立页面）
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemThemeChange = () => {
      if (getThemeMode() === 'system') {
        applyThemeMode('system');
      }
    };
    const onStorageChange = (e: StorageEvent) => {
      if (e.key === 'sso_theme') {
        applyThemeMode(getThemeMode());
      }
    };

    mq.addEventListener('change', onSystemThemeChange);
    window.addEventListener('storage', onStorageChange);

    return () => {
      mq.removeEventListener('change', onSystemThemeChange);
      window.removeEventListener('storage', onStorageChange);
    };
  }, []);

  return null;
}
