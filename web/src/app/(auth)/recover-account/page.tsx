'use client';

import { useState, useEffect, useRef, Suspense, type FormEvent } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Skeleton from '@/components/ui/Skeleton';
import { useAuth } from '@/hooks/useAuth';
import {
  useAuthCard,
  waitMinTransition,
  AuthTransitionLink,
} from '@/contexts/AuthCardContext';
import {
  AUTH_FLOW_KEYS,
  clearAuthTempFlow,
  loadAuthTempFlow,
  saveAuthTempFlow,
  stripSensitiveQueryParams,
} from '@/lib/auth-flow-storage';
import { buildLoginBackHref, validateRedirect, navigateAfterAuth } from '@/lib/utils';

function RecoverAccountContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { refreshUser } = useAuth();
  const { setBusy, setHeaderOverride } = useAuthCard();

  const [flowState] = useState(() => {
    const urlToken = searchParams.get('temp_token') || '';
    const urlUserId = searchParams.get('user_id') || '';
    const urlUsername = searchParams.get('username') || '';
    const urlRedirect = searchParams.get('redirect') || '';
    const urlAddAccount =
      searchParams.get('add_account') === '1' || searchParams.get('add_account') === 'true';

    if (urlToken) {
      saveAuthTempFlow(AUTH_FLOW_KEYS.RECOVER_ACCOUNT, {
        user_id: urlUserId,
        username: urlUsername,
        temp_token: urlToken,
        redirect: urlRedirect,
        add_account: urlAddAccount ? '1' : undefined,
      });
      return {
        userId: urlUserId,
        username: urlUsername,
        tempToken: urlToken,
        redirect: urlRedirect,
        isAddAccount: urlAddAccount,
      };
    }

    const stored = loadAuthTempFlow(AUTH_FLOW_KEYS.RECOVER_ACCOUNT);
    return {
      userId: urlUserId || stored?.user_id || '',
      username: urlUsername || stored?.username || '',
      tempToken: stored?.temp_token || '',
      redirect: urlRedirect || stored?.redirect || '',
      isAddAccount: urlAddAccount || stored?.add_account === '1',
    };
  });

  const { userId, username, tempToken, redirect, isAddAccount } = flowState;
  const loginBackHref = buildLoginBackHref({ redirect, addAccount: isAddAccount });
  const redirectTimerRef = useRef<number | null>(null);

  useEffect(() => {
    stripSensitiveQueryParams(['temp_token', 'user_id']);
    return () => {
      if (redirectTimerRef.current !== null) {
        window.clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(() => {
    if (!userId) return '参数无效，缺少用户 ID';
    if (!tempToken) return '缺少有效的验证凭证，请返回登录页重新验证身份';
    return '';
  });
  const [success, setSuccess] = useState('');

  useEffect(() => {
    setHeaderOverride({
      title: '恢复账号',
      subtitle: '撤销待注销申请并恢复您的统一账号',
      accountChip: username
        ? {
            label: username,
            name: username,
          }
        : null,
    });
  }, [setHeaderOverride, username]);

  const handleRecover = async (e: FormEvent) => {
    e.preventDefault();
    if (!userId || !tempToken) {
      setError('参数无效，无法进行恢复');
      return;
    }

    setError('');
    setLoading(true);
    setBusy(true);

    try {
      const res = await waitMinTransition(
        fetch('/api/auth/recover-account', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user_id: userId,
            temp_token: tempToken,
            ...(redirect ? { redirect } : {}),
          }),
          credentials: 'include',
        }),
        2000,
      );

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '恢复账号失败，请重试');
      }

      clearAuthTempFlow(AUTH_FLOW_KEYS.RECOVER_ACCOUNT);
      setBusy(false);

      if (data.requires_2fa_setup && data.user_id && data.temp_token) {
        saveAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR_SETUP, {
          user_id: data.user_id,
          temp_token: data.temp_token,
          redirect,
          add_account: isAddAccount ? '1' : undefined,
        });
        setSuccess('账号已恢复，正在前往两步验证设置…');
        redirectTimerRef.current = window.setTimeout(() => {
          router.push('/2fa/setup');
        }, 250);
        return;
      }
      if (data.requires_2fa && data.user_id && data.temp_token) {
        saveAuthTempFlow(AUTH_FLOW_KEYS.TWO_FACTOR, {
          user_id: data.user_id,
          temp_token: data.temp_token,
          redirect,
          add_account: isAddAccount ? '1' : undefined,
        });
        setSuccess('账号已恢复，正在前往两步验证…');
        redirectTimerRef.current = window.setTimeout(() => {
          router.push('/2fa');
        }, 250);
        return;
      }

      setSuccess('您的账号注销申请已成功撤销，正在登录…');
      if (!data.app_auth_flow) {
        await refreshUser();
      }

      redirectTimerRef.current = window.setTimeout(() => {
        navigateAfterAuth(router, validateRedirect(redirect), { fromLogin: true });
      }, 250);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请稍后重试');
      setBusy(false);
      setLoading(false);
    }
  };

  const isInvalid = !userId || !tempToken;

  return (
    <form onSubmit={handleRecover} noValidate className="flex flex-1 flex-col justify-between">
      <div className="flex flex-col gap-4">
        <div className="flex items-start gap-3 rounded-[var(--rad-lg)] bg-[var(--warn-soft)]/85 px-4 py-3.5 text-[13.5px] leading-[1.6] text-[var(--warn)]">
          <Icon icon="lucide:info" width={18} height={18} className="mt-0.5 shrink-0" />
          <span>
            您的账号正处于注销冷静期中，可在申请提交 24 小时内随时撤销注销并恢复正常使用。
          </span>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
          >
            <Icon icon="lucide:alert-circle" width={16} height={16} className="shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div className="flex items-center gap-2 rounded-[var(--rad-md)] border border-[var(--ok)]/25 bg-[var(--ok-soft)] px-3.5 py-2.5 text-[13px] text-[var(--ok)]">
            <Icon icon="lucide:check-circle-2" width={16} height={16} className="shrink-0" />
            <span>{success}</span>
          </div>
        )}

        {!success && !isInvalid && (
          <p className="text-[14px] leading-[1.65] text-[var(--ink-2)]">
            已验证您的账号归属。点击右下角「恢复并登录」即可立即撤销注销申请并进入账号中心。
          </p>
        )}
      </div>

      {!success && (
        <div className="mt-auto flex flex-wrap items-center justify-end gap-5 pt-8">
          <AuthTransitionLink
            href={loginBackHref}
            direction="backward"
            onClick={() => clearAuthTempFlow(AUTH_FLOW_KEYS.RECOVER_ACCOUNT)}
            className="rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55"
          >
            返回登录
          </AuthTransitionLink>

          {!isInvalid && (
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={loading}
              className="h-10 min-w-[88px] px-6"
            >
              恢复并登录
            </Button>
          )}
        </div>
      )}
    </form>
  );
}

export default function RecoverAccountPage() {
  return (
    <Suspense
      fallback={
        <div aria-busy="true" className="flex flex-1 flex-col gap-4 py-2">
          <span className="sr-only" role="status">
            正在加载恢复页面…
          </span>
          <Skeleton variant="rectangular" width="100%" height="72px" borderRadius="16px" />
          <Skeleton variant="text" width="76%" height="14px" />
          <div className="mt-2 flex justify-end gap-3">
            <Skeleton variant="rectangular" width="84px" height="40px" borderRadius="9999px" />
            <Skeleton variant="rectangular" width="108px" height="40px" borderRadius="9999px" />
          </div>
        </div>
      }
    >
      <RecoverAccountContent />
    </Suspense>
  );
}
