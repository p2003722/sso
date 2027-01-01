/**
 * SSO 小程序 SDK 原生纯 TypeScript 接口签名模块
 * 零第三方依赖，完全兼容微信小程序运行时 (wx)、uni-app、Node 与浏览器
 * 严格遵循 api-security-signature 规范
 */

export const DEFAULT_SIGN_KEY = 'SSO_PORTAL_SECURE_SIGN_KEY_2026';

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Bytes(data: Uint8Array): Uint8Array {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const len = data.length;
  let padLen = (56 - ((len + 1) % 64)) % 64;
  if (padLen < 0) padLen += 64;

  const totalLen = len + 1 + padLen + 8;
  const padded = new Uint8Array(totalLen);
  padded.set(data, 0);
  padded[len] = 0x80;

  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;

  padded[totalLen - 8] = (bitLenHi >>> 24) & 0xff;
  padded[totalLen - 7] = (bitLenHi >>> 16) & 0xff;
  padded[totalLen - 6] = (bitLenHi >>> 8) & 0xff;
  padded[totalLen - 5] = bitLenHi & 0xff;
  padded[totalLen - 4] = (bitLenLo >>> 24) & 0xff;
  padded[totalLen - 3] = (bitLenLo >>> 16) & 0xff;
  padded[totalLen - 2] = (bitLenLo >>> 8) & 0xff;
  padded[totalLen - 1] = bitLenLo & 0xff;

  const w = new Uint32Array(64);

  for (let i = 0; i < totalLen; i += 64) {
    for (let t = 0; t < 16; t++) {
      const idx = i + t * 4;
      w[t] = ((padded[idx] << 24) | (padded[idx + 1] << 16) | (padded[idx + 2] << 8) | padded[idx + 3]) >>> 0;
    }
    for (let t = 16; t < 64; t++) {
      const s0 = (rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10)) >>> 0;
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let t = 0; t < 64; t++) {
      const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + s1 + ch + K[t] + w[t]) >>> 0;
      const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const words = [h0, h1, h2, h3, h4, h5, h6, h7];
  for (let t = 0; t < 8; t++) {
    out[t * 4] = (words[t] >>> 24) & 0xff;
    out[t * 4 + 1] = (words[t] >>> 16) & 0xff;
    out[t * 4 + 2] = (words[t] >>> 8) & 0xff;
    out[t * 4 + 3] = words[t] & 0xff;
  }
  return out;
}

export function stringToUtf8(str: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let charcode = str.charCodeAt(i);
    if (charcode < 0x80) bytes.push(charcode);
    else if (charcode < 0x800) {
      bytes.push(0xc0 | (charcode >> 6), 0x80 | (charcode & 0x3f));
    } else if (charcode < 0xd800 || charcode >= 0xe000) {
      bytes.push(0xe0 | (charcode >> 12), 0x80 | ((charcode >> 6) & 0x3f), 0x80 | (charcode & 0x3f));
    } else {
      i++;
      charcode = 0x10000 + (((charcode & 0x3ff) << 10) | (str.charCodeAt(i) & 0x3ff));
      bytes.push(
        0xf0 | (charcode >> 18),
        0x80 | ((charcode >> 12) & 0x3f),
        0x80 | ((charcode >> 6) & 0x3f),
        0x80 | (charcode & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i].toString(16);
    hex += b.length === 1 ? '0' + b : b;
  }
  return hex;
}

export function computeSha256Hex(data: string | Uint8Array): string {
  if (!data) return '';
  const bytes = typeof data === 'string' ? stringToUtf8(data) : data;
  return bytesToHex(sha256Bytes(bytes));
}

export function computeHmacSha256Hex(key: string, data: string): string {
  let keyBytes = stringToUtf8(key);
  if (keyBytes.length > 64) {
    keyBytes = sha256Bytes(keyBytes);
  }

  const paddedKey = new Uint8Array(64);
  paddedKey.set(keyBytes, 0);

  const oKeyPad = new Uint8Array(64);
  const iKeyPad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    oKeyPad[i] = paddedKey[i] ^ 0x5c;
    iKeyPad[i] = paddedKey[i] ^ 0x36;
  }

  const dataBytes = stringToUtf8(data);
  const innerMsg = new Uint8Array(64 + dataBytes.length);
  innerMsg.set(iKeyPad, 0);
  innerMsg.set(dataBytes, 64);
  const innerHash = sha256Bytes(innerMsg);

  const outerMsg = new Uint8Array(64 + innerHash.length);
  outerMsg.set(oKeyPad, 0);
  outerMsg.set(innerHash, 64);
  const outerHash = sha256Bytes(outerMsg);

  return bytesToHex(outerHash);
}

