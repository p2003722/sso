'use client';

import { useAuth } from '@/hooks/useAuth';
import AdminDashboardSkeleton from '@/components/skeleton/AdminDashboardSkeleton';
import { notFound, useRouter } from 'next/navigation';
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
      // If loading is finished and user is not logged in, redirect to login page
      const currentPath = typeof window !== 'undefined' ? window.location.pathname + window.location.search : '';
      router.replace(`/login?redirect=${encodeURIComponent(currentPath)}`);
    }
  }, [user, loading, router]);

  if (loading) {
    return <AdminDashboardSkeleton />;
  }

  // If not logged in, show skeleton while redirecting in useEffect
  if (!user) {
    return <AdminDashboardSkeleton />;
  }

  // If logged in but not an admin, trigger not-found
  if (!isAdmin) {
    notFound();
  }

  return <>{children}</>;
}
