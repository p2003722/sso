/**
 * SSOClient —— SSO 统一身份认证中心的客户端 SDK 主体。
 *
 * 设计目标：
 * 1. 小程序 / App 内「一次 login()，之后所有资料读写都自带令牌与自动续期」；
 * 2. 零第三方依赖，wx.request 与 fetch 双通道自动适配；
 * 3. 严格类型，业务侧无需手写任何 interface。
 */

import {
  autoStorage,
  autoTransport,
  detectRuntime,
  wxLoginCode,
} from './platform.js';
import {
  DEFAULT_SIGN_KEY,
  generateRequestSignature,
  isSignatureWhitelisted,
} from './signer.js';
import {
  SSOError,
  type ApproveConsentOptions,
  type ConsentInfo,
  type LoginOptions,
  type LoginResult,
  type NativeBindExistOptions,
  type NativeBindNewOptions,
  type PhoneBindResult,
  type RawLoginResponse,
  type SSOSession,
  type SSOUser,
  type SSOClientOptions,
  type TokenSet,
  type TokenStorage,
  type Transport,
  type TransportResponse,
  type UpdateProfilePayload,
  type UploadRequest,
} from './types.js';

/** 令牌在存储中的键名前缀（按 clientId 隔离，支持同一宿主多应用共存）。 */
const STORAGE_PREFIX = 'sso_tokens:';
/** 提前 30 秒视为过期，避免边界失效。 */
const EXPIRY_SKEW_MS = 30_000;

/**
 * 序列化 application/x-www-form-urlencoded 请求体。
 * 不使用 URLSearchParams —— 微信小程序运行时并不保证提供该全局对象。
 */