export function generateNonce(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const cryptoObj =
    typeof globalThis !== 'undefined'
      ? (globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } }).crypto
      : undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    let nonce = '';
    for (let i = 0; i < bytes.length; i++) {
      nonce += chars.charAt(bytes[i] % chars.length);
    }
    return nonce;
  }
  let nonce = '';
  for (let i = 0; i < 16; i++) {
    nonce += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return nonce;
}

export function formatSortedQuery(params: Record<string, unknown> | string | undefined): string {
  if (!params) return '';
  if (typeof params === 'string') {
    const str = params.replace(/^\?/, '');
    if (!str) return '';
    if (typeof URLSearchParams !== 'undefined') {
      const sp = new URLSearchParams(str);
      const keys = Array.from(new Set(Array.from(sp.keys()))).sort();
      const pairs: string[] = [];
      for (const k of keys) {
        const vals = sp.getAll(k);
        for (const v of vals) {
          if (v !== undefined && v !== null) {
            pairs.push(`${k}=${String(v)}`);
          }
        }
      }
      return pairs.join('&');
    }
    const pairs = str.split('&').filter((p) => p.length > 0);
    pairs.sort();
    return pairs.join('&');
  }

  const keys = Object.keys(params).sort();
  const pairs: string[] = [];
  for (const k of keys) {
    const v = params[k];
    if (v !== undefined && v !== null) {
      pairs.push(`${k}=${String(v)}`);
    }
  }
  return pairs.join('&');
}

export const WHITELIST_PREFIXES = [
  '/api/oauth/',
  '/api/docs/',
  '/health',
  '/.well-known/',
  '/uploads/',
];

export function isSignatureWhitelisted(pathname: string): boolean {
  for (const prefix of WHITELIST_PREFIXES) {
    if (pathname.startsWith(prefix)) {
      return true;
    }
  }
  if (
    pathname.startsWith('/api/social/') &&
    (pathname.endsWith('/authorize') || pathname.endsWith('/callback') || pathname.endsWith('/link'))
  ) {
    return true;
  }
  if (pathname === '/api/auth/logout') {
    return true;
  }
  if (
    pathname === '/api/user/upload-avatar' ||
    pathname === '/api/admin/apps/upload-logo' ||
    pathname === '/api/admin/ip2region/upload'
  ) {
    return true;
  }
  return false;
}

export interface GeneratedSignatureHeaders {
  'X-Timestamp': string;
  'X-Nonce': string;
  'X-Signature': string;
  'X-Body-Hash'?: string;
  Authorization?: string;
}

export function generateRequestSignature(
  pathname: string,
  queryParams: Record<string, unknown> | string = '',
  bodyData: unknown = null,
  token = '',
  key = DEFAULT_SIGN_KEY
): GeneratedSignatureHeaders {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = generateNonce();
  const cleanToken = token ? token.replace(/^bearer\s+/i, '').trim() : '';
  const sortedQuery = formatSortedQuery(queryParams);

  let bodyHash = '';
  if (bodyData !== undefined && bodyData !== null) {
    if (typeof bodyData === 'string') {
      bodyHash = computeSha256Hex(bodyData);
    } else {
      bodyHash = computeSha256Hex(JSON.stringify(bodyData));
    }
  }

  const payload = `${timestamp}|${nonce}|${cleanToken}|${pathname}|${sortedQuery}|${bodyHash}`;
  const signature = computeHmacSha256Hex(key, payload);

  const headers: GeneratedSignatureHeaders = {
    'X-Timestamp': timestamp,
    'X-Nonce': nonce,
    'X-Signature': signature,
  };

  if (bodyHash) {
    headers['X-Body-Hash'] = bodyHash;
  }
  if (token) {
    headers.Authorization = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
  }

  return headers;
}
