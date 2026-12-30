'use client';

import { useEffect } from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('捕获全局根错误:', error);
  }, [error]);

  return (
    <html lang="zh-CN">
      <body
        style={{
          margin: 0,
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#f0f4f9',
          color: '#1f1f1f',
          fontFamily:
            'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
          padding: '24px',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: '420px',
            background: '#ffffff',
            borderRadius: '24px',
            padding: '32px 28px',
            textAlign: 'center',
            boxShadow: '0 4px 20px rgba(0, 0, 0, 0.06)',
          }}
        >
          <h1 style={{ margin: '0 0 10px', fontSize: '20px', fontWeight: 600 }}>
            服务暂时遇到异常
          </h1>
          <p style={{ margin: '0 0 22px', fontSize: '14px', lineHeight: 1.6, color: '#444746' }}>
            页面未能正常加载，请刷新或返回首页重试。
            {error.digest ? `（编号：${error.digest}）` : ''}
          </p>
          <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={reset}
              style={{
                height: '40px',
                padding: '0 22px',
                borderRadius: '9999px',
                border: 'none',
                backgroundColor: '#0b57d0',
                color: '#ffffff',
                fontSize: '14px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              重新加载
            </button>
            <button
              type="button"
              onClick={() => {
                window.location.assign('/');
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                height: '40px',
                padding: '0 22px',
                borderRadius: '9999px',
                border: '1px solid #c4c7c5',
                backgroundColor: 'transparent',
                color: '#1f1f1f',
                fontSize: '14px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              返回首页
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
