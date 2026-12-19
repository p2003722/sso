'use client';

import { useEffect, useRef, useCallback } from 'react';

interface UseWebOTPOptions {
  active: boolean;
  triggerKey?: number;
  onCode: (code: string) => void;
}

/**
 * WebOTP API（OTPCredential）渐进增强 Hook：
 * - 仅在浏览器支持 OTPCredential 且当前步骤处于激活态时挂载监听；
 * - 绑定 AbortController，支持切换步骤、重发验证码、手动提交及卸载时安全中止；
 * - 不支持的浏览器无感降级到 autocomplete="one-time-code" 键盘建议与手动数字键盘输入。
 */
export function useWebOTP({ active, triggerKey = 0, onCode }: UseWebOTPOptions) {
  const abortControllerRef = useRef<AbortController | null>(null);
  const onCodeRef = useRef(onCode);

  useEffect(() => {
    onCodeRef.current = onCode;
  }, [onCode]);

  const abort = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!active) {
      abort();
      return;
    }
    if (
      typeof window === 'undefined' ||
      !('OTPCredential' in window) ||
      !navigator.credentials?.get
    ) {
      return;
    }

    abort();
    const ac = new AbortController();
    abortControllerRef.current = ac;

    navigator.credentials
      .get({
        otp: { transport: ['sms'] },
        signal: ac.signal,
      } as CredentialRequestOptions)
      .then((credential) => {
        if (ac.signal.aborted || !credential) return;
        const rawCode = (credential as { code?: string }).code;
        if (typeof rawCode !== 'string' || !rawCode) return;
        const digits = rawCode.match(/\d{6}/)?.[0] || rawCode.trim();
        if (digits) {
          onCodeRef.current(digits);
        }
      })
      .catch(() => {
        // 主动中止、超时或用户拒绝时静默降级，不打断手动输入流程
      });

    return () => {
      ac.abort();
      if (abortControllerRef.current === ac) {
        abortControllerRef.current = null;
      }
    };
  }, [active, triggerKey, abort]);

  return { abort };
}
