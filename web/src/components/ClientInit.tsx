'use client';

import { useEffect } from 'react';
import { setupFetchInterceptor } from '@/lib/fetch-interceptor';
import { applyThemeMode, getThemeMode } from '@/lib/theme';
import { registerOfflineIcons } from '@/lib/icons-bundle';

// 模块加载即注册离线图标子集，确保首帧与无外网/内网代理环境下图标零闪烁立即可用
registerOfflineIcons();

type ScaleTouchEvent = TouchEvent & { scale?: number };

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

    // 移动端极致锁死防缩放：拦截 iOS Safari 双指捏合与非交互区域极速双击放大
    let lastTouchEnd = 0;
    const preventGesture = (e: Event) => {
      e.preventDefault();
    };
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    };
    const onTouchMove = (e: ScaleTouchEvent) => {
      if (e.touches.length > 1 || (typeof e.scale === 'number' && e.scale !== 1)) {
        e.preventDefault();
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      const now = Date.now();
      if (e.touches.length === 0 && now - lastTouchEnd <= 300) {
        const target = e.target;
        const isInteractive =
          target instanceof Element &&
          Boolean(target.closest('input, textarea, select, button, a, label, [role="button"], [role="tab"], [role="switch"]'));
        if (!isInteractive) {
          e.preventDefault();
        }
      }
      lastTouchEnd = now;
    };

    mq.addEventListener('change', onSystemThemeChange);
    window.addEventListener('storage', onStorageChange);
    document.addEventListener('gesturestart', preventGesture, { passive: false });
    document.addEventListener('gesturechange', preventGesture, { passive: false });
    document.addEventListener('gestureend', preventGesture, { passive: false });
    document.addEventListener('touchstart', onTouchStart, { passive: false });
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('touchend', onTouchEnd, { passive: false });

    return () => {
      mq.removeEventListener('change', onSystemThemeChange);
      window.removeEventListener('storage', onStorageChange);
      document.removeEventListener('gesturestart', preventGesture);
      document.removeEventListener('gesturechange', preventGesture);
      document.removeEventListener('gestureend', preventGesture);
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', onTouchEnd);
    };
  }, []);

  return null;
}
