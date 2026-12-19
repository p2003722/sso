/**
 * SSO 小程序 / App SDK —— 类型定义
 *
 * 与后端 /api/miniapp/*、/api/user/* 的响应结构严格对应。
 */

/** 后端返回的原始登录响应（三态合一）。 */
export interface RawLoginResponse {
  registered: boolean;
  authorized: boolean;
  /** 状态 1（未注册）：一次性绑定令牌。 */
  temp_token?: string;
  /** 状态 1（未注册）：前端绑定页地址，可放入 web-view 打开。 */
  bind_url?: string;
  /** 状态 2（已注册未授权）：用户 ID。 */
  user_id?: string;
  /** 状态 2（已注册未授权）：一次性授权令牌。 */
  consent_token?: string;
  /** 状态 2（已注册未授权）：授权确认页地址。 */
  consent_url?: string;
  /** 状态 3（已授权）：访问令牌。 */
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  user?: SSOUser;
  /** 服务端 jscode2session 解析出的微信身份（唯一身份标识）。 */
  unionid?: string;
  /** 携带 phone_code 时的绑定结果。 */
  phone_bound?: boolean;
  phone?: string;
  phone_bind_error?: string;
  error?: string;
}

/** SSO 用户资料。 */
export interface SSOUser {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string;
  email: string;
  phone: string;
  phone_verified?: boolean;
  email_verified?: boolean;
  role: string;
  has_password?: boolean;
  is_2fa_forced?: boolean;
  two_factor_enabled?: boolean;
  two_factor_mode?: string;
  created_at?: string;
}

/** 登录成功（状态 3）。 */
export interface LoginSuccess {
  status: 'authorized';
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: SSOUser;
  unionid?: string;
  /** 本次登录是否顺带完成了手机号绑定。 */
  phoneBound: boolean;
  phone?: string;
  phoneBindError?: string;
}

/** 微信身份尚未注册 SSO 账号（状态 1）。 */
export interface LoginUnregistered {
  status: 'unregistered';
  tempToken: string;
  /** 可直接放入 <web-view> 引导用户绑定 / 注册。 */
  bindUrl: string;
  unionid?: string;
}

/** 已注册但尚未授权当前应用（状态 2）。 */
export interface LoginUnauthorized {
  status: 'unauthorized';
  userId: string;
  consentToken: string;
  /** 可直接放入 <web-view> 引导用户确认授权。 */
  consentUrl: string;
  unionid?: string;
}

export type LoginResult = LoginSuccess | LoginUnregistered | LoginUnauthorized;

/** login() 入参。 */
export interface LoginOptions {
  /** wx.login() 得到的 code；省略时 SDK 会自动调用 wx.login（仅小程序环境）。 */
  code?: string;
  /** button open-type="getPhoneNumber" 回调里的 code，传入即「登录 + 绑定手机号」一次完成。 */
  phoneCode?: string;
  /** 首次建号时写入的昵称。 */
  nickname?: string;
  /** 首次建号时写入的头像地址。 */
  avatarUrl?: string;
}

/** 修改资料入参，字段全部可选，仅提交需要修改的项。 */
export interface UpdateProfilePayload {
  /** 用户名：仅字母数字下划线，30 天限改一次。 */
  username?: string;
  /** 昵称。 */
  displayName?: string;
  /** 头像地址（也可用 uploadAvatar 直接上传图片）。 */
  avatarUrl?: string;
}

/** 手机号绑定结果。 */
export interface PhoneBindResult {
  success: boolean;
  phone: string;
  phoneVerified: boolean;
  message?: string;
}

/** 活动会话（与 Web 端共用同一套会话体系）。 */
export interface SSOSession {
  id: string;
  ip_address: string;
  last_active_ip?: string;
  location?: string;
  user_agent: string;
  device_id?: string;
  created_at: string;
  last_active_at: string;
  expires_at: string;
  is_current?: boolean;
}

