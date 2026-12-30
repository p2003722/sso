// ── User ──────────────────────────────────────────────────────
export interface User {
  id: string;
  username: string;
  email: string;
  phone?: string;
  display_name?: string;
  avatar_url?: string;
  role: 'user' | 'admin';
  status?: 'active' | 'disabled';
  is_active?: boolean;
  has_password?: boolean;
  has_totp_secret?: boolean;
  two_factor_enabled?: boolean;
  two_factor_mode?: 'loose' | 'smart' | 'strict';
  is_2fa_forced?: boolean;
  is_super_admin?: boolean;
  email_verified: boolean;
  phone_verified: boolean;
  has_passkey?: boolean;
  created_at: string;
  updated_at: string;
  last_login_at?: string;
}

// ── Account Switcher Slot ─────────────────────────────────────
export interface AccountSlot {
  user_id: string;
  username: string;
  display_name?: string;
  email?: string;
  avatar_url?: string;
  role: 'user' | 'admin';
  is_active: boolean;
}

// ── Session ───────────────────────────────────────────────────
export interface Session {
  id: string;
  user_id: string;
  ip: string;
  user_agent: string;
  browser: string;
  os: string;
  device: string;
  last_active_at: string;
  created_at: string;
  is_current: boolean;
}

// ── Social Account ────────────────────────────────────────────
export interface SocialAccount {
  id: string;
  provider: SocialProvider;
  provider_name?: string;
  provider_email?: string;
  provider_avatar?: string;
  linked_at: string;
}

export type SocialProvider =
  | 'github'
  | 'google'
  | 'wechat'
  | 'qq'
  | 'weibo'
  | 'gitee'
  | 'gitcode'
  | 'apple';

// ── Application (OAuth Client) ────────────────────────────────
export interface Application {
  id: string;
  name: string;
  description?: string;
  icon_url?: string;
  logo_url?: string;
  client_id: string;
  client_secret?: string;
  redirect_uris: string[];
  grant_types: string[];
  scopes: string[];
  status: 'active' | 'disabled';
  created_at: string;
  updated_at: string;
}

// ── Audit Log ─────────────────────────────────────────────────
export interface AuditLog {
  id: string;
  user_id: string;
  user?: Pick<User, 'username' | 'avatar_url' | 'display_name'>;
  action: string;
  action_type: AuditActionType;
  resource_type?: string;
  resource_id?: string;
  ip: string;
  user_agent?: string;
  details?: string;
  created_at: string;
}

export type AuditActionType =
  | 'login'
  | 'logout'
  | 'register'
  | 'password_change'
  | 'profile_update'
  | 'social_link'
  | 'social_unlink'
  | 'app_create'
  | 'app_update'
  | 'app_delete'
  | 'user_enable'
  | 'user_disable'
  | 'consent_grant'
  | 'consent_revoke';

// ── Consent ───────────────────────────────────────────────────
export interface ConsentRequest {
  client_id: string;
  app_name: string;
  app_icon_url?: string;
  scopes: string[];
  redirect_uri: string;
  state?: string;
}

// ── API Response ──────────────────────────────────────────────
export interface ApiResponse<T = unknown> {
  code: number;
  message: string;
  data?: T;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

// ── Auth ──────────────────────────────────────────────────────
export interface LoginRequest {
  email?: string;
  phone?: string;
  password?: string;
  code?: string;
  login_type: 'password' | 'email_code' | 'sms_code';
}

export interface RegisterRequest {
  username: string;
  email: string;
  password: string;
  confirm_password: string;
}

export interface AuthTokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

// ── Social Identity ──────────────────────────────────────────
export interface SocialIdentity {
  id: string;
  provider: string;
  provider_name?: string;
  provider_email?: string;
  provider_avatar?: string;
  linked_at: string;
}

// ── Passkey ──────────────────────────────────────────────────
export interface Passkey {
  id: string;
  credential_id: string;
  display_name: string;
  created_at: string;
  last_used_at?: string;
}

// ── WeChat MiniProgram JS-SDK ────────────────────────────────
export interface WeChatMiniProgramWindow extends Window {
  wx?: {
    miniProgram?: {
      navigateBack: (options?: { delta?: number }) => void;
    };
  };
}
