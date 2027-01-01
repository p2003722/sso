'use client';

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import type { User, AccountSlot } from '@/types';
import { devError } from '@/lib/utils';
import { clearPageCache } from '@/lib/page-cache';
import { clearPrefetchPool, setPrefetchUserId } from '@/lib/prefetch-pool';
import '@/lib/fetch-interceptor';

const ACCOUNT_SYNC_STORAGE_KEY = 'sso_active_account_sync';
const PUBLIC_AUTH_PATH_PREFIXES = [
  '/setup',
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/2fa',
  '/social-bind',
  '/social-login',
  '/recover-account',
  '/auth/relay',
  '/auth/callback',
  '/passkey-prompt',
  '/device',
];

function isPublicAuthPath(pathname: string, search = ''): boolean {
  if (pathname === '/') return true;
  if (pathname === '/consent') {
    const params = new URLSearchParams(search);
    if (params.has('consent_token') || params.get('from') === 'miniapp') {
      return true;
    }
  }
  return PUBLIC_AUTH_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function broadcastAccountSync(userId: string | null) {
  try {
    window.localStorage.setItem(
      ACCOUNT_SYNC_STORAGE_KEY,
      JSON.stringify({ userId, ts: Date.now() }),
    );
  } catch {
    // 忽略无痕模式或存储受限环境
  }
}

interface LogoutAccountResult {
  remainingCount: number;
  switchedToUserId?: string;
}

interface AuthContextValue {
  user: User | null;
  accounts: AccountSlot[];
  maxAccounts: number;
  switchingAccount: boolean;
  loading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  refreshUser: () => Promise<User | null>;
  refreshAccounts: () => Promise<AccountSlot[]>;
  switchAccount: (userId: string) => Promise<void>;
  logoutAccount: (userId?: string) => Promise<LogoutAccountResult>;
  logoutAllAccounts: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [accounts, setAccounts] = useState<AccountSlot[]>([]);
  const [maxAccounts, setMaxAccounts] = useState(5);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [loading, setLoading] = useState(true);
  const lastUserIdRef = useRef<string | null>(null);
  const redirectingLoginRef = useRef(false);

  const refreshAccounts = useCallback(async (): Promise<AccountSlot[]> => {
    try {
      const res = await fetch('/api/auth/accounts', { credentials: 'include' });
      if (!res.ok) return [];
      const data = (await res.json()) as {
        accounts?: AccountSlot[];
        max_accounts?: number;
      };
      const list = Array.isArray(data.accounts) ? data.accounts : [];
      setAccounts(list);
      if (typeof data.max_accounts === 'number' && data.max_accounts > 0) {
        setMaxAccounts(data.max_accounts);
      }
      return list;
    } catch (err) {
      devError('获取多账号槽位列表失败:', err);
      return [];
    }
  }, []);

  const redirectToLoginOnce = useCallback(() => {
    if (typeof window === 'undefined' || redirectingLoginRef.current) return;
    const path = window.location.pathname;
    const search = window.location.search;
    if (isPublicAuthPath(path, search)) return;
    redirectingLoginRef.current = true;
    clearPageCache();
    clearPrefetchPool();
    setPrefetchUserId(null);
    setUser(null);
    lastUserIdRef.current = null;
    window.location.replace(`/login?redirect=${encodeURIComponent(path + search)}`);
  }, []);

  const fetchUser = useCallback(async (opts?: { silent?: boolean; fromStorage?: boolean }): Promise<User | null> => {
    const isSilent = Boolean(opts?.silent);
    const fromStorage = Boolean(opts?.fromStorage);
    try {
      if (!isSilent) {
        setLoading(true);
      }
      const [meRes] = await Promise.all([
        fetch('/api/auth/me', { credentials: 'include' }),
        refreshAccounts(),
      ]);
      if (meRes.ok) {
        const data = (await meRes.json()) as User;
        const prevId = lastUserIdRef.current;
        const nextId = data?.id || null;
        lastUserIdRef.current = nextId;
        setPrefetchUserId(nextId);
        setUser(data);
        redirectingLoginRef.current = false;
        // 真实登录/注册/2FA 仅调用 refreshUser，此处探测到身份变更时自动广播同步至其他标签页
        if (!fromStorage && prevId !== nextId && nextId) {
          broadcastAccountSync(nextId);
        }
        return data;
      }
      if (meRes.status === 401 || meRes.status === 403 || !isSilent) {
        lastUserIdRef.current = null;
        setPrefetchUserId(null);
        setUser(null);
      }
      return null;
    } catch (err) {
      devError('获取用户信息失败:', err);
      if (!isSilent) {
        lastUserIdRef.current = null;
        setUser(null);
      }
      return null;
    } finally {
      if (!isSilent) {
        setLoading(false);
      }
    }
  }, [refreshAccounts]);

  const refreshUserSilent = useCallback(async (): Promise<User | null> => {
    return fetchUser({ silent: true });
  }, [fetchUser]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchUser();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchUser]);

  // 全局单飞监听 401 会话过期事件
  useEffect(() => {
    const onSessionExpired = () => {
      void refreshAccounts();
      redirectToLoginOnce();
    };
    window.addEventListener('sso:session-expired', onSessionExpired);
    return () => window.removeEventListener('sso:session-expired', onSessionExpired);
  }, [redirectToLoginOnce, refreshAccounts]);

  // 跨标签页同步活跃账号切换 / 退出事件，同时清理旧账号页面与预取缓存
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== ACCOUNT_SYNC_STORAGE_KEY) return;
      clearPageCache();
      clearPrefetchPool();
      void fetchUser({ silent: true, fromStorage: true });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [fetchUser]);

  // 轮询当前会话状态：仅在明确未认证/禁用时登出，忽略 5xx/429 等临时波动
  const currentUserId = user?.id;
  useEffect(() => {
    if (!currentUserId) return;

    const checkSession = async () => {
      try {
        const res = await fetch('/api/auth/me', { credentials: 'include' });
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            void refreshAccounts();
            redirectToLoginOnce();
          }
          return;
        }
        const data = (await res.json()) as User;
        if (!data || data.is_active === false || data.status === 'disabled') {
          void refreshAccounts();
          redirectToLoginOnce();
          return;
        }
        if (data.id && data.id !== currentUserId) {
          clearPageCache();
          clearPrefetchPool();
          lastUserIdRef.current = data.id;
          setPrefetchUserId(data.id);
          setUser(data);
          void refreshAccounts();
        }
      } catch (err) {
        devError('会话轮询失败:', err);
      }
    };

    let intervalId: ReturnType<typeof setInterval> | null = null;

    const startPolling = () => {
      if (intervalId) return;
      void checkSession();
      intervalId = setInterval(() => void checkSession(), 60000);
    };

    const stopPolling = () => {
      if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        startPolling();
      }
    };

    startPolling();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [currentUserId, refreshAccounts, redirectToLoginOnce]);

  const switchAccount = useCallback(
    async (userId: string) => {
      if (!userId) return;
      setSwitchingAccount(true);
      try {
        const res = await fetch('/api/auth/accounts/switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ user_id: userId }),
        });
        const data = (await res.json()) as {
          error?: string;
          user?: User;
          accounts?: AccountSlot[];
        };
        if (!res.ok) {
          await refreshAccounts();
          throw new Error(data.error || '切换账号失败，请重试');
        }
        if (Array.isArray(data.accounts)) {
          setAccounts(data.accounts);
        }
        clearPageCache();
        clearPrefetchPool();
        if (data.user) {
          lastUserIdRef.current = data.user.id || null;
          setPrefetchUserId(data.user.id || null);
          setUser(data.user);
          broadcastAccountSync(data.user.id);
        } else {
          const nextUser = await fetchUser({ silent: true, fromStorage: true });
          broadcastAccountSync(nextUser?.id ?? null);
        }
      } finally {
        setSwitchingAccount(false);
      }
    },
    [fetchUser, refreshAccounts],
  );

  const logoutAccount = useCallback(
    async (userId?: string): Promise<LogoutAccountResult> => {
      const res = await fetch('/api/auth/accounts/logout-one', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(userId ? { user_id: userId } : {}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        switched_to_user_id?: string;
        active_user_id?: string;
        accounts?: AccountSlot[];
      };

      if (!res.ok) {
        throw new Error(data.error || '退出账号失败，请重试');
      }

      const remaining = Array.isArray(data.accounts) ? data.accounts : [];
      setAccounts(remaining);

      if (data.switched_to_user_id) {
        clearPageCache();
        clearPrefetchPool();
        const nextUser = await fetchUser({ silent: true, fromStorage: true });
        broadcastAccountSync(nextUser?.id ?? data.switched_to_user_id);
        return {
          remainingCount: remaining.length,
          switchedToUserId: data.switched_to_user_id,
        };
      }

      if (!data.active_user_id || remaining.length === 0) {
        clearPageCache();
        clearPrefetchPool();
        lastUserIdRef.current = null;
        setPrefetchUserId(null);
        setUser(null);
        setAccounts([]);
        broadcastAccountSync(null);
        return { remainingCount: 0 };
      }

      if (!userId || user?.id === userId) {
        clearPageCache();
        clearPrefetchPool();
        const nextUser = await fetchUser({ silent: true, fromStorage: true });
        broadcastAccountSync(nextUser?.id ?? null);
      }
      return { remainingCount: remaining.length };
    },
    [fetchUser, user?.id],
  );

  const logoutAllAccounts = useCallback(async () => {
    try {
      await fetch('/api/auth/accounts/logout-all', {
        method: 'POST',
        credentials: 'include',
      });
    } finally {
      clearPageCache();
      clearPrefetchPool();
      lastUserIdRef.current = null;
      setPrefetchUserId(null);
      setUser(null);
      setAccounts([]);
      broadcastAccountSync(null);
    }
  }, []);

  const logout = useCallback(async () => {
    await logoutAccount();
  }, [logoutAccount]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      accounts,
      maxAccounts,
      switchingAccount,
      loading,
      isAuthenticated: !!user,
      isAdmin: user?.role === 'admin',
      refreshUser: refreshUserSilent,
      refreshAccounts,
      switchAccount,
      logoutAccount,
      logoutAllAccounts,
      logout,
    }),
    [
      user,
      accounts,
      maxAccounts,
      switchingAccount,
      loading,
      refreshUserSilent,
      refreshAccounts,
      switchAccount,
      logoutAccount,
      logoutAllAccounts,
      logout,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuthContext(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuthContext must be used within an AuthProvider');
  }
  return ctx;
}
