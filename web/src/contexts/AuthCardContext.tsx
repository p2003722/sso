'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { usePathname, useRouter } from 'next/navigation';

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

export type AuthTransitionDirection = 'forward' | 'backward';

interface AuthCardContextValue {
  busy: boolean;
  setBusy: (next: boolean) => void;
  claimNavigationBusy: () => void;
  headerOverride: AuthCardHeaderOverride | null;
  setHeaderOverride: (next: AuthCardHeaderOverride | null) => void;
  transitionDir: AuthTransitionDirection;
  routeExiting: boolean;
  hasNavigated: boolean;
  navigateWithTransition: (
    href: string,
    dir?: AuthTransitionDirection,
    minMs?: number,
  ) => Promise<void>;
}

const AuthCardContext = createContext<AuthCardContextValue>({
  busy: false,
  setBusy: () => {},
  claimNavigationBusy: () => {},
  headerOverride: null,
  setHeaderOverride: () => {},
  transitionDir: 'forward',
  routeExiting: false,
  hasNavigated: false,
  navigateWithTransition: async () => {},
});

/**
 * 简单延时（用于进度条与退场/飞入节奏）。
 */
export function delayMs(ms = 1800): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * 保底过渡时长助手：即使本地接口 10ms 返回，也让顶部 4px Google 双层进度条流畅运行约 2 秒。
 */
export async function waitMinTransition<T>(promise: Promise<T>, minMs = 2000): Promise<T> {
  const start = Date.now();
  try {
    const result = await promise;
    const remain = minMs - (Date.now() - start);
    if (remain > 0) {
      await delayMs(remain);
    }
    return result;
  } catch (err) {
    const remain = minMs - (Date.now() - start);
    if (remain > 0) {
      await delayMs(remain);
    }
    throw err;
  }
}

/**
 * 认证卡片共享状态：
 * - 联动顶部 4px Google 原版双层蓝进度条与半透明白幕
 * - 管理左栏动态标题、副标题与账号切换药丸
 * - 提供带进度条 + 退场/飞入动画的跨认证路由跳转 navigateWithTransition
 */
export function AuthCardProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname() || '/login';
  const router = useRouter();
  const [busy, setBusyState] = useState(false);
  const [headerOverride, setHeaderOverrideState] = useState<AuthCardHeaderOverride | null>(null);
  const [transitionDir, setTransitionDir] = useState<AuthTransitionDirection>('forward');
  const [routeExiting, setRouteExiting] = useState(false);
  const [hasNavigated, setHasNavigated] = useState(false);
  const navigatingRef = useRef(false);
  const busyTokenRef = useRef(0);
  const headerTokenRef = useRef(0);
  const navBusyTokenRef = useRef<number | null>(null);
  const navHeaderTokenRef = useRef<number | null>(null);

  const setBusy = useCallback((next: boolean) => {
    busyTokenRef.current += 1;
    setBusyState(next);
  }, []);

  // 仅更新 ref 令牌，供目标页在挂载首帧无缝接管跨页进度条而不触发同步 setState
  const claimNavigationBusy = useCallback(() => {
    busyTokenRef.current += 1;
  }, []);

  const setHeaderOverride = useCallback((next: AuthCardHeaderOverride | null) => {
    headerTokenRef.current += 1;
    setHeaderOverrideState(next);
  }, []);

  const navigateWithTransition = useCallback(
    async (href: string, dir: AuthTransitionDirection = 'forward', minMs = 1200) => {
      if (navigatingRef.current) return;
      const targetPath = href.split('?')[0].split('#')[0] || '/';
      if (targetPath === pathname && !href.includes('?')) return;

      navigatingRef.current = true;
      try {
        router.prefetch(href);
        busyTokenRef.current += 1;
        navBusyTokenRef.current = busyTokenRef.current;
        navHeaderTokenRef.current = headerTokenRef.current;
        setBusyState(true);
        await delayMs(minMs);
        // 保持 busy=true（白幕与进度条不中断），旧双栏在白幕下顺滑退场后再切路由
        setTransitionDir(dir);
        setHasNavigated(true);
        setRouteExiting(true);
        await delayMs(180);
        router.push(href);
      } catch {
        busyTokenRef.current += 1;
        navBusyTokenRef.current = null;
        navHeaderTokenRef.current = null;
        setBusyState(false);
        setRouteExiting(false);
        navigatingRef.current = false;
        router.push(href);
      }
    },
    [pathname, router],
  );

  // 路由切换完成后重置忙态与退场状态（若新路由已接管进度条或自行设置标题覆写则保留）
  useEffect(() => {
    navigatingRef.current = false;
    const expectedBusyToken =
      navBusyTokenRef.current !== null ? navBusyTokenRef.current : busyTokenRef.current;
    const expectedHeaderToken =
      navHeaderTokenRef.current !== null ? navHeaderTokenRef.current : headerTokenRef.current;
    navBusyTokenRef.current = null;
    navHeaderTokenRef.current = null;
    const timer = window.setTimeout(() => {
      if (busyTokenRef.current === expectedBusyToken) {
        setBusyState(false);
      }
      if (headerTokenRef.current === expectedHeaderToken) {
        setHeaderOverrideState(null);
      }
      setRouteExiting(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  const value = useMemo(
    () => ({
      busy,
      setBusy,
      claimNavigationBusy,
      headerOverride,
      setHeaderOverride,
      transitionDir,
      routeExiting,
      hasNavigated,
      navigateWithTransition,
    }),
    [
      busy,
      setBusy,
      claimNavigationBusy,
      headerOverride,
      setHeaderOverride,
      transitionDir,
      routeExiting,
      hasNavigated,
      navigateWithTransition,
    ],
  );

  return <AuthCardContext.Provider value={value}>{children}</AuthCardContext.Provider>;
}

export function useAuthCard() {
  return useContext(AuthCardContext);
}

export interface AuthTransitionLinkProps {
  href: string;
  direction?: AuthTransitionDirection;
  minMs?: number;
  className?: string;
  children: ReactNode;
  onClick?: () => void;
}

/**
 * 认证卡片内跨页导航链接：左键触发顶部进度条 + 退场/飞入动画，
 * 按住 Ctrl / Meta / Shift 或中键时保持浏览器原生新标签页打开行为。
 */
export function AuthTransitionLink({
  href,
  direction = 'forward',
  minMs = 1200,
  className,
  children,
  onClick,
}: AuthTransitionLinkProps) {
  const { navigateWithTransition } = useAuthCard();

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    e.preventDefault();
    onClick?.();
    void navigateWithTransition(href, direction, minMs);
  };

  return (
    <a href={href} onClick={handleClick} className={className}>
      {children}
    </a>
  );
}
