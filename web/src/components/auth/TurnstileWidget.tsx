'use client';

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import Script from 'next/script';
import { Icon } from '@iconify/react';
import { cn } from '@/lib/utils';
import type { TurnstileAppearance } from '@/lib/captcha-config';

export type TurnstileAction = 'register' | 'login' | 'send_code';

export interface TurnstileWidgetHandle {
  reset: () => void;
  ensureToken: (timeoutMs?: number) => Promise<string>;
}

interface TurnstileWidgetProps {
  siteKey: string;
  action: TurnstileAction;
  appearance?: TurnstileAppearance;
  onTokenChange: (token: string) => void;
  className?: string;
}

type TurnstileWidgetId = string;

interface TurnstileRenderOptions {
  sitekey: string;
  action: TurnstileAction;
  appearance?: TurnstileAppearance;
  theme?: 'auto' | 'light' | 'dark';
  callback: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: (errorCode?: string) => void;
  'before-interactive-callback'?: () => void;
  'after-interactive-callback'?: () => void;
}

interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => TurnstileWidgetId;
  reset: (widgetId: TurnstileWidgetId) => void;
  remove?: (widgetId: TurnstileWidgetId) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

/**
 * Cloudflare Turnstile 显式渲染组件：
 * - 默认使用 appearance="interaction-only"，正常浏览器静默完成验证、零视觉打扰；
 * - 遇到可疑环境自动浮现交互验证框；
 * - 通过 forwardRef 暴露 reset()（单次 Token 提交后必调）与 ensureToken()（手快点击时自动等待静默校验完成）。
 */
const TurnstileWidget = forwardRef<TurnstileWidgetHandle, TurnstileWidgetProps>(
  function TurnstileWidget(
    { siteKey, action, appearance = 'interaction-only', onTokenChange, className },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const widgetIdRef = useRef<TurnstileWidgetId | null>(null);
    const tokenRef = useRef('');
    const onTokenChangeRef = useRef(onTokenChange);
    const waitersRef = useRef<Array<(token: string) => void>>([]);
    const [scriptReady, setScriptReady] = useState(
      () => typeof window !== 'undefined' && Boolean(window.turnstile),
    );
    const [needsInteraction, setNeedsInteraction] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);

    useEffect(() => {
      onTokenChangeRef.current = onTokenChange;
    }, [onTokenChange]);

    const flushWaiters = useCallback((token: string) => {
      const pending = waitersRef.current.splice(0, waitersRef.current.length);
      for (const resolve of pending) {
        resolve(token);
      }
    }, []);

    const setResolvedToken = useCallback(
      (next: string) => {
        tokenRef.current = next;
        onTokenChangeRef.current(next);
        if (next) {
          flushWaiters(next);
        }
      },
      [flushWaiters],
    );

    const mountWidget = useCallback(() => {
      if (!containerRef.current || !window.turnstile || !siteKey) return;
      if (widgetIdRef.current !== null) return;
      try {
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          action,
          appearance,
          theme: 'auto',
          callback: (token: string) => {
            setNeedsInteraction(false);
            setLoadFailed(false);
            setResolvedToken(token);
          },
          'expired-callback': () => {
            setResolvedToken('');
          },
          'error-callback': () => {
            setLoadFailed(true);
            setResolvedToken('');
            flushWaiters('');
          },
          'before-interactive-callback': () => {
            setNeedsInteraction(true);
            // 触发用户手动交互时提前释放等待，让上层提示用户点击验证框
            flushWaiters('');
          },
          'after-interactive-callback': () => {
            setNeedsInteraction(false);
          },
        });
      } catch {
        setLoadFailed(true);
        flushWaiters('');
      }
    }, [action, appearance, flushWaiters, setResolvedToken, siteKey]);

    useEffect(() => {
      if (!scriptReady) return;
      mountWidget();
    }, [scriptReady, mountWidget]);

    useEffect(() => {
      return () => {
        if (widgetIdRef.current !== null && window.turnstile?.remove) {
          try {
            window.turnstile.remove(widgetIdRef.current);
          } catch {
            // 忽略卸载阶段的 Turnstile 内部清理异常
          }
        }
        widgetIdRef.current = null;
        tokenRef.current = '';
        flushWaiters('');
      };
    }, [flushWaiters]);

    useImperativeHandle(
      ref,
      () => ({
        reset() {
          tokenRef.current = '';
          onTokenChangeRef.current('');
          setNeedsInteraction(false);
          if (widgetIdRef.current !== null && window.turnstile) {
            try {
              window.turnstile.reset(widgetIdRef.current);
            } catch {
              // 忽略 reset 瞬时异常
            }
          }
        },
        async ensureToken(timeoutMs = 4000): Promise<string> {
          if (tokenRef.current) return tokenRef.current;
          if (loadFailed || needsInteraction) return '';

          return new Promise<string>((resolve) => {
            let settled = false;
            const done = (val: string) => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timer);
              resolve(val);
            };
            const timer = window.setTimeout(() => {
              done(tokenRef.current);
            }, timeoutMs);
            waitersRef.current.push(done);
          });
        },
      }),
      [loadFailed, needsInteraction],
    );

    const isCompactHidden = appearance === 'interaction-only' && !needsInteraction && !loadFailed;

    return (
      <div
        className={cn(
          'flex flex-col gap-1.5',
          isCompactHidden ? 'min-h-0 overflow-hidden' : 'pt-1',
          className,
        )}
      >
        <Script
          src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
          strategy="afterInteractive"
          onReady={() => {
            setLoadFailed(false);
            setScriptReady(true);
            mountWidget();
          }}
          onError={() => {
            setLoadFailed(true);
            flushWaiters('');
          }}
        />
        <div ref={containerRef} className={cn(isCompactHidden && 'h-0 overflow-hidden')} />
        {needsInteraction && !loadFailed && (
          <p className="text-[12px] text-[var(--ink-3)]">请点击上方人机安全验证框后继续操作。</p>
        )}
        {loadFailed && (
          <p className="flex items-center gap-1.5 text-[12px] text-[var(--err)]">
            <Icon icon="lucide:alert-circle" width={13} height={13} className="shrink-0" aria-hidden="true" />
            <span>人机安全验证组件加载失败，请检查网络或刷新重试。</span>
          </p>
        )}
      </div>
    );
  },
);

export default TurnstileWidget;
