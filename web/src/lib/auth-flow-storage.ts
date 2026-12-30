/**
 * 认证中间流临时凭证（temp_token / user_id）sessionStorage 存取工具：
 * 避免敏感凭证长期滞留于浏览器地址栏、历史记录或 Referer 头，并支持页内刷新兜底恢复。
 */

export interface AuthTempFlowPayload {
  user_id?: string;
  temp_token: string;
  username?: string;
  redirect?: string;
  add_account?: string;
  saved_at: number;
}

const FLOW_TTL_MS = 15 * 60 * 1000;

export function saveAuthTempFlow(key: string, payload: Omit<AuthTempFlowPayload, 'saved_at'>): void {
  if (typeof window === 'undefined' || !payload.temp_token) return;
  try {
    const entry: AuthTempFlowPayload = { ...payload, saved_at: Date.now() };
    window.sessionStorage.setItem(key, JSON.stringify(entry));
  } catch {
    // 忽略受限隐私模式存储异常
  }
}

export function loadAuthTempFlow(key: string): AuthTempFlowPayload | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthTempFlowPayload>;
    if (!parsed || typeof parsed.temp_token !== 'string' || !parsed.temp_token) {
      window.sessionStorage.removeItem(key);
      return null;
    }
    if (typeof parsed.saved_at === 'number' && Date.now() - parsed.saved_at > FLOW_TTL_MS) {
      window.sessionStorage.removeItem(key);
      return null;
    }
    return parsed as AuthTempFlowPayload;
  } catch {
    return null;
  }
}

export function clearAuthTempFlow(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/**
 * 抹除当前浏览器地址栏中的敏感 query 参数（如 temp_token），保留 redirect/add_account 等安全参数。
 */
export function stripSensitiveQueryParams(keysToStrip: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const k of keysToStrip) {
      if (url.searchParams.has(k)) {
        url.searchParams.delete(k);
        changed = true;
      }
    }
    if (changed) {
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    }
  } catch {
    // ignore
  }
}

export const AUTH_FLOW_KEYS = {
  TWO_FACTOR: 'sso_2fa_flow',
  TWO_FACTOR_SETUP: 'sso_2fa_setup_flow',
  SOCIAL_BIND: 'sso_social_bind_flow',
  RECOVER_ACCOUNT: 'sso_recover_flow',
} as const;
