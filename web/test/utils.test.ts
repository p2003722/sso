import { describe, it, expect } from 'vitest';
import {
  formatUA,
  parseUA,
  isCustomAppScheme,
  preparePostAuthRedirectUrl,
  isIMEComposingEvent,
  buildAuthQuerySuffix,
  buildLoginBackHref,
  getSafeRedirectParam,
} from '../src/lib/utils';
import { formatAuditActionLabel, formatAuditMetadataEntries } from '../src/lib/audit-labels';

describe('parseUA 与 formatUA 浏览器识别', () => {
  it('正确识别 Windows 上的 Chromium Edge（不误判为 Chrome）', () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0';
    expect(parseUA(ua)).toEqual({
      browser: 'Edge',
      os: 'Windows',
      device: '桌面设备',
    });
    expect(formatUA(ua)).toBe('Edge · Windows');
  });

  it('正确识别 Windows 上的 Chrome', () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    expect(formatUA(ua)).toBe('Chrome · Windows');
  });

  it('正确识别 macOS 上的 Safari', () => {
    const ua =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15';
    expect(formatUA(ua)).toBe('Safari · macOS');
  });

  it('正确识别 Linux 上的 Firefox', () => {
    const ua =
      'Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0';
    expect(formatUA(ua)).toBe('Firefox · Linux');
  });

  it('正确识别 Windows 上的 Opera（不误判为 Chrome）', () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 OPR/112.0.0.0';
    expect(formatUA(ua)).toBe('Opera · Windows');
  });

  it('正确识别后端 HTTP 客户端（Go / Rust ureq）', () => {
    expect(formatUA('Go-http-client/1.1')).toBe('Go HTTP 客户端 (后端)');
    expect(formatUA('ureq/2.9.6')).toBe('Rust ureq 客户端 (后端)');
  });

  it('getSafeRedirectParam 保留合法站内相对路径并拦截外部跳转', () => {
    expect(getSafeRedirectParam(new URLSearchParams('redirect=%2Forders%3Ftab%3Dpaid'))).toBe('/orders?tab=paid');
    expect(getSafeRedirectParam(new URLSearchParams('return_to=%2Fsecurity'))).toBe('/security');
    expect(getSafeRedirectParam(new URLSearchParams('redirect=https%3A%2F%2Fevil.example'))).toBe('');
    expect(getSafeRedirectParam(new URLSearchParams('redirect=%2F%2Fevil.example'))).toBe('');
    expect(getSafeRedirectParam(new URLSearchParams(''))).toBe('');
  });
});

