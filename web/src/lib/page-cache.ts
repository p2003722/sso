'use client';

const MAX_CACHE_ENTRIES = 40;
const store = new Map<string, unknown>();

function buildKey(userId: string, key: string): string {
  return `${userId}::${key}`;
}

/**
 * 按 user.id 严格隔离的轻量内存页面缓存（SWR 静默刷新）：
 * - 未拿到明确 userId 时不读写缓存，防止多账号切换串数据
 */
export function readPageCache<T>(userId: string | undefined, key: string): T | null {
  if (!userId) return null;
  const fullKey = buildKey(userId, key);
  if (!store.has(fullKey)) return null;
  const value = store.get(fullKey) as T;
  // 刷新 LRU 顺序
  store.delete(fullKey);
  store.set(fullKey, value);
  return value;
}

export function writePageCache<T>(userId: string | undefined, key: string, data: T): void {
  if (!userId) return;
  const fullKey = buildKey(userId, key);
  if (store.has(fullKey)) {
    store.delete(fullKey);
  } else if (store.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = store.keys().next().value;
    if (oldestKey !== undefined) {
      store.delete(oldestKey);
    }
  }
  store.set(fullKey, data);
}

export function invalidatePageCache(userId: string | undefined, key: string): void {
  if (!userId) return;
  store.delete(buildKey(userId, key));
}

export function clearPageCache(): void {
  store.clear();
}
