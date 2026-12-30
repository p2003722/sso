'use client';

import { useState, useEffect, useSyncExternalStore } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';

const subscribeNoop = () => () => {};
const getIsWeChatSnapshot = () => /MicroMessenger/i.test(window.navigator.userAgent);
const getIsWeChatServerSnapshot = (): boolean | null => null;
const getIsMobileSnapshot = () =>
  /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(window.navigator.userAgent);
const getIsMobileServerSnapshot = () => false;
const getCurrentUrlSnapshot = () => window.location.href;
const getCurrentUrlServerSnapshot = () => '';

interface WeChatSeamlessGuideProps {
  redirectUrl?: string;
  onSwitchToPasswordLogin?: () => void;
}

export default function WeChatSeamlessGuide({
  redirectUrl = '',
  onSwitchToPasswordLogin,
}: WeChatSeamlessGuideProps) {
  const isWeChat = useSyncExternalStore(
    subscribeNoop,
    getIsWeChatSnapshot,
    getIsWeChatServerSnapshot,
  );
  const isMobile = useSyncExternalStore(
    subscribeNoop,
    getIsMobileSnapshot,
    getIsMobileServerSnapshot,
  );
  const currentUrl = useSyncExternalStore(
    subscribeNoop,
    getCurrentUrlSnapshot,
    getCurrentUrlServerSnapshot,
  );
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);

  useEffect(() => {
    if (!isWeChat) return;
    const timer = setTimeout(() => {
      const targetRedirect = redirectUrl || window.location.href;
      window.location.assign(
        `/api/social/wechat_mp/authorize?redirect=${encodeURIComponent(targetRedirect)}&seamless=1`,
      );
    }, 300);
    return () => clearTimeout(timer);
  }, [isWeChat, redirectUrl]);

  const handleCopyLink = async () => {
    setCopyError(false);
    let ok = false;
    const urlToCopy = currentUrl || (typeof window !== 'undefined' ? window.location.href : '');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(urlToCopy);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = urlToCopy;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        ok = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 3000);
    } else {
      setCopyError(true);
      window.setTimeout(() => setCopyError(false), 3500);
    }
  };

  if (isWeChat) {
    return (
      <div className="flex flex-col items-center justify-center gap-5 px-6 py-10 text-center">
        <div className="flex h-[72px] w-[72px] items-center justify-center rounded-[var(--rad-lg)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]">
          <Icon icon="simple-icons:wechat" width={36} height={36} style={{ color: 'var(--brand-wechat)' }} />
        </div>

        <div>
          <h2 className="text-[18px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
            微信无感登录中
          </h2>
          <p className="mt-2 text-[14px] leading-relaxed text-[var(--ink-2)]">
            已检测到微信环境，正在完成免密授权…
          </p>
        </div>

        <Button
          type="button"
          variant="primary"
          className="mt-2 w-full max-w-[260px]"
          onClick={() => {
            const targetRedirect = redirectUrl || window.location.href;
            window.location.href = `/api/social/wechat_mp/authorize?redirect=${encodeURIComponent(targetRedirect)}&seamless=1`;
          }}
        >
          如未自动跳转，点击直接进入
        </Button>
      </div>
    );
  }

  if (isMobile) {
    return (
      <div className="flex w-full flex-col items-center gap-5 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-[var(--rad-lg)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)]">
          <Icon icon="simple-icons:wechat" width={32} height={32} style={{ color: 'var(--brand-wechat)' }} />
        </div>

        <div>
          <h2 className="text-[20px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
            请在微信中打开此页面
          </h2>
          <p className="mx-auto mt-2 max-w-[320px] text-[14px] leading-relaxed text-[var(--ink-2)]">
            当前活动支持微信免密无感登录，请复制下方链接并在微信内置浏览器中访问。
          </p>
        </div>

        <div className="w-full rounded-[var(--rad-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-left">
          <div className="truncate font-mono text-[12px] text-[var(--ink-2)]">
            {currentUrl || '加载链接中…'}
          </div>
        </div>

        <div className="flex w-full flex-col gap-2.5">
          <Button type="button" variant="primary" size="lg" fullWidth onClick={handleCopyLink}>
            <Icon icon={copied ? 'lucide:circle-check' : 'lucide:copy'} width={17} height={17} />
            <span>{copied ? '链接已复制到剪贴板' : '一键复制活动链接'}</span>
          </Button>

          {copied && (
            <div className="flex items-center justify-center gap-1.5 py-1 text-[13px] font-medium text-[var(--ok)]">
              <Icon icon="lucide:circle-check" width={14} height={14} />
              <span>已复制，请发送给微信好友或「文件传输助手」打开</span>
            </div>
          )}
          {copyError && (
            <div role="alert" className="flex items-center justify-center gap-1.5 py-1 text-[13px] font-medium text-[var(--err)]">
              <Icon icon="lucide:alert-circle" width={14} height={14} />
              <span>复制失败，请手动长按上方链接复制</span>
            </div>
          )}
        </div>

        {onSwitchToPasswordLogin && (
          <button
            type="button"
            onClick={onSwitchToPasswordLogin}
            className="cursor-pointer px-3 py-1.5 text-[13px] text-[var(--ink-3)] underline underline-offset-4 hover:text-[var(--ink-1)]"
          >
            使用 SSO 账号密码登录
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col items-center gap-5 text-center">
      <div>
        <h2 className="text-[18px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
          微信扫一扫快速参与
        </h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--ink-2)]">
          请使用手机微信扫码，在微信内置浏览器中免密参与
        </p>
      </div>

      {/* 二维码底座：纯白为扫码识别的功能性底色 */}
      <div className="flex items-center justify-center rounded-[var(--rad-md)] border border-[var(--border-default)] bg-white p-4">
        {currentUrl ? (
          <QRCodeSVG value={currentUrl} size={180} level="M" />
        ) : (
          <div className="flex h-[180px] w-[180px] items-center justify-center">
            <span className="text-[13px] text-[var(--ink-3)]">正在生成二维码…</span>
          </div>
        )}
      </div>

      <div className="flex w-full flex-col gap-2.5">
        <Button type="button" variant="primary" size="lg" fullWidth onClick={handleCopyLink}>
          <Icon icon={copied ? 'lucide:circle-check' : 'lucide:copy'} width={16} height={16} />
          <span>{copied ? '已复制活动链接到剪贴板' : '复制活动链接'}</span>
        </Button>

        {onSwitchToPasswordLogin && (
          <button
            type="button"
            onClick={onSwitchToPasswordLogin}
            className="cursor-pointer px-3 py-1.5 text-[13px] text-[var(--ink-3)] underline underline-offset-4 hover:text-[var(--ink-1)]"
          >
            切换至账号密码登录
          </button>
        )}
      </div>
    </div>
  );
}
