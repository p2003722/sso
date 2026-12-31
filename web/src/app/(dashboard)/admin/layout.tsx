'use client';

import { useAuth } from '@/hooks/useAuth';
import AdminDashboardSkeleton from '@/components/skeleton/AdminDashboardSkeleton';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, loading, isAdmin } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !user) {
      const currentPath = typeof window !== 'undefined' ? window.location.pathname + window.location.search : '';
      router.replace(`/login?redirect=${encodeURIComponent(currentPath)}`);
    } else if (!loading && user && !isAdmin) {
      window.dispatchEvent(new CustomEvent('sso:toast', { detail: { message: '您没有访问管理后台的权限', type: 'error' } }));
      router.replace('/home');
    }
  }, [user, loading, isAdmin, router]);

  if (loading || !user) {
    return <AdminDashboardSkeleton />;
  }
  if (!isAdmin) {
    return null;
  }

  return <>{children}</>;
}
