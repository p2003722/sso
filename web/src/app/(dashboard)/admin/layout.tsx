'use client';

import { useAuth } from '@/hooks/useAuth';
import Spinner from '@/components/ui/Spinner';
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
    return (
      <div className="flex min-h-[60dvh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  // If not logged in, show spinner while redirecting in useEffect
  if (!user) {
    return (
      <div className="flex min-h-[60dvh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  // If logged in but not an admin, trigger not-found
  if (!isAdmin) {
    notFound();
  }

  return <>{children}</>;
}
