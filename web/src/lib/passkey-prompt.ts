import type { User } from '@/types';
import { validateRedirect } from './utils';

/** 跳过通行密钥推荐后的冷却天数。 */
export const PASSKEY_PROMPT_DISMISS_DAYS = 7;

const DISMISS_MS = PASSKEY_PROMPT_DISMISS_DAYS * 24 * 60 * 60 * 1000;
const STORAGE_PREFIX = 'sso_passkey_prompt_dismissed_';

export function getPasskeyDismissStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId}`;
}

/**
 * 检查当前浏览器是否支持创建 WebAuthn 通行密钥。
 */
export function isWebAuthnCreateSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'PublicKeyCredential' in window &&
    Boolean(navigator.credentials?.create)
  );
}

/**
 * 判断指定用户当前是否处于 7 天跳过推荐冷却期内。
 */
export function isPasskeyPromptDismissed(userId: string, now = Date.now()): boolean {
  if (!userId || typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(getPasskeyDismissStorageKey(userId));
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || ts <= 0) return false;
    return now - ts < DISMISS_MS;
  } catch {
    return false;
  }
}

/**
 * 记录用户点击「以后再说」的时间戳，7 天内不再重复推荐。
 */
export function dismissPasskeyPrompt(userId: string, now = Date.now()): void {
  if (!userId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getPasskeyDismissStorageKey(userId), String(now));
  } catch {
    // 忽略无痕模式或存储受限异常
  }
}

/**
 * 综合判断是否应在本次登录后推荐创建通行密钥。
 */
export function shouldPromptPasskeyEnroll(
  user: Pick<User, 'id' | 'has_passkey'> | null | undefined,
  opts?: { usedPasskey?: boolean; isAppFlow?: boolean; now?: number },
): boolean {
  if (opts?.usedPasskey || opts?.isAppFlow) return false;
  if (!user?.id) return false;
  if (user.has_passkey === true) return false;
  if (!isWebAuthnCreateSupported()) return false;
  if (isPasskeyPromptDismissed(user.id, opts?.now)) return false;
  return true;
}

/**
 * 生成安全的「更快登录」推荐页跳转 URL，并携带原始重定向目标。
 */
export function buildPasskeyPromptUrl(redirectUrl: string): string {
  const safe = validateRedirect(redirectUrl);
  return `/passkey-prompt?redirect=${encodeURIComponent(safe)}`;
}

/**
 * 根据 User-Agent 生成友好的默认通行密钥设备名称。
 */
export function detectDefaultPasskeyDeviceName(uaOverride?: string): string {
  const ua = uaOverride ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iPhone / iPad';
  if (/Android/i.test(ua)) return 'Android 设备';
  if (/Windows/i.test(ua)) return 'Windows 设备';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macOS 设备';
  if (/Linux/i.test(ua)) return 'Linux 设备';
  return '我的通行密钥';
}
