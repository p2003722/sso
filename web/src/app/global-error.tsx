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

  const themeScript = `(function(){try{var m=localStorage.getItem('sso_theme');var d=m==='dark'||((!m||m==='system')&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d)document.documentElement.classList.add('ge-dark');}catch(e){}})();`;

  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <style>{`
          .ge-body { margin: 0; min-height: 100dvh; display: flex; align-items: center; justify-content: center; background: #f0f4f9; color: #1f1f1f; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; padding: calc(24px + env(safe-area-inset-top, 0px)) 24px calc(24px + env(safe-area-inset-bottom, 0px)); box-sizing: border-box; }
          .ge-card { width: 100%; max-width: 420px; background: #ffffff; border-radius: 24px; padding: 32px 28px; text-align: center; box-shadow: 0 4px 20px rgba(0, 0, 0, 0.06); }
          .ge-desc { margin: 0 0 22px; font-size: 14px; line-height: 1.6; color: #444746; }
          .ge-primary { height: 40px; padding: 0 22px; border-radius: 9999px; border: none; background: #0b57d0; color: #ffffff; font-size: 14px; font-weight: 500; cursor: pointer; }
          .ge-secondary { display: inline-flex; align-items: center; height: 40px; padding: 0 22px; border-radius: 9999px; border: 1px solid #c4c7c5; background: transparent; color: #1f1f1f; font-size: 14px; font-weight: 500; cursor: pointer; }
          .ge-dark .ge-body { background: #0f1012; color: #e3e3e3; }
          .ge-dark .ge-card { background: #191a1c; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.08); }
          .ge-dark .ge-desc { color: #c4c7c5; }
          .ge-dark .ge-primary { background: #a8c7fa; color: #062e6f; }
          .ge-dark .ge-secondary { border-color: #3a3d44; color: #e3e3e3; }
        `}</style>
      </head>
      <body className="ge-body">
        <div className="ge-card">
          <h1 style={{ margin: '0 0 10px', fontSize: '20px', fontWeight: 600 }}>
            服务暂时遇到异常
          </h1>
          <p className="ge-desc">
            页面未能正常加载，请刷新或返回首页重试。
            {error.digest ? `（编号：${error.digest}）` : ''}
          </p>
          <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
            <button type="button" onClick={reset} className="ge-primary">
              重新加载
            </button>
            <button
              type="button"
              onClick={() => {
                window.location.assign('/');
              }}
              className="ge-secondary"
            >
              返回首页
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
