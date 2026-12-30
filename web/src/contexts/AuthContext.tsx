'use client';

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  type ReactNode,
} from 'react';
import type { User, AccountSlot, LoginRequest, RegisterRequest } from '@/types';
import { devError } from '@/lib/utils';
import { clearPageCache } from '@/lib/page-cache';
import { clearPrefetchPool, setPrefetchUserId } from '@/lib/prefetch-pool';
import '@/lib/fetch-interceptor';

const ACCOUNT_SYNC_STORAGE_KEY = 'sso_active_account_sync';
const PUBLIC_AUTH_PATH_PREFIXES = [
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
];

function isPublicAuthPath(pathname: string): boolean {
  if (pathname === '/') return true;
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
  error: string | null;
  login: (data: LoginRequest) => Promise<{ requires_2fa?: boolean; user_id?: string }>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<User | null>;
  refreshAccounts: () => Promise<AccountSlot[]>;
  switchAccount: (userId: string) => Promise<void>;
  logoutAccount: (userId?: string) => Promise<LogoutAccountResult>;
  logoutAllAccounts: () => Promise<void>;
  register: (data: RegisterRequest) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [accounts, setAccounts] = useState<AccountSlot[]>([]);
  const [maxAccounts, setMaxAccounts] = useState(5);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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

  const fetchUser = useCallback(async (opts?: { silent?: boolean }): Promise<User | null> => {
    const isSilent = Boolean(opts?.silent);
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
        setPrefetchUserId(data?.id || null);
        setUser(data);
        setError(null);
        return data;
      }
      if (meRes.status === 401 || meRes.status === 403 || !isSilent) {
        setPrefetchUserId(null);
        setUser(null);
      }
      return null;
    } catch (err) {
      devError('获取用户信息失败:', err);
      if (!isSilent) {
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

  // 跨标签页同步活跃账号切换 / 退出事件，同时清理旧账号页面与预取缓存
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== ACCOUNT_SYNC_STORAGE_KEY) return;
      clearPageCache();
      clearPrefetchPool();
      void fetchUser({ silent: true });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [fetchUser]);

  // 轮询当前会话状态：仅在明确未认证/禁用时登出，忽略 5xx/429 等临时波动
  useEffect(() => {
    if (!user) return;

    const redirectToLogin = () => {
      if (typeof window === 'undefined') return;
      const path = window.location.pathname;
      if (!isPublicAuthPath(path)) {
        window.location.href = `/login?redirect=${encodeURIComponent(path + window.location.search)}`;
      }
    };

    const checkSession = async () => {
      try {
        const res = await fetch('/api/auth/me', { credentials: 'include' });
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            clearPageCache();
            clearPrefetchPool();
            setPrefetchUserId(null);
            setUser(null);
            void refreshAccounts();
            redirectToLogin();
          }
          return;
        }
        const data = (await res.json()) as User;
        if (!data || data.is_active === false || data.status === 'disabled') {
          clearPageCache();
          clearPrefetchPool();
          setPrefetchUserId(null);
          setUser(null);
          void refreshAccounts();
          redirectToLogin();
          return;
        }
        if (data.id && data.id !== user.id) {
          clearPageCache();
          clearPrefetchPool();
          setPrefetchUserId(data.id);
          setUser(data);
          void refreshAccounts();
        }
      } catch (err) {
        devError('会话轮询失败:', err);
        // 忽略短暂网络波动，避免误登出
      }
    };

    let intervalId: ReturnType<typeof setInterval> | null = null;

    const startPolling = () => {
      if (intervalId) return;
      void checkSession();
      intervalId = setInterval(() => void checkSession(), 10000);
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
  }, [user, refreshAccounts]);

  const login = useCallback(
    async (data: LoginRequest): Promise<{ requires_2fa?: boolean; user_id?: string }> => {
      setError(null);
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(data),
      });
      const resData = await res.json();

      if (!res.ok) {
        const message = resData.error || resData.message || '登录失败';
        setError(message);
        throw new Error(message);
      }

      if (resData.requires_2fa) {
        return { requires_2fa: true, user_id: resData.user_id };
      }

      const nextUser = await fetchUser();
      if (nextUser) {
        broadcastAccountSync(nextUser.id);
      }
      return {};
    },
    [fetchUser],
  );

  const register = useCallback(
    async (data: RegisterRequest) => {
      setError(null);
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(data),
      });
      const resData = await res.json();

      if (!res.ok) {
        const message = resData.error || resData.message || '注册失败';
        setError(message);
        throw new Error(message);
      }

      const nextUser = await fetchUser();
      if (nextUser) {
        broadcastAccountSync(nextUser.id);
      }
    },
    [fetchUser],
  );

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
          setPrefetchUserId(data.user.id || null);
          setUser(data.user);
          setError(null);
          broadcastAccountSync(data.user.id);
        } else {
          const nextUser = await fetchUser({ silent: true });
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
        const nextUser = await fetchUser({ silent: true });
        broadcastAccountSync(nextUser?.id ?? data.switched_to_user_id);
        return {
          remainingCount: remaining.length,
          switchedToUserId: data.switched_to_user_id,
        };
      }

      if (!data.active_user_id || remaining.length === 0) {
        clearPageCache();
        clearPrefetchPool();
        setPrefetchUserId(null);
        setUser(null);
        setAccounts([]);
        broadcastAccountSync(null);
        return { remainingCount: 0 };
      }

      if (!userId || user?.id === userId) {
        clearPageCache();
        clearPrefetchPool();
        const nextUser = await fetchUser({ silent: true });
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
      error,
      login,
      logout,
      refreshUser: refreshUserSilent,
      refreshAccounts,
      switchAccount,
      logoutAccount,
      logoutAllAccounts,
      register,
    }),
    [
      user,
      accounts,
      maxAccounts,
      switchingAccount,
      loading,
      error,
      login,
      logout,
      refreshUserSilent,
      refreshAccounts,
      switchAccount,
      logoutAccount,
      logoutAllAccounts,
      register,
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
