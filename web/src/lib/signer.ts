/**
 * SSO 前端纯 TypeScript 生产级接口加签与安全防伪模块
 * 严格对齐 api-security-signature 架构规范
 * 零外部依赖，兼容现代浏览器、Next.js SSR/客户端全环境
 */

export const EXPLICIT_SIGN_KEY = process.env.NEXT_PUBLIC_SSO_SIGN_KEY || "";

export const DEFAULT_SIGN_KEY =
  EXPLICIT_SIGN_KEY || "SSO_PORTAL_SECURE_SIGN_KEY_2026";

/**
 * 标准 SHA-256 纯实现
 */
export function sha256Bytes(data: Uint8Array): Uint8Array {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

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

  // 写入 64 位大端二进制长度 (bitLen)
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

  function rotr(x: number, n: number) {
    return (x >>> n) | (x << (32 - n));
  }

  for (let chunk = 0; chunk < totalLen; chunk += 64) {
    for (let i = 0; i < 16; i++) {
      const idx = chunk + i * 4;
      w[i] = ((padded[idx] << 24) | (padded[idx + 1] << 16) | (padded[idx + 2] << 8) | padded[idx + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ ((~e) & g)) >>> 0;
      const temp1 = (h + s1 + ch + K[i] + w[i]) >>> 0;
      const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = (((a & b) ^ (a & c)) ^ (b & c)) >>> 0;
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

  const result = new Uint8Array(32);
  const hs = [h0, h1, h2, h3, h4, h5, h6, h7];
  for (let i = 0; i < 8; i++) {
    result[i * 4] = (hs[i] >>> 24) & 0xff;
    result[i * 4 + 1] = (hs[i] >>> 16) & 0xff;
    result[i * 4 + 2] = (hs[i] >>> 8) & 0xff;
    result[i * 4 + 3] = hs[i] & 0xff;
  }
  return result;
}

export function stringToUtf8(str: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) {
      bytes.push(c);
    } else if (c < 0x800) {
      bytes.push(0xc0 | (c >> 6));
      bytes.push(0x80 | (c & 0x3f));
    } else if (c < 0xd800 || c >= 0xe000) {
      bytes.push(0xe0 | (c >> 12));
      bytes.push(0x80 | ((c >> 6) & 0x3f));
      bytes.push(0x80 | (c & 0x3f));
    } else {
      i++;
      const nextChar = str.charCodeAt(i);
      const codePoint = 0x10000 + (((c & 0x3ff) << 10) | (nextChar & 0x3ff));
      bytes.push(0xf0 | (codePoint >> 18));
      bytes.push(0x80 | ((codePoint >> 12) & 0x3f));
      bytes.push(0x80 | ((codePoint >> 6) & 0x3f));
      bytes.push(0x80 | (codePoint & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i].toString(16);
    hex += b.length === 1 ? "0" + b : b;
  }
  return hex;
}

export function computeSha256Hex(str: string): string {
  if (!str) return "";
  return bytesToHex(sha256Bytes(stringToUtf8(str)));
}

/**
 * HMAC-SHA256 算法实现 (RFC 2104)
 */
export function computeHmacSha256Hex(key: string, message: string): string {
  const blockSize = 64;
  let keyBytes = stringToUtf8(key);

  if (keyBytes.length > blockSize) {
    keyBytes = sha256Bytes(keyBytes);
  }

  const paddedKey = new Uint8Array(blockSize);
  paddedKey.set(keyBytes, 0);

  const oKeyPad = new Uint8Array(blockSize);
  const iKeyPad = new Uint8Array(blockSize);

  for (let i = 0; i < blockSize; i++) {
    oKeyPad[i] = paddedKey[i] ^ 0x5c;
    iKeyPad[i] = paddedKey[i] ^ 0x36;
  }

  const msgBytes = stringToUtf8(message);
  const innerMsg = new Uint8Array(blockSize + msgBytes.length);
  innerMsg.set(iKeyPad, 0);
  innerMsg.set(msgBytes, blockSize);

  const innerHash = sha256Bytes(innerMsg);

  const outerMsg = new Uint8Array(blockSize + innerHash.length);
  outerMsg.set(oKeyPad, 0);
  outerMsg.set(innerHash, blockSize);

  return bytesToHex(sha256Bytes(outerMsg));
}

/**
 * 生成 16 位加密安全随机 Nonce（优先使用 crypto.getRandomValues）
 */
export function generateNonce(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  if (typeof globalThis !== "undefined" && globalThis.crypto?.getRandomValues) {
    const buf = new Uint8Array(16);
    globalThis.crypto.getRandomValues(buf);
    let nonce = "";
    for (let i = 0; i < 16; i++) {
      nonce += chars.charAt(buf[i] % chars.length);
    }
    return nonce;
  }
  let nonce = "";
  for (let i = 0; i < 16; i++) {
    nonce += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return nonce;
}

/**
 * 规范化 Query 串 (按键名 ASCII 升序)
 * 保留空字符串（如 key=），仅过滤 undefined 和 null，确保与服务端标准库行为 100% 一致
 */
export function formatSortedQuery(params: Record<string, unknown> | URLSearchParams | string): string {
  if (!params) return "";
  let searchParams: URLSearchParams;
  if (typeof params === "string") {
    searchParams = new URLSearchParams(params.replace(/^\?/, ""));
  } else if (params instanceof URLSearchParams) {
    searchParams = params;
  } else {
    searchParams = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) {
        searchParams.append(k, String(v));
      }
    }
  }

  const keys = Array.from(new Set(Array.from(searchParams.keys()))).sort();
  const pairs: string[] = [];
  for (const k of keys) {
    const vals = searchParams.getAll(k);
    for (const val of vals) {
      if (val !== undefined && val !== null) {
        pairs.push(`${k}=${String(val)}`);
      }
    }
  }
  return pairs.join("&");
}

export interface SignatureHeaders {
  "X-Timestamp": string;
  "X-Nonce": string;
  "X-Signature": string;
  "X-Body-Hash"?: string;
  "Authorization"?: string;
}

/**
 * 核心签名计算函数：严格遵循 api-security-signature 规范
 * Payload: ${timestamp}|${nonce}|${token}|${pathname}|${sortedQuery}|${bodyHash}
 */
export function generateRequestSignature(
  pathname: string,
  queryParams: Record<string, unknown> | URLSearchParams | string = {},
  bodyData: unknown = null,
  token = "",
  key = DEFAULT_SIGN_KEY
): SignatureHeaders {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = generateNonce();

  const cleanToken = token ? token.replace(/^bearer\s+/i, "").trim() : "";
  const sortedQuery = formatSortedQuery(queryParams);

  let bodyHash = "";
  if (bodyData) {
    if (typeof bodyData === "string") {
      bodyHash = computeSha256Hex(bodyData);
    } else if (bodyData instanceof FormData) {
      // FormData 无法轻易序列化为确定性字符串，留空由服务端跳过 bodyHash 比对，签名依赖 timestamp/nonce/token/path
      bodyHash = "";
    } else {
      bodyHash = computeSha256Hex(JSON.stringify(bodyData));
    }
  }

  const payload = `${timestamp}|${nonce}|${cleanToken}|${pathname}|${sortedQuery}|${bodyHash}`;
  const signature = computeHmacSha256Hex(key, payload);

  const headers: SignatureHeaders = {
    "X-Timestamp": timestamp,
    "X-Nonce": nonce,
    "X-Signature": signature,
  };

  if (bodyHash) {
    headers["X-Body-Hash"] = bodyHash;
  }
  if (token) {
    headers["Authorization"] = token.startsWith("Bearer ") ? token : `Bearer ${token}`;
  }

  return headers;
}
