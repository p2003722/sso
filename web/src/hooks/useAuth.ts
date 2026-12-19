'use client';

import { useAuthContext } from '@/contexts/AuthContext';

/**
 * useAuth hook - delegates to AuthContext.
 * Provides user, loading, isAuthenticated, isAdmin, login, logout, refreshUser.
 */
export function useAuth() {
  return useAuthContext();
}