/** SDK 内部持久化的令牌集合。 */
export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  /** access_token 到期的 Unix 毫秒时间戳。 */
  expiresAt: number;
  user?: SSOUser;
}

/** 令牌存储适配器。 */
export interface TokenStorage {
  get(key: string): string | null | Promise<string | null>;
  set(key: string, value: string): void | Promise<void>;
  remove(key: string): void | Promise<void>;
}

/** HTTP 请求描述（与平台无关）。 */
export interface TransportRequest {
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  /** 已序列化的请求体。 */
  body?: string;
  timeout?: number;
}

/** HTTP 响应描述（与平台无关）。 */
export interface TransportResponse {
  status: number;
  body: string;
}

/** 文件上传请求描述。 */
export interface UploadRequest {
  url: string;
  headers?: Record<string, string>;
  /** 文件字段名，后端约定为 avatar。 */
  name: string;
  /** 小程序 / RN：本地文件路径。 */
  filePath?: string;
  /** H5 / Node：文件对象。 */
  file?: unknown;
  formData?: Record<string, string>;
  timeout?: number;
}

/** 网络传输适配器。 */
export interface Transport {
  (req: TransportRequest): Promise<TransportResponse>;
  /** 可选的文件上传能力；未实现时 uploadAvatar 会抛出明确错误。 */
  upload?: (req: UploadRequest) => Promise<TransportResponse>;
}

/** SDK 配置。 */
export interface SSOClientOptions {
  /** SSO 服务基础地址，例如 https://sso.example.com（结尾斜杠可省略）。 */
  baseUrl: string;
  /** 应用 Client ID。 */
  clientId: string;
  /**
   * 应用 Client Secret。
   * ⚠️ 仅机密客户端需要；微信小程序 / App 属于公开客户端，
   * 请把应用配置为「公开客户端」并留空此项，切勿在前端包内嵌入密钥。
   */
  clientSecret?: string;
  /** 令牌存储，默认自动探测 wx.storage → localStorage → 内存。 */
  storage?: TokenStorage;
  /** 网络传输，默认自动探测 wx.request → fetch。 */
  transport?: Transport;
  /** 请求超时（毫秒），默认 15000。 */
  timeout?: number;
  /**
   * 遇到 401 且刷新失败时，是否自动重新走一次 login()（仅小程序环境有效）。默认 true。
   */
  autoRelogin?: boolean;
  /**
   * 接口安全签名密钥 (HMAC-SHA256)。默认使用 SSO 系统标准密钥。
   */
  signKey?: string;
  /** 登录态变化回调，便于页面驱动 UI（如未注册时弹出 web-view 或唤起原生 Sheet）。 */
  onLoginState?: (result: LoginResult) => void;
}

/** 原生绑定已有账号选项（免 WebView） */
export interface NativeBindExistOptions {
  tempToken: string;
  identifier: string;
  password: string;
}

/** 原生注册并绑定新账号选项（免 WebView） */
export interface NativeBindNewOptions {
  tempToken: string;
  username: string;
  password: string;
  displayName?: string;
  email?: string;
}

/** 授权确认详情 */
export interface ConsentScopeItem {
  scope: string;
  description: string;
}

export interface ConsentInfo {
  client_id: string;
  client_name: string;
  logo_uri?: string;
  scopes: ConsentScopeItem[];
}

/** 同意授权选项 */
export interface ApproveConsentOptions {
  consentToken: string;
  scopes?: string[];
}

/** SDK 抛出的错误。 */
export class SSOError extends Error {
  /** HTTP 状态码；网络层错误时为 0。 */
  readonly status: number;
  /** 后端返回的原始响应体（已尽力解析）。 */
  readonly data: unknown;

  constructor(message: string, status = 0, data?: unknown) {
    super(message);
    this.name = 'SSOError';
    this.status = status;
    this.data = data;
  }
}
