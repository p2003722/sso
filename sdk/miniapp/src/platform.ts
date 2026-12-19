/**
 * 平台适配层：自动探测微信小程序 / H5 / Node / React Native 环境，
 * 提供统一的令牌存储与网络传输实现。SDK 本身零第三方依赖。
 */

import type {
  TokenStorage,
  Transport,
  TransportRequest,
  TransportResponse,
  UploadRequest,
} from './types';

/** 微信小程序全局对象的最小类型描述（避免引入 @types/weixin-app 依赖）。 */
export interface WxLike {
  login(options: {
    success?(res: { code: string }): void;
    fail?(err: unknown): void;
  }): void;
  getStorageSync(key: string): string;
  setStorageSync(key: string, value: string): void;
  removeStorageSync(key: string): void;
  request(options: {
    url: string;
    method?: string;
    data?: string;
    header?: Record<string, string>;
    timeout?: number;
    dataType?: string;
    success?(res: { statusCode: number; data: unknown }): void;
    fail?(err: unknown): void;
  }): void;
  uploadFile(options: {
    url: string;
    filePath: string;
    name: string;
    header?: Record<string, string>;
    formData?: Record<string, string>;
    timeout?: number;
    success?(res: { statusCode: number; data: unknown }): void;
    fail?(err: unknown): void;
  }): void;
}

/** 运行环境枚举。 */
export type Runtime = 'wechat-miniprogram' | 'browser' | 'node' | 'unknown';

declare const wx: WxLike | undefined;

/** 探测当前运行环境。 */
export function detectRuntime(): Runtime {
  if (typeof wx !== 'undefined' && wx && typeof wx.request === 'function') {
    return 'wechat-miniprogram';
  }
  const g = globalThis as any;
  if (typeof g.window !== 'undefined' && typeof g.fetch === 'function') {
    return 'browser';
  }
  // 通过 globalThis 探测 Node，避免为了一个判断而引入 @types/node 依赖。
  const globalScope = globalThis as {
    process?: { versions?: { node?: string } };
  };
  if (globalScope.process?.versions?.node) {
    return 'node';
  }
  return 'unknown';
}

/** 获取微信全局对象（非小程序环境返回 undefined）。 */
export function getWx(): WxLike | undefined {
  return typeof wx !== 'undefined' ? wx : undefined;
}

/**
 * 调用 wx.login 获取临时登录凭证 code。
 * 非小程序环境会抛出错误（此时应由调用方自行提供 code）。
 */
export function wxLoginCode(timeout = 10000): Promise<string> {
  const wxObj = getWx();
  if (!wxObj) {
    return Promise.reject(
      new Error('当前不是微信小程序环境，请自行获取 code 后传入 login({ code })'),
    );
  }
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('wx.login 超时，请检查网络后重试')),
      timeout,
    );
    wxObj.login({
      success: (res) => {
        clearTimeout(timer);
        if (res && res.code) {
          resolve(res.code);
        } else {
          reject(new Error('wx.login 未返回 code'));
        }
      },
      fail: (err) => {
        clearTimeout(timer);
        reject(new Error(`wx.login 失败: ${stringify(err)}`));
      },
    });
  });
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/* -------------------------------------------------------------------------- */
/* 存储适配器                                                                  */
/* -------------------------------------------------------------------------- */

