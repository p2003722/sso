'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { usePathname } from 'next/navigation';

export interface AuthCardAccountChip {
  label: string;
  avatarUrl?: string;
  name?: string;
  onClick?: () => void;
}

export interface AuthCardHeaderOverride {
  title?: string;
  subtitle?: string;
  accountChip?: AuthCardAccountChip | null;
}

interface AuthCardContextValue {
  busy: boolean;
  setBusy: (next: boolean) => void;
  headerOverride: AuthCardHeaderOverride | null;
  setHeaderOverride: (next: AuthCardHeaderOverride | null) => void;
}

const AuthCardContext = createContext<AuthCardContextValue>({
  busy: false,
  setBusy: () => {},
  headerOverride: null,
  setHeaderOverride: () => {},
});

/**
 * 认证卡片共享状态：联动顶部 4px 蓝进度条、半透明白幕及左栏动态标题/账号切换药丸。
 * 路由切换时自动重置，避免残留上一步状态。
 */
export function AuthCardProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname() || '/login';
  const [busy, setBusyState] = useState(false);
  const [headerOverride, setHeaderOverrideState] = useState<AuthCardHeaderOverride | null>(null);

  const setBusy = useCallback((next: boolean) => {
    setBusyState(next);
  }, []);

  const setHeaderOverride = useCallback((next: AuthCardHeaderOverride | null) => {
    setHeaderOverrideState(next);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setBusyState(false);
      setHeaderOverrideState(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  const value = useMemo(
    () => ({ busy, setBusy, headerOverride, setHeaderOverride }),
    [busy, setBusy, headerOverride, setHeaderOverride],
  );

  return <AuthCardContext.Provider value={value}>{children}</AuthCardContext.Provider>;
}

export function useAuthCard() {
  return useContext(AuthCardContext);
}

/**
 * 保底过渡时长助手：即使本地接口 10ms 返回，也让顶部 4px 渐变蓝流光条完整扫过约 2 秒再切屏。
 */
export async function waitMinTransition<T>(promise: Promise<T>, minMs = 2000): Promise<T> {
  const start = Date.now();
  try {
    const result = await promise;
    const remain = minMs - (Date.now() - start);
    if (remain > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, remain));
    }
    return result;
  } catch (err) {
    const remain = minMs - (Date.now() - start);
    if (remain > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, remain));
    }
    throw err;
  }
}

/**
 * 简单延时（用于纯前端分步切换时播放清晰顶部流光与退场/飞入节奏）。
 */
export function delayMs(ms = 1800): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}
