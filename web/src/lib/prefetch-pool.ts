'use client';

import { writePageCache } from './page-cache';

const PREFETCH_TTL_MS = 6000;

interface PrefetchEntry {
  status: number;
  data: unknown;
  expiresAt: number;
  consumed: boolean;
  userId: string | null;
}

const pool = new Map<string, PrefetchEntry>();
const prefetchInFlight = new Map<string, number>();
let activeUserId: string | null = null;

/**
 * 同步当前活跃账号 ID；若账号发生变化立即清空预取池，防止多账号切换串数据。
 */
export function setPrefetchUserId(userId: string | null): void {
  const next = userId || null;
  if (activeUserId !== next) {
    activeUserId = next;
    pool.clear();
  }
}

function normalizeKey(url: string): string {
  if (url.startsWith('http://') || url.startsWith('https://')) {
    try {
      const parsed = new URL(url);
      return `${parsed.pathname}${parsed.search}`;
    } catch {
      return url;
    }
  }
  return url;
}

function cloneValue<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

export function storePrefetched(
  url: string,
  status: number,
  data: unknown,
  userId?: string | null,
): void {
  if (typeof window === 'undefined') return;
  const key = normalizeKey(url);
  pool.set(key, {
    status,
    data,
    expiresAt: Date.now() + PREFETCH_TTL_MS,
    consumed: false,
    userId: userId !== undefined ? userId : activeUserId,
  });
}

/**
 * 纯读取未过期的预取响应（供目标页面首帧 useState 同步水合，不销毁供 fetch 复用）
 */
export function peekPrefetched<T>(url: string, userId?: string | null): T | null {
  if (typeof window === 'undefined') return null;
  const key = normalizeKey(url);
  const entry = pool.get(key);
  if (!entry) return null;
  const expectedUser = userId !== undefined ? userId : activeUserId;
  if (entry.userId !== expectedUser || Date.now() > entry.expiresAt) {
    if (Date.now() > entry.expiresAt) {
      pool.delete(key);
    }
    return null;
  }
  return cloneValue(entry.data as T);
}

/**
 * 消费一次预取响应（供 fetch-interceptor 拦下目标页面挂载后的首次 GET 请求并 0ms 返回）
 */
export function consumePrefetched(url: string): { status: number; data: unknown } | null {
  if (typeof window === 'undefined') return null;
  const key = normalizeKey(url);
  // 预取自身发出的请求不消费旧缓存，杜绝自消费续期死循环
  if ((prefetchInFlight.get(key) || 0) > 0) {
    return null;
  }
  const entry = pool.get(key);
  if (!entry) return null;
  if (entry.userId !== activeUserId) {
    pool.delete(key);
    return null;
  }
  if (Date.now() > entry.expiresAt || entry.consumed) {
    if (Date.now() > entry.expiresAt) {
      pool.delete(key);
    }
    return null;
  }
  entry.consumed = true;
  // 留作当前同步渲染帧内的第二次 peek 安全读取，很快随过期清理
  return { status: entry.status, data: cloneValue(entry.data) };
}

export function clearPrefetchPool(): void {
  pool.clear();
}

export async function prefetchJson<T>(url: string, userId?: string | null): Promise<T | null> {
  if (typeof window === 'undefined') return null;
  const key = normalizeKey(url);
  const startUserId = userId !== undefined ? userId : activeUserId;
  prefetchInFlight.set(key, (prefetchInFlight.get(key) || 0) + 1);
  try {
    const res = await window.fetch(url, { credentials: 'include' });
    if (!res.ok) return null;
    const data = (await res.json()) as T;
    // 若预取在途期间活跃账号已切换，丢弃旧账号响应
    if (activeUserId !== startUserId) return null;
    storePrefetched(url, res.status, data, startUserId);
    return data;
  } catch {
    return null;
  } finally {
    const count = (prefetchInFlight.get(key) || 1) - 1;
    if (count <= 0) {
      prefetchInFlight.delete(key);
    } else {
      prefetchInFlight.set(key, count);
    }
  }
}

/**
 * 按目标控制台路由并发预拉取首屏所需的全部 GET 接口，并同步更新 page-cache。
 */
