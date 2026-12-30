import Skeleton from '@/components/ui/Skeleton';

/**
 * 根级中性加载骨架屏（避免公开页/登录页闪烁后台侧边栏外壳）
 */
export default function Loading() {
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[var(--bg-canvas)] px-4"
    >
      <span className="sr-only" role="status">
        正在加载页面…
      </span>
      <div className="w-full max-w-[440px] space-y-4">
        <Skeleton variant="circular" width="40px" height="40px" className="mx-auto" />
        <Skeleton variant="text" width="52%" height="22px" className="mx-auto" />
        <Skeleton variant="rectangular" width="100%" height="120px" borderRadius="20px" />
      </div>
    </div>
  );
}