function encodeForm(fields: Record<string, string>): string {
  return Object.keys(fields)
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(fields[key])}`)
    .join('&');
}

export class SSOClient {
  private readonly baseUrl: string;
  private readonly clientId: string;
  private readonly clientSecret?: string;
  private readonly storage: TokenStorage;
  private readonly transport: Transport;
  private readonly timeout: number;
  private readonly autoRelogin: boolean;
  private readonly signKey: string;
  private readonly onLoginState?: (result: LoginResult) => void;

  /** 内存态令牌缓存，避免每次请求都读存储。 */
  private tokens: TokenSet | null = null;
  private tokensLoaded = false;
  /** 刷新单飞锁：并发请求只会触发一次 refresh。 */
  private refreshInFlight: Promise<TokenSet | null> | null = null;

  constructor(options: SSOClientOptions) {
    if (!options || !options.baseUrl) throw new Error('SSOClient: baseUrl 必填');
    if (!options.clientId) throw new Error('SSOClient: clientId 必填');

    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
    this.signKey = options.signKey ?? DEFAULT_SIGN_KEY;
    this.storage = options.storage ?? autoStorage();
    this.transport = options.transport ?? autoTransport();
    this.timeout = options.timeout ?? 15_000;
    this.autoRelogin = options.autoRelogin ?? true;
    this.onLoginState = options.onLoginState;

    if (this.clientSecret && detectRuntime() === 'wechat-miniprogram') {
      // 不阻断运行，但必须提醒：小程序包体可被反编译。
      console.warn(
        '[SSO] 检测到在小程序环境中配置了 clientSecret，存在泄露风险。' +
          '建议将该应用改为「公开客户端」并移除此配置。',
      );
    }
  }

  private get storageKey(): string {
    return STORAGE_PREFIX + this.clientId;
  }

  /* ---------------------------------------------------------------------- */
  /* 令牌生命周期                                                            */
  /* ---------------------------------------------------------------------- */

  /**
   * 执行小程序原生登录。
   *
   * - 小程序环境下可省略 code，SDK 会自动调用 wx.login；
   * - 传入 phoneCode 时，登录成功后会顺带完成微信手机号绑定；
   * - 返回三态之一，业务侧据此决定「直接进入 / 打开绑定页 / 打开授权页」。
   */
  async login(options: LoginOptions = {}): Promise<LoginResult> {
    let code = options.code;
    if (!code) {
      code = await wxLoginCode(this.timeout);
    }

    const payload: Record<string, string> = {
      client_id: this.clientId,
      code,
    };
    if (this.clientSecret) payload.client_secret = this.clientSecret;
    if (options.phoneCode) payload.phone_code = options.phoneCode;
    if (options.nickname) payload.nickname = options.nickname;
    if (options.avatarUrl) payload.avatar_url = options.avatarUrl;

    const res = await this.rawRequest('POST', '/api/miniapp/login', payload);
    const data = this.parse<RawLoginResponse>(res);
    if (res.status !== 200) {
      throw new SSOError(data.error ?? '小程序登录失败', res.status, data);
    }

    const result = this.normalizeLoginResult(data);
    if (result.status === 'authorized') {
      await this.persist({
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        expiresAt: Date.now() + result.expiresIn * 1000,
        user: result.user,
      });
    }
    this.onLoginState?.(result);
    return result;
  }

  private normalizeLoginResult(data: RawLoginResponse): LoginResult {
    if (data.registered && data.authorized && data.access_token) {
      return {
        status: 'authorized',
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? '',
        expiresIn: data.expires_in ?? 900,
        user: data.user as SSOUser,
        unionid: data.unionid,
        phoneBound: data.phone_bound === true,
        phone: data.phone,
        phoneBindError: data.phone_bind_error,
      };
    }
    if (!data.registered) {
      return {
        status: 'unregistered',
        tempToken: data.temp_token ?? '',
        bindUrl: data.bind_url ?? '',
        unionid: data.unionid,
      };
    }
    return {
      status: 'unauthorized',
      userId: data.user_id ?? '',
      consentToken: data.consent_token ?? '',
      consentUrl: data.consent_url ?? '',
      unionid: data.unionid,
    };
  }

  /** 使用 refresh_token 换取新令牌（后端会轮换 refresh_token）。 */
  async refresh(): Promise<TokenSet | null> {
    if (this.refreshInFlight) return this.refreshInFlight;

    this.refreshInFlight = (async () => {
      const current = await this.loadTokens();
      if (!current?.refreshToken) {
        await this.clearTokens();
        return null;
      }

      const formFields: Record<string, string> = {
        grant_type: 'refresh_token',
        refresh_token: current.refreshToken,
        client_id: this.clientId,
      };
      if (this.clientSecret) {
        formFields.client_secret = this.clientSecret;
      }
      const form = encodeForm(formFields);

      try {
        const res = await this.rawRequest(
          'POST',
          '/api/oauth/token',
          undefined,
          {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          form.toString(),
        );
        const data = this.parse<{
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
          error?: string;
          error_description?: string;
        }>(res);

        if (res.status !== 200 || !data.access_token) {
          // 刷新失败（含 refresh_token 重放熔断）：清空本地令牌。
          await this.clearTokens();
          return null;
        }

        const next: TokenSet = {
          accessToken: data.access_token,
          refreshToken: data.refresh_token ?? current.refreshToken,
          expiresAt: Date.now() + (data.expires_in ?? 900) * 1000,
          user: current.user,
        };
        await this.persist(next);
        return next;
      } catch {
        return null;
      }
    })();

    try {
      return await this.refreshInFlight;
    } finally {
      this.refreshInFlight = null;
    }
  }

  /**
   * 取得一个可用的 access_token：必要时自动刷新，仍失败时在小程序环境自动重新登录。
   * 返回 null 表示当前没有登录态。
   */
  async getAccessToken(): Promise<string | null> {
    const tokens = await this.loadTokens();
    if (tokens?.accessToken && tokens.expiresAt - Date.now() > EXPIRY_SKEW_MS) {
      return tokens.accessToken;
    }
    if (tokens?.refreshToken) {
      const refreshed = await this.refresh();
      if (refreshed?.accessToken) return refreshed.accessToken;
    }
    if (this.autoRelogin && detectRuntime() === 'wechat-miniprogram') {
      try {
        const result = await this.login();
        if (result.status === 'authorized') return result.accessToken;
      } catch {
        /* 自动重登失败，交由调用方处理 */
      }
    }
    return null;
  }

  /** 当前是否处于已登录态（不触发网络请求）。 */
  async isAuthenticated(): Promise<boolean> {
    const tokens = await this.loadTokens();
    return Boolean(tokens?.accessToken);
  }

  /** 读取缓存的用户资料（可能为空，需要最新数据请用 getProfile）。 */
  async getCachedUser(): Promise<SSOUser | null> {
    const tokens = await this.loadTokens();
    return tokens?.user ?? null;
  }

  /** 清除本地令牌（服务端 refresh_token 请调用 logout 吊销）。 */
  async clearTokens(): Promise<void> {
    this.tokens = null;
    this.tokensLoaded = true;
    await this.storage.remove(this.storageKey);
  }

  private async persist(tokens: TokenSet): Promise<void> {
    this.tokens = tokens;
    this.tokensLoaded = true;
    await this.storage.set(this.storageKey, JSON.stringify(tokens));
  }

  private async loadTokens(): Promise<TokenSet | null> {
    if (this.tokensLoaded) return this.tokens;
    const raw = await this.storage.get(this.storageKey);
    this.tokensLoaded = true;
    if (!raw) {
      this.tokens = null;
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as TokenSet;
      if (parsed && typeof parsed.accessToken === 'string') {
        this.tokens = parsed;
        return parsed;
      }
    } catch {
      /* 存储内容损坏时按未登录处理 */
    }
    this.tokens = null;
    return null;
  }

  /* ---------------------------------------------------------------------- */
  /* 资料读写                                                                */
  /* ---------------------------------------------------------------------- */

  /** 获取当前登录用户的完整资料（头像为绝对 URL）。 */
  async getProfile(): Promise<SSOUser> {
    const user = await this.request<SSOUser>('GET', '/api/user/profile');
    const tokens = await this.loadTokens();
    if (tokens) await this.persist({ ...tokens, user });
    return user;
  }

  /**
   * 修改用户名 / 昵称 / 头像地址。
   *
   * 注意：用户名仅允许字母、数字、下划线，且 30 天内只能修改一次；
   * 后端校验失败时会抛出 SSOError，其 message 可直接展示给用户。
   */
  async updateProfile(patch: UpdateProfilePayload): Promise<SSOUser> {
    const body: Record<string, string> = {};
    if (patch.username !== undefined) body.username = patch.username;
    if (patch.displayName !== undefined) body.display_name = patch.displayName;
    if (patch.avatarUrl !== undefined) body.avatar_url = patch.avatarUrl;

    const user = await this.request<SSOUser>('PUT', '/api/user/profile', body);
    const tokens = await this.loadTokens();
    if (tokens) await this.persist({ ...tokens, user });
    return user;
  }

  /**
   * 使用微信「手机号快捷验证」返回的 code 绑定真实手机号。
   *
   * 小程序侧写法：
   * <button open-type="getPhoneNumber" bindgetphonenumber="onGetPhone">绑定手机号</button>
   * onGetPhone(e) { if (e.detail.code) sso.bindPhone(e.detail.code) }
   */
  async bindPhone(phoneCode: string): Promise<PhoneBindResult> {
    if (!phoneCode) throw new SSOError('缺少微信手机号 code', 0);
    const data = await this.request<{
      success: boolean;
      phone: string;
      phone_verified: boolean;
      message?: string;
    }>('POST', '/api/miniapp/phone-bind', {
      client_id: this.clientId,
      code: phoneCode,
    });

    const result: PhoneBindResult = {
      success: data.success === true,
      phone: data.phone,
      phoneVerified: data.phone_verified === true,
      message: data.message,
    };

    // 同步刷新本地缓存的资料。
    const tokens = await this.loadTokens();
    if (tokens?.user) {
      await this.persist({
        ...tokens,
        user: {
          ...tokens.user,
          phone: result.phone,
          phone_verified: result.phoneVerified,
        },
      });
    }
    return result;
  }

  /**
   * 上传头像。
   * @param source 小程序传本地文件路径（wx.chooseMedia 的 tempFilePath）；H5 / Node 传 File / Blob。
   */
  async uploadAvatar(source: string | unknown): Promise<{ avatar_url: string }> {
    if (!this.transport.upload) {
      throw new SSOError('当前传输适配器不支持文件上传', 0);
    }
    const token = await this.getAccessToken();
    if (!token) throw new SSOError('未登录或登录已过期', 401);

    const pathname = '/api/user/upload-avatar';
    const uploadHeaders: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (!isSignatureWhitelisted(pathname)) {
      const sigHeaders = generateRequestSignature(
        pathname,
        '',
        null,
        token,
        this.signKey
      );
      uploadHeaders['X-Timestamp'] = sigHeaders['X-Timestamp'];
      uploadHeaders['X-Nonce'] = sigHeaders['X-Nonce'];
      uploadHeaders['X-Signature'] = sigHeaders['X-Signature'];
    }

    const upload: UploadRequest = {
      url: this.baseUrl + pathname,
      name: 'avatar',
      headers: uploadHeaders,
      timeout: this.timeout,
    };
    if (typeof source === 'string') upload.filePath = source;
    else upload.file = source;

    const res = await this.transport.upload(upload);
    const data = this.parse<{ avatar_url?: string; error?: string }>(res);
    if (res.status !== 200 || !data.avatar_url) {
      throw new SSOError(data.error ?? '头像上传失败', res.status, data);
    }

    const tokens = await this.loadTokens();
    if (tokens?.user) {
      await this.persist({
        ...tokens,
        user: { ...tokens.user, avatar_url: data.avatar_url },
      });
    }
    return { avatar_url: data.avatar_url };
  }

  /* ---------------------------------------------------------------------- */
  /* 原生登录、绑定与授权（免 WebView）                                       */
  /* ---------------------------------------------------------------------- */

  /**
   * 使用原生账号密码绑定当前微信身份（状态 1：unregistered 时调用）。
   * 绑定成功后会自动持久化会话令牌并转为已登录态，返回完整的 LoginSuccess 结果。
   */
  async bindExist(options: NativeBindExistOptions): Promise<LoginResult> {
    if (!options.tempToken) throw new SSOError('缺少临时凭证 tempToken', 0);
    if (!options.identifier || !options.password) throw new SSOError('请输入账号与密码', 0);

    const payload = {
      temp_token: options.tempToken,
      identifier: options.identifier.trim(),
      password: options.password,
      client_id: this.clientId,
    };

    const res = await this.rawRequest('POST', '/api/social/bind-exist', payload);
    const data = this.parse<any>(res);
    if (res.status === 200 && data.requires_2fa) {
      throw new SSOError(data.message ?? '该账号已开启两步验证，请前往网页端完成验证后绑定', 403, data);
    }
    if (res.status !== 200 || !data.access_token) {
      throw new SSOError(data.error ?? data.message ?? '绑定失败', res.status, data);
    }

    const result: LoginResult = {
      status: 'authorized',
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? '',
      expiresIn: data.expires_in ?? 900,
      user: data.user as SSOUser,
      phoneBound: Boolean(data.user?.phone_verified),
      phone: data.user?.phone,
    };

    await this.persist({
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresAt: Date.now() + result.expiresIn * 1000,
      user: result.user,
    });
    this.onLoginState?.(result);
    return result;
  }

  /**
   * 注册全新 SSO 账号并绑定当前微信身份（状态 1：unregistered 时调用）。
   * 注册成功后会自动持久化会话令牌并转为已登录态，返回完整的 LoginSuccess 结果。
   */
  async bindNew(options: NativeBindNewOptions): Promise<LoginResult> {
    if (!options.tempToken) throw new SSOError('缺少临时凭证 tempToken', 0);
    if (!options.username || !options.password) throw new SSOError('用户名与密码必填', 0);

    const payload = {
      temp_token: options.tempToken,
      username: options.username.trim(),
      password: options.password,
      display_name: (options.displayName ?? options.username).trim(),
      email: options.email ? options.email.trim() : undefined,
      client_id: this.clientId,
    };

    const res = await this.rawRequest('POST', '/api/social/bind-new', payload);
    const data = this.parse<any>(res);
    if (res.status !== 200 || !data.access_token) {
      throw new SSOError(data.error ?? data.message ?? '注册绑定失败', res.status, data);
    }

    const result: LoginResult = {
      status: 'authorized',
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? '',
      expiresIn: data.expires_in ?? 900,
      user: data.user as SSOUser,
      phoneBound: Boolean(data.user?.phone_verified),
      phone: data.user?.phone,
    };

    await this.persist({
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresAt: Date.now() + result.expiresIn * 1000,
      user: result.user,
    });
    this.onLoginState?.(result);
    return result;
  }

  /**
   * 获取应用授权信息（状态 2：unauthorized 时调用，展示待授权应用与 scopes）。
   */
  async getConsentInfo(consentToken: string): Promise<ConsentInfo> {
    if (!consentToken) throw new SSOError('缺少授权凭证 consentToken', 0);
    const res = await this.rawRequest('GET', `/api/oauth/consent?consent_token=${encodeURIComponent(consentToken)}`);
    const data = this.parse<ConsentInfo & { error?: string }>(res);
    if (res.status !== 200) {
      throw new SSOError(data.error ?? '获取授权信息失败', res.status, data);
    }
    return data;
  }

  /**
   * 原生确认授权（状态 2：unauthorized 时用户确认同意）。
   * 确认后只需重新调用一次 login() 即可顺利取得 access_token 进站。
   */
  async approveConsent(options: ApproveConsentOptions): Promise<void> {
    if (!options.consentToken) throw new SSOError('缺少授权凭证 consentToken', 0);
    const payload = {
      consent_token: options.consentToken,
      scopes: options.scopes ?? ['openid', 'profile', 'email'],
    };
    const res = await this.rawRequest('POST', '/api/oauth/consent/approve', payload);
    const data = this.parse<{ error?: string }>(res);
    if (res.status !== 200) {
      throw new SSOError(data.error ?? '确认授权失败', res.status, data);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* 会话与登出                                                              */
  /* ---------------------------------------------------------------------- */

  /** 获取该账号在所有端的活动会话列表。 */
  async getSessions(): Promise<SSOSession[]> {
    const data = await this.request<{ sessions?: SSOSession[] } | SSOSession[]>(
      'GET',
      '/api/user/sessions',
    );
    return Array.isArray(data) ? data : (data.sessions ?? []);
  }

  /** 强制下线指定会话。 */
  async revokeSession(sessionId: string): Promise<void> {
    await this.request<unknown>('DELETE', `/api/user/sessions/${sessionId}`);
  }

  /** 登出：吊销服务端会话与 refresh_token 并清除本地令牌。 */
  async logout(): Promise<void> {
    const current = await this.loadTokens();
    if (current?.refreshToken && this.clientId) {
      try {
        const revokeFields: Record<string, string> = {
          token: current.refreshToken,
          client_id: this.clientId,
        };
        if (this.clientSecret) {
          revokeFields.client_secret = this.clientSecret;
        }
        await this.rawRequest(
          'POST',
          '/api/oauth/token/revoke',
          undefined,
          { 'Content-Type': 'application/x-www-form-urlencoded' },
          encodeForm(revokeFields).toString(),
        );
      } catch {
        /* 继续尝试 logout 并清理本地状态 */
      }
    }
    try {
      await this.request<unknown>('POST', '/api/auth/logout');
    } catch {
      /* 即便服务端登出失败也要清理本地状态 */
    }
    await this.clearTokens();
  }

  /* ---------------------------------------------------------------------- */
  /* 底层请求                                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * 带鉴权的通用请求：自动附加 Bearer 令牌、自动续期、401 重试一次。
   * 需要访问 SDK 未封装的接口时可直接使用。
   */
  async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const attempt = async (allowRetry: boolean): Promise<T> => {
      const token = await this.getAccessToken();
      const headers: Record<string, string> = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await this.rawRequest(
        method,
        path,
        body,
        headers,
        body !== undefined ? JSON.stringify(body) : undefined,
      );

      if (res.status === 401 && allowRetry) {
        // 令牌可能刚好过期或被服务端吊销：强制刷新后重试一次。
        // 注意不要清空内存令牌 —— refresh() 需要其中的 refresh_token。
        const refreshed = await this.refresh();
        if (refreshed) return attempt(false);
        if (this.autoRelogin && detectRuntime() === 'wechat-miniprogram') {
          const result = await this.login();
          if (result.status === 'authorized') return attempt(false);
        }
      }

      const data = this.parse<T & { error?: string; message?: string }>(res);
      if (res.status === 204) return undefined as T;
      if (res.status >= 400) {
        throw new SSOError(
          data?.error ?? data?.message ?? `请求失败 (${res.status})`,
          res.status,
          data,
        );
      }
      return data as T;
    };

    return attempt(true);
  }

  /** 平台无关的原始请求（不附加鉴权、不重试）。 */
  private async rawRequest(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    rawBody?: string,
  ): Promise<TransportResponse> {
    const finalHeaders: Record<string, string> = { ...(headers ?? {}) };
    let payload = rawBody;
    if (payload === undefined && body !== undefined) {
      payload = JSON.stringify(body);
      finalHeaders['Content-Type'] = 'application/json';
    }

    // 注入接口安全签名 (X-Timestamp, X-Nonce, X-Signature, X-Body-Hash)
    let pathname = path;
    let queryStr = '';
    const qIdx = path.indexOf('?');
    if (qIdx !== -1) {
      pathname = path.substring(0, qIdx);
      queryStr = path.substring(qIdx);
    }

    if (pathname.startsWith('/api/') && !isSignatureWhitelisted(pathname) && !finalHeaders['X-Signature']) {
      const token = finalHeaders['Authorization'] || '';
      const sigHeaders = generateRequestSignature(
        pathname,
        queryStr,
        payload,
        token,
        this.signKey
      );
      finalHeaders['X-Timestamp'] = sigHeaders['X-Timestamp'];
      finalHeaders['X-Nonce'] = sigHeaders['X-Nonce'];
      finalHeaders['X-Signature'] = sigHeaders['X-Signature'];
      if (sigHeaders['X-Body-Hash']) {
        finalHeaders['X-Body-Hash'] = sigHeaders['X-Body-Hash'];
      }
    }

    return this.transport({
      url: this.baseUrl + path,
      method,
      headers: finalHeaders,
      body: payload,
      timeout: this.timeout,
    });
  }

  private parse<T>(res: TransportResponse): T {
    if (!res.body) return {} as T;
    try {
      return JSON.parse(res.body) as T;
    } catch {
      return { error: res.body.slice(0, 200) } as T;
    }
  }
}
