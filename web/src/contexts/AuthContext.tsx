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
import type { User, LoginRequest, RegisterRequest } from '@/types';
import { devError } from '@/lib/utils';
import '@/lib/fetch-interceptor';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  error: string | null;
  login: (data: LoginRequest) => Promise<{ requires_2fa?: boolean; user_id?: string }>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<User | null>;
  register: (data: RegisterRequest) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchUser = useCallback(async (): Promise<User | null> => {
    try {
      setLoading(true);
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as User;
        setUser(data);
        setError(null);
        return data;
      } else {
        setUser(null);
        return null;
      }
    } catch (err) {
      devError('获取用户信息失败:', err);
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchUser();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchUser]);

  // Poll user session status with visibility-aware optimization
  useEffect(() => {
    if (!user) return;

    const checkSession = async () => {
      try {
        const res = await fetch('/api/auth/me', { credentials: 'include' });
        if (!res.ok) {
          setUser(null);
          if (typeof window !== 'undefined') {
            const path = window.location.pathname;
            if (!path.startsWith('/login') && !path.startsWith('/register') && !path.startsWith('/forgot-password') && !path.startsWith('/reset-password') && !path.startsWith('/auth/relay') && !path.startsWith('/passkey-prompt')) {
              window.location.href = `/login?redirect=${encodeURIComponent(path + window.location.search)}`;
            }
          }
        } else {
          const data = await res.json();
          if (!data || data.status === 'disabled') {
            setUser(null);
            if (typeof window !== 'undefined') {
              const path = window.location.pathname;
              if (!path.startsWith('/login') && !path.startsWith('/register') && !path.startsWith('/forgot-password') && !path.startsWith('/reset-password') && !path.startsWith('/auth/relay') && !path.startsWith('/passkey-prompt')) {
                window.location.href = `/login?redirect=${encodeURIComponent(path + window.location.search)}`;
              }
            }
          }
        }
      } catch (err) {
        devError('会话轮询失败:', err);
        // Ignore network errors to avoid false logout on transient connection drops
      }
    };

    let intervalId: ReturnType<typeof setInterval> | null = null;

    const startPolling = () => {
      if (intervalId) return;
      checkSession(); // 立即检查一次
      intervalId = setInterval(checkSession, 10000);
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
  }, [user]);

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

      await fetchUser();
      return {};
    },
    [fetchUser]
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

      await fetchUser();
    },
    [fetchUser]
  );

  const logout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
      });
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      isAuthenticated: !!user,
      isAdmin: user?.role === 'admin',
      error,
      login,
      logout,
      refreshUser: fetchUser,
      register,
    }),
    [user, loading, error, login, logout, fetchUser, register]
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