export async function prefetchConsoleRoute(
  href: string,
  ctx: { userId?: string; isAdmin?: boolean },
): Promise<void> {
  if (typeof window === 'undefined') return;
  let pathname = href;
  try {
    const parsed = new URL(href, window.location.origin);
    pathname = parsed.pathname;
  } catch {
    pathname = href.split('?')[0] || href;
  }

  const { userId, isAdmin } = ctx;

  if (pathname === '/home') {
    const [p, k] = await Promise.all([
      prefetchJson<Record<string, unknown>>('/api/user/profile', userId),
      prefetchJson<unknown[]>('/api/user/passkeys', userId),
    ]);
    if (p && userId) {
      writePageCache(userId, 'home', {
        profile: p,
        passkeys: Array.isArray(k) ? k : [],
      });
    }
    return;
  }

  if (pathname === '/profile') {
    const [p, idn, prov, k] = await Promise.all([
      prefetchJson<Record<string, unknown>>('/api/user/profile', userId),
      prefetchJson<{ identities?: unknown[] }>('/api/user/identities', userId),
      prefetchJson<{ providers?: string[] }>('/api/social/providers', userId),
      prefetchJson<unknown[]>('/api/user/passkeys', userId),
    ]);
    if (p && userId) {
      writePageCache(userId, 'profile', {
        displayName: String(p.display_name || ''),
        email: String(p.email || ''),
        phone: String(p.phone || ''),
        avatarUrl: String(p.avatar_url || ''),
        username: String(p.username || ''),
        createdAt: (p.created_at as string | null) || null,
        hasPassword: Boolean(p.has_password),
        hasTOTPSecret: Boolean(p.has_totp_secret),
        emailVerified: Boolean(p.email_verified),
        phoneVerified: Boolean(p.phone_verified),
        passkeys: Array.isArray(k) ? k : [],
        linkedIdentities: Array.isArray(idn?.identities) ? idn.identities : [],
        activeProviders: Array.isArray(prov?.providers) ? prov.providers : [],
      });
    }
    return;
  }

  if (pathname === '/security') {
    const [p, k, s, l] = await Promise.all([
      prefetchJson<Record<string, unknown>>('/api/user/profile', userId),
      prefetchJson<unknown[]>('/api/user/passkeys', userId),
      prefetchJson<{ sessions?: unknown[] }>('/api/user/sessions', userId),
      prefetchJson<{ logs?: unknown[]; total?: number }>('/api/user/logs?page=1&page_size=3', userId),
    ]);
    if (p && userId) {
      writePageCache(userId, 'security', {
        username: String(p.username || ''),
        email: String(p.email || ''),
        phone: String(p.phone || ''),
        hasPassword: Boolean(p.has_password),
        emailVerified: Boolean(p.email_verified),
        phoneVerified: Boolean(p.phone_verified),
        twoFactorEnabled: Boolean(p.two_factor_enabled),
        hasTOTPSecret: Boolean(p.has_totp_secret),
        twoFactorMode: (p.two_factor_mode as 'loose' | 'smart' | 'strict') || 'strict',
        is2FAForced: Boolean(p.is_2fa_forced),
        emailBoundAt: (p.email_bound_at as string | null) || null,
        phoneBoundAt: (p.phone_bound_at as string | null) || null,
        createdAt: (p.created_at as string | null) || null,
        passkeys: Array.isArray(k) ? k : [],
        sessionCount: Array.isArray(s?.sessions) ? s.sessions.length : 0,
        recentLogs: Array.isArray(l?.logs) ? l.logs : [],
        totalLogs: typeof l?.total === 'number' ? l.total : 0,
      });
    }
    return;
  }

  if (pathname === '/orders') {
    const status = await prefetchJson<{ enabled?: boolean; configured?: boolean }>(
      '/api/user/orders/status',
      userId,
    );
    if (status?.enabled && status?.configured) {
      await prefetchJson('/api/user/orders?page=1&page_size=10', userId);
    }
    return;
  }

  if (pathname === '/authorized-apps') {
    const [apps] = await Promise.all([
      prefetchJson<unknown[]>('/api/user/consents', userId),
      prefetchJson('/api/user/logs?page=1&page_size=4', userId),
    ]);
    if (Array.isArray(apps) && userId) {
      writePageCache(userId, 'authorized-apps', apps);
    }
    return;
  }

  if (pathname === '/sessions') {
    await Promise.all([
      prefetchJson('/api/user/sessions', userId),
      prefetchJson('/api/user/passkeys', userId),
      prefetchJson('/api/user/logs?page=1&page_size=4', userId),
    ]);
    return;
  }

  if (pathname === '/logs') {
    await prefetchJson('/api/user/logs?page=1&page_size=10', userId);
    return;
  }

  if (pathname === '/agent-delegations') {
    await Promise.all([
      prefetchJson('/api/user/agent-delegations', userId),
      prefetchJson('/api/user/logs?page=1&page_size=4', userId),
    ]);
    return;
  }

  if (!isAdmin) return;

  if (pathname === '/admin') {
    await Promise.all([
      prefetchJson('/api/admin/stats', userId),
      prefetchJson('/api/admin/logs?page=1&page_size=5', userId),
    ]);
    return;
  }

  if (pathname === '/admin/users') {
    await Promise.all([
      prefetchJson('/api/admin/users?page=1&page_size=10', userId),
      prefetchJson('/api/admin/logs?page=1&page_size=5', userId),
    ]);
    return;
  }

  if (pathname === '/admin/apps') {
    await prefetchJson('/api/admin/apps', userId);
    return;
  }

  if (pathname === '/admin/logs') {
    await prefetchJson('/api/admin/logs?page=1&page_size=20', userId);
    return;
  }

  if (pathname === '/admin/ai') {
    await Promise.all([
      prefetchJson('/api/admin/ai/report?window=24', userId),
      prefetchJson('/api/admin/system-settings', userId),
    ]);
    return;
  }

  if (pathname === '/admin/settings') {
    await Promise.all([
      prefetchJson('/api/admin/social-configs', userId),
      prefetchJson('/api/admin/system-settings', userId),
      prefetchJson('/api/admin/ip2region/status', userId),
    ]);
  }
}
