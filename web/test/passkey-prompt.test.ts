import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PASSKEY_PROMPT_DISMISS_DAYS,
  buildPasskeyPromptUrl,
  detectDefaultPasskeyDeviceName,
  dismissPasskeyPrompt,
  isPasskeyPromptDismissed,
  shouldPromptPasskeyEnroll,
} from '../src/lib/passkey-prompt';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

describe('passkey-prompt helpers', () => {
  const storage = createMemoryStorage();

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('window', {
      localStorage: storage,
      PublicKeyCredential: function MockPublicKeyCredential() {},
    });
    vi.stubGlobal('navigator', {
      credentials: { create: vi.fn() },
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('无 Passkey 且非 Passkey 登录、支持 WebAuthn 时应推荐', () => {
    expect(shouldPromptPasskeyEnroll({ id: 'u1', has_passkey: false })).toBe(true);
  });

  it('已使用 Passkey、独立应用流、已有 Passkey 或用户为空时不应推荐', () => {
    expect(shouldPromptPasskeyEnroll({ id: 'u1', has_passkey: false }, { usedPasskey: true })).toBe(false);
    expect(shouldPromptPasskeyEnroll({ id: 'u1', has_passkey: false }, { isAppFlow: true })).toBe(false);
    expect(shouldPromptPasskeyEnroll({ id: 'u1', has_passkey: true })).toBe(false);
    expect(shouldPromptPasskeyEnroll(null)).toBe(false);
  });

  it('跳过后 7 天内不再推荐，过期后恢复推荐', () => {
    const t0 = 1_700_000_000_000;
    dismissPasskeyPrompt('u1', t0);
    expect(isPasskeyPromptDismissed('u1', t0 + 1000)).toBe(true);
    expect(shouldPromptPasskeyEnroll({ id: 'u1', has_passkey: false }, { now: t0 + 1000 })).toBe(false);

    const afterDays = t0 + PASSKEY_PROMPT_DISMISS_DAYS * 24 * 60 * 60 * 1000 + 1;
    expect(isPasskeyPromptDismissed('u1', afterDays)).toBe(false);
    expect(shouldPromptPasskeyEnroll({ id: 'u1', has_passkey: false }, { now: afterDays })).toBe(true);
  });

  it('不支持 WebAuthn create 时不应推荐', () => {
    vi.stubGlobal('navigator', { credentials: {} });
    expect(shouldPromptPasskeyEnroll({ id: 'u1', has_passkey: false })).toBe(false);
  });

  it('buildPasskeyPromptUrl 会拦截外域重定向并安全编码', () => {
    expect(buildPasskeyPromptUrl('/security?tab=keys')).toBe('/passkey-prompt?redirect=%2Fsecurity%3Ftab%3Dkeys');
    expect(buildPasskeyPromptUrl('https://evil.com')).toBe('/passkey-prompt?redirect=%2Fhome');
  });

  it('detectDefaultPasskeyDeviceName 能按平台生成中文设备名', () => {
    expect(detectDefaultPasskeyDeviceName('Mozilla/5.0 (Windows NT 10.0)')).toBe('Windows 设备');
    expect(detectDefaultPasskeyDeviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X)')).toBe('macOS 设备');
    expect(detectDefaultPasskeyDeviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)')).toBe('iPhone / iPad');
    expect(detectDefaultPasskeyDeviceName('Mozilla/5.0 (Linux; Android 15)')).toBe('Android 设备');
    expect(detectDefaultPasskeyDeviceName('UnknownBot/1.0')).toBe('我的通行密钥');
  });
});
