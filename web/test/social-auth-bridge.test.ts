import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  canEmbedSocialProvider,
  shouldForceFullPageSocialRedirect,
  resolveTargetSocialProvider,
  pickSocialAuthMode,
  stripUIModeFromSearch,
  resolveSocialCallbackAction,
  publishSocialAuthCallback,
  subscribeSocialAuthCallback,
} from '../src/lib/social-auth-bridge';

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';
const MOBILE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
const WECHAT_DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 MicroMessenger/7.0.20.1781 WindowsWechat';
const FEISHU_INAPP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Feishu/7.20.0 Lark/7.20.0';

describe('social-auth-bridge 渠道分级与环境兼容判定', () => {
  it('桌面端仅允许开放平台微信与飞书启用页内内嵌扫码', () => {
    const all = ['wechat', 'wechat_mp', 'feishu', 'github', 'google', 'qq', 'apple'];
    expect(canEmbedSocialProvider('wechat', all, DESKTOP_CHROME_UA)).toBe(true);
    expect(canEmbedSocialProvider('feishu', all, DESKTOP_CHROME_UA)).toBe(true);

    // 仅启用 wechat_mp 而未启用开放平台网站应用时不可内嵌扫码
    expect(canEmbedSocialProvider('wechat', ['wechat_mp'], DESKTOP_CHROME_UA)).toBe(false);
    // 飞书与微信内置客户端内不走内嵌扫码
    expect(canEmbedSocialProvider('wechat', all, WECHAT_DESKTOP_UA)).toBe(false);
    expect(canEmbedSocialProvider('feishu', all, FEISHU_INAPP_UA)).toBe(false);

    // 其余渠道禁止 iframe 内嵌
    for (const key of ['github', 'google', 'qq', 'apple', 'microsoft', 'weibo', 'twitter']) {
      expect(canEmbedSocialProvider(key, all, DESKTOP_CHROME_UA)).toBe(false);
    }
  });

  it('移动端、窄屏和内置 WebView 一律自动回退为整页跳转', () => {
    expect(shouldForceFullPageSocialRedirect(DESKTOP_CHROME_UA, 1280)).toBe(false);
    expect(shouldForceFullPageSocialRedirect(DESKTOP_CHROME_UA, 640)).toBe(true);
    expect(shouldForceFullPageSocialRedirect(MOBILE_SAFARI_UA, 390)).toBe(true);
    expect(shouldForceFullPageSocialRedirect(WECHAT_DESKTOP_UA, 1280)).toBe(true);
    expect(shouldForceFullPageSocialRedirect(FEISHU_INAPP_UA, 1280)).toBe(true);

    expect(pickSocialAuthMode('wechat', ['wechat'], DESKTOP_CHROME_UA, 1280)).toBe('embed');
    expect(pickSocialAuthMode('github', ['github'], DESKTOP_CHROME_UA, 1280)).toBe('popup');
    expect(pickSocialAuthMode('wechat', ['wechat', 'wechat_mp'], WECHAT_DESKTOP_UA, 1280)).toBe('redirect');
    expect(pickSocialAuthMode('github', ['github'], MOBILE_SAFARI_UA, 390)).toBe('redirect');
  });

  it('微信授权通道在微信客户端内优先切换 wechat_mp', () => {
    expect(resolveTargetSocialProvider('wechat', ['wechat', 'wechat_mp'], WECHAT_DESKTOP_UA)).toBe('wechat_mp');
    expect(resolveTargetSocialProvider('wechat', ['wechat', 'wechat_mp'], DESKTOP_CHROME_UA)).toBe('wechat');
    expect(resolveTargetSocialProvider('wechat', ['wechat_mp'], DESKTOP_CHROME_UA)).toBe('wechat_mp');
    expect(resolveTargetSocialProvider('github', ['github'], WECHAT_DESKTOP_UA)).toBe('github');
  });
});

describe('social-auth-bridge 回调解析与去重总线', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('stripUIModeFromSearch 仅移除 ui_mode 并保留其余参数', () => {
    expect(stripUIModeFromSearch('?status=login_success&ui_mode=popup&redirect=%2Fhome')).toBe(
      '?status=login_success&redirect=%2Fhome',
    );
    expect(stripUIModeFromSearch('?ui_mode=embed')).toBe('');
  });

  it('resolveSocialCallbackAction 正确映射各种授权状态', () => {
    expect(resolveSocialCallbackAction(new URLSearchParams('status=login_success&redirect=%2Forders'))).toEqual({
      type: 'login_success',
      redirect: '/orders',
    });
    expect(resolveSocialCallbackAction(new URLSearchParams('status=bind_success&provider=wechat'))).toEqual({
      type: 'bind_success',
      provider: 'wechat',
    });
    expect(resolveSocialCallbackAction(new URLSearchParams('status=2fa&user_id=u1&temp_token=t1'))).toEqual({
      type: 'navigate',
      href: '/2fa?user_id=u1&temp_token=t1&redirect=%2Fhome',
    });
    expect(
      resolveSocialCallbackAction(
        new URLSearchParams('status=2fa&user_id=u1&temp_token=t1&add_account=1&redirect=%2Forders'),
      ),
    ).toEqual({
      type: 'navigate',
      href: '/2fa?user_id=u1&temp_token=t1&redirect=%2Forders&add_account=1',
    });
    expect(resolveSocialCallbackAction(new URLSearchParams('error=%E6%8E%88%E6%9D%83%E5%A4%B1%E8%B4%A5'))).toEqual({
      type: 'error',
      error: '授权失败',
      redirect: '/home',
    });
  });

  it('subscribeSocialAuthCallback 在多通道同时投递同一 eventId 时严格去重', () => {
    const messageListeners: Array<(e: MessageEvent<unknown>) => void> = [];
    const storageMap = new Map<string, string>();
    const mockParentPost = vi.fn();
    const mockWindow = {
      location: { origin: 'https://sso.example.com' },
      parent: { postMessage: mockParentPost },
      opener: null,
      localStorage: {
        setItem: (k: string, v: string) => storageMap.set(k, v),
        removeItem: (k: string) => storageMap.delete(k),
      },
      addEventListener: (type: string, fn: (e: MessageEvent<unknown>) => void) => {
        if (type === 'message') messageListeners.push(fn);
      },
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal('window', mockWindow);
    vi.stubGlobal('BroadcastChannel', undefined);

    const onReceive = vi.fn();
    const unsubscribe = subscribeSocialAuthCallback(onReceive);

    publishSocialAuthCallback('?status=login_success&redirect=%2Fhome', 'embed');
    expect(mockParentPost).toHaveBeenCalledTimes(1);
    const msg = mockParentPost.mock.calls[0][0];

    // 模拟同源重复投递与异源伪造消息
    for (const listener of messageListeners) {
      listener({ origin: 'https://evil.example.com', data: msg } as MessageEvent<unknown>);
      listener({ origin: 'https://sso.example.com', data: msg } as MessageEvent<unknown>);
      listener({ origin: 'https://sso.example.com', data: msg } as MessageEvent<unknown>);
    }

    expect(onReceive).toHaveBeenCalledTimes(1);
    expect(onReceive.mock.calls[0][0].get('status')).toBe('login_success');
    unsubscribe();
  });
});