describe('isCustomAppScheme 与 preparePostAuthRedirectUrl 跳转判定', () => {
  it('正确识别原生自定义协议并排除 http(s) 与危险伪协议', () => {
    expect(isCustomAppScheme('myapp://callback?code=123')).toBe(true);
    expect(isCustomAppScheme('com.example.app:/oauth2redirect')).toBe(true);
    expect(isCustomAppScheme('exp+my-app://auth')).toBe(true);

    expect(isCustomAppScheme('https://sso.example.com/cb')).toBe(false);
    expect(isCustomAppScheme('http://localhost:3000/cb')).toBe(false);
    expect(isCustomAppScheme('javascript:alert(1)')).toBe(false);
    expect(isCustomAppScheme('data:text/html,hello')).toBe(false);
    expect(isCustomAppScheme('vbscript:msgbox(1)')).toBe(false);
    expect(isCustomAppScheme('file:///etc/passwd')).toBe(false);
    expect(isCustomAppScheme('/profile')).toBe(false);
    expect(isCustomAppScheme('')).toBe(false);
    expect(isCustomAppScheme(null)).toBe(false);
  });

  it('登录完成后重定向到 /api/oauth/authorize 时强制整页跳转并补充 from_login=1', () => {
    const res = preparePostAuthRedirectUrl(
      '/api/oauth/authorize?client_id=c1&redirect_uri=myapp%3A%2F%2Fcb&response_type=code',
      { fromLogin: true },
    );
    expect(res.hardNavigate).toBe(true);
    expect(res.url).toContain('/api/oauth/authorize?');
    expect(res.url).toContain('client_id=c1');
    expect(res.url).toContain('from_login=1');
  });

  it('已有 from_login 参数时不重复拼接，未开启 fromLogin 时不主动附加', () => {
    const withExisting = preparePostAuthRedirectUrl('/api/oauth/authorize?client_id=c1&from_login=1', {
      fromLogin: true,
    });
    expect(withExisting.hardNavigate).toBe(true);
    expect(withExisting.url.match(/from_login=1/g)?.length).toBe(1);

    const autoLogin = preparePostAuthRedirectUrl('/api/oauth/authorize?client_id=c1', {
      fromLogin: false,
    });
    expect(autoLogin.hardNavigate).toBe(true);
    expect(autoLogin.url).toBe('/api/oauth/authorize?client_id=c1');
  });

  it('站内页面跳转走客户端路由且拦截外部恶意 URL', () => {
    expect(preparePostAuthRedirectUrl('/profile?tab=apps')).toEqual({
      url: '/profile?tab=apps',
      hardNavigate: false,
    });
    expect(preparePostAuthRedirectUrl('https://evil.example.com/phish')).toEqual({
      url: '/home',
      hardNavigate: false,
    });
  });

  it('buildLoginBackHref 与 buildAuthQuerySuffix 完整保留合法 redirect 并拦截外部地址', () => {
    expect(buildLoginBackHref({})).toBe('/login');
    expect(buildLoginBackHref({ redirect: '/orders', addAccount: true })).toBe(
      '/login?add_account=1&redirect=%2Forders',
    );
    expect(buildLoginBackHref({ redirect: 'https://evil.com/x', addAccount: false })).toBe('/login');
    expect(buildLoginBackHref({ redirect: '//evil.com/x', addAccount: true })).toBe(
      '/login?add_account=1',
    );
    expect(
      buildAuthQuerySuffix({
        redirect: '/api/oauth/authorize?client_id=demo',
        addAccount: true,
        extra: { account: 'alice_m1', empty: '   ' },
      }),
    ).toBe('add_account=1&redirect=%2Fapi%2Foauth%2Fauthorize%3Fclient_id%3Ddemo&account=alice_m1');
  });
});

describe('isIMEComposingEvent 中文输入法组词判定', () => {
  it('识别标准 isComposing 与 Safari keyCode 229', () => {
    expect(isIMEComposingEvent({ isComposing: true, keyCode: 13 })).toBe(true);
    expect(isIMEComposingEvent({ nativeEvent: { isComposing: true, keyCode: 13 } })).toBe(true);
    expect(isIMEComposingEvent({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isIMEComposingEvent({ nativeEvent: { isComposing: false, keyCode: 229 } })).toBe(true);
  });

  it('普通回车返回 false', () => {
    expect(isIMEComposingEvent({ isComposing: false, keyCode: 13 })).toBe(false);
    expect(isIMEComposingEvent({ nativeEvent: { isComposing: false, keyCode: 13 } })).toBe(false);
  });
});

describe('audit-labels 审计动作与元数据格式化', () => {
  it('动态翻译常见动作与渠道名称', () => {
    expect(formatAuditActionLabel('session_browser_changed')).toBe('会话浏览器变更');
    expect(formatAuditActionLabel('social_login', JSON.stringify({ provider: 'github' }))).toBe('通过 GitHub 登录');
    expect(formatAuditActionLabel('update_2fa_mode', JSON.stringify({ mode: 'smart' }))).toBe('两步验证：智能模式');
  });

  it('将元数据转换为中文标签与可读值', () => {
    const entries = formatAuditMetadataEntries(
      JSON.stringify({
        app_name: '测试应用',
        silent: true,
        pkce: true,
        from_browser: 'Other',
        to_browser: 'Chrome',
      }),
    );
    expect(entries.find((e) => e.key === 'app_name')?.label).toBe('应用名称');
    expect(entries.find((e) => e.key === 'silent')?.value).toBe('静默无感授权');
    expect(entries.find((e) => e.key === 'pkce')?.value).toBe('已启用');
    expect(entries.find((e) => e.key === 'from_browser')?.value).toBe('其他 / 非浏览器客户端');
  });
});
