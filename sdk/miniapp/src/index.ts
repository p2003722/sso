/**
 * SSO 小程序 / App SDK
 *
 * 微信小程序：
 *   import { SSOClient } from 'sso-miniapp-sdk';
 *   const sso = new SSOClient({ baseUrl: 'https://sso.example.com', clientId: 'xxx' });
 *   const result = await sso.login();
 *
 * H5 / uni-app / React Native / Node：同一套 API，传输层自动适配 fetch。
 */

export { SSOClient } from './client.js';
export {
  autoStorage,
  autoTransport,
  detectRuntime,
  fetchTransport,
  getWx,
  localStorageAdapter,
  memoryStorage,
  wxLoginCode,
  wxStorage,
  wxTransport,
} from './platform.js';
export type { Runtime, WxLike } from './platform.js';
export {
  DEFAULT_SIGN_KEY,
  generateRequestSignature,
  isSignatureWhitelisted,
  computeSha256Hex,
  computeHmacSha256Hex,
  generateNonce,
} from './signer.js';
export {
  SSOError,
  type ApproveConsentOptions,
  type ConsentInfo,
  type ConsentScopeItem,
  type LoginOptions,
  type LoginResult,
  type LoginSuccess,
  type LoginUnauthorized,
  type LoginUnregistered,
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
  type TransportRequest,
  type TransportResponse,
  type UpdateProfilePayload,
  type UploadRequest,
} from './types.js';
