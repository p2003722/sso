'use client';

import { useState, useEffect, Suspense, type FormEvent } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Spinner from '@/components/ui/Spinner';
import { useAuth } from '@/hooks/useAuth';
import { validateRedirect, navigateAfterAuth } from '@/lib/utils';

function RecoverAccountContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { refreshUser } = useAuth();

  const userId = searchParams.get('user_id') || '';
  const username = searchParams.get('username') || '';
  const tempToken = searchParams.get('temp_token') || '';
  const redirect = searchParams.get('redirect') || '';

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    if (!userId) {
      setError('参数无效，缺少用户 ID');
    } else if (!tempToken) {
      setError('缺少有效的验证凭证，请返回登录页重新验证身份');
    }
  }, [userId, tempToken]);

  const handleRecover = async (e: FormEvent) => {
    e.preventDefault();
    if (!userId || !tempToken) {
      setError('参数无效，无法进行恢复');
      return;
    }

    setError('');
    setLoading(true);

    try {
      const res = await fetch('/api/auth/recover-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId, temp_token: tempToken }),
        credentials: 'include',
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '恢复账号失败，请重试');
      }

      setSuccess('您的账号注销申请已成功撤销，正在登录…');
      await refreshUser();

      setTimeout(() => {
        navigateAfterAuth(router, validateRedirect(redirect), { fromLogin: true });
      }, 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请稍后重试');
      setLoading(false);
    }
  };

  const isInvalid = !userId || !tempToken;

  return (
    <div className="w-full">
      <h1 className="text-[28px] font-semibold leading-[1.22] tracking-[-0.01em] text-[var(--ink-1)]">
        找回并恢复账号
      </h1>
      <p className="mt-1.5 mb-5 text-[14.5px] text-[var(--ink-2)]">
        账号：<span className="font-semibold text-[var(--ink-1)]">{username || '未知用户'}</span>
      </p>

      <div className="mb-5 rounded-[var(--rad-md)] border border-[var(--warn)]/25 bg-[var(--warn-soft)] px-4 py-3 text-[13px] leading-relaxed text-[var(--warn)]">
        <div className="mb-1 flex items-center gap-1.5 font-semibold">
          <Icon icon="lucide:info" width={15} height={15} />
          <span>提示</span>
        </div>
        您的账号正处于注销冷静期中，可在注销申请提交 24 小时内随时找回并恢复使用。
      </div>

      {error && (
        <div className="mb-4 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]">
          {error}
        </div>
      )}

      {success && (
        <div className="mb-4 rounded-[var(--rad-md)] border border-[var(--ok)]/25 bg-[var(--ok-soft)] px-3.5 py-2.5 text-[13px] text-[var(--ok)]">
          {success}
        </div>
      )}

      {!success && (
        <form onSubmit={handleRecover} className="flex flex-col gap-4">
          {!isInvalid ? (
            <div className="py-3 text-center">
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                <Icon icon="lucide:shield-check" width={28} height={28} />
              </div>
              <p className="mb-5 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                已成功验证您的身份。
                <br />
                点击下方按钮即可一键撤销注销申请并登录。
              </p>
              <Button type="submit" variant="primary" fullWidth size="lg" loading={loading}>
                一键恢复账号并登录
              </Button>
            </div>
          ) : (
            <div className="py-3 text-center">
              <p className="mb-4 text-[13.5px] text-[var(--ink-2)]">
                无法恢复账号。请确保您从登录页面跳转而来。
              </p>
            </div>
          )}

          <div className="mt-4 text-center text-[13.5px]">
            <Link href="/login" className="font-medium text-[var(--accent)] hover:underline">
              返回登录
            </Link>
          </div>
        </form>
      )}
    </div>
  );
}

export default function RecoverAccountPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-[200px] w-full items-center justify-center">
          <Spinner size="lg" />
        </div>
      }
    >
      <RecoverAccountContent />
    </Suspense>
  );
}