/** 微信小程序 wx.storage 适配器。 */
export function wxStorage(): TokenStorage {
  const wxObj = getWx();
  if (!wxObj) throw new Error('wxStorage 仅可用于微信小程序环境');
  return {
    get: (key) => {
      try {
        const value = wxObj.getStorageSync(key);
        return value === '' || value === undefined ? null : String(value);
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      try {
        wxObj.setStorageSync(key, value);
      } catch {
        /* 存储写入失败不应中断登录流程 */
      }
    },
    remove: (key) => {
      try {
        wxObj.removeStorageSync(key);
      } catch {
        /* 忽略 */
      }
    },
  };
}

/** 浏览器 localStorage 适配器。 */
export function localStorageAdapter(prefix = 'sso:'): TokenStorage {
  return {
    get: (key) => {
      try {
        const g = globalThis as any;
        return g.window?.localStorage?.getItem(prefix + key) ?? null;
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      try {
        const g = globalThis as any;
        g.window?.localStorage?.setItem(prefix + key, value);
      } catch {
        /* 隐私模式下可能抛错，忽略 */
      }
    },
    remove: (key) => {
      try {
        const g = globalThis as any;
        g.window?.localStorage?.removeItem(prefix + key);
      } catch {
        /* 忽略 */
      }
    },
  };
}

/** 内存适配器：不做持久化，适合 SSR、单元测试与一次性脚本。 */
export function memoryStorage(): TokenStorage {
  const store = new Map<string, string>();
  return {
    get: (key) => store.get(key) ?? null,
    set: (key, value) => {
      store.set(key, value);
    },
    remove: (key) => {
      store.delete(key);
    },
  };
}

/** 自动选择存储适配器：wx.storage → localStorage → 内存。 */
export function autoStorage(): TokenStorage {
  switch (detectRuntime()) {
    case 'wechat-miniprogram':
      return wxStorage();
    case 'browser':
      return localStorageAdapter();
    default:
      return memoryStorage();
  }
}

/* -------------------------------------------------------------------------- */
/* 网络传输适配器                                                              */
/* -------------------------------------------------------------------------- */

/** 微信小程序 wx.request / wx.uploadFile 适配器。 */
export function wxTransport(): Transport {
  const wxObj = getWx();
  if (!wxObj) throw new Error('wxTransport 仅可用于微信小程序环境');

  const send = (options: {
    url: string;
    method: string;
    header: Record<string, string>;
    data?: string;
    timeout?: number;
  }): Promise<TransportResponse> =>
    new Promise<TransportResponse>((resolve, reject) => {
      wxObj.request({
        url: options.url,
        method: options.method,
        data: options.data,
        header: options.header,
        timeout: options.timeout,
        dataType: 'json',
        success: (res) => {
          const body =
            typeof res.data === 'string' ? res.data : stringify(res.data ?? '');
          resolve({ status: res.statusCode, body });
        },
        fail: (err) => reject(new Error(`网络请求失败: ${stringify(err)}`)),
      });
    });

  const transport = ((req: TransportRequest) =>
    send({
      url: req.url,
      method: req.method,
      header: req.headers ?? {},
      data: req.body,
      timeout: req.timeout,
    })) as Transport;

  transport.upload = (req: UploadRequest) =>
    new Promise<TransportResponse>((resolve, reject) => {
      if (!req.filePath) {
        reject(new Error('小程序上传必须提供 filePath'));
        return;
      }
      wxObj.uploadFile({
        url: req.url,
        filePath: req.filePath,
        name: req.name,
        header: req.headers ?? {},
        formData: req.formData,
        timeout: req.timeout,
        success: (res) => {
          const body =
            typeof res.data === 'string' ? res.data : stringify(res.data ?? '');
          resolve({ status: res.statusCode, body });
        },
        fail: (err) => reject(new Error(`文件上传失败: ${stringify(err)}`)),
      });
    });

  return transport;
}

/** 基于 fetch 的适配器（H5 / React Native / Node 18+）。 */
export function fetchTransport(): Transport {
  const g = globalThis as any;
  const send = async (req: TransportRequest): Promise<TransportResponse> => {
    const controller =
      typeof g.AbortController !== 'undefined' ? new g.AbortController() : undefined;
    const timer =
      controller && req.timeout
        ? setTimeout(() => controller.abort(), req.timeout)
        : undefined;
    try {
      const res = await g.fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        credentials: 'include',
        signal: controller?.signal,
      });
      return { status: res.status, body: await res.text() };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const transport = send as Transport;

  transport.upload = async (req: UploadRequest): Promise<TransportResponse> => {
    if (typeof g.FormData === 'undefined') {
      throw new Error('当前环境不支持 FormData，无法上传文件');
    }
    const form = new g.FormData();
    Object.entries(req.formData ?? {}).forEach(([k, v]) => form.append(k, v));
    if (req.file !== undefined) {
      form.append(req.name, req.file);
    } else if (req.filePath) {
      // 刻意不在此处动态 import('node:fs')：那会让小程序 / 浏览器打包器解析失败。
      // 小程序请使用 wxTransport（走 wx.uploadFile + filePath）；
      // H5 / Node 请传入 File / Blob 对象。
      throw new Error(
        'fetch 传输层不支持 filePath 上传，请传入 File / Blob，或改用 wxTransport',
      );
    } else {
      throw new Error('上传需要提供 file 或 filePath');
    }

    const res = await g.fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: form,
      credentials: 'include',
    });
    return { status: res.status, body: await res.text() };
  };

  return transport;
}

/** 自动选择传输适配器：wx.request → fetch。 */
export function autoTransport(): Transport {
  return detectRuntime() === 'wechat-miniprogram' ? wxTransport() : fetchTransport();
}
