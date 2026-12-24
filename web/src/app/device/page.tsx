'use client';

import { useState, useEffect, useCallback, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import Card from '@/components/ui/Card';
import Spinner from '@/components/ui/Spinner';
import { useAuth } from '@/hooks/useAuth';
import { devError } from '@/lib/utils';

interface DeviceVerifyInfo {
  user_code: string;
  app_name: string;
  scopes: string[];
  status: string;
  expires_at: string;
}

const scopeLabels: Record<string, string> = {
  openid: '基本身份信息',
  profile: '个人资料（昵称、头像）',
  email: '邮箱地址',
  phone: '手机号码',
  offline_access: '离线访问权限',
};

function DeviceContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [userCode, setUserCode] = useState(searchParams.get('user_code') || '');
  const [info, setInfo] = useState<DeviceVerifyInfo | null>(null);
  const [fetching, setFetching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<'approved' | 'denied' | null>(null);

  const lookup = useCallback(async (code: string) => {
    setError(null);
    setInfo(null);
    setFetching(true);
    try {
      const res = await fetch(`/api/oauth/device/verify?user_code=${encodeURIComponent(code)}`, {
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data.error === '请求不存在或已过期' ? '设备码无效或已过期，请在设备上重新发起' : data.error || '查询失败',
        );
      }
      if (data.status !== 'pending') {
        throw new Error(data.status === 'approved' ? '该设备码已被授权' : '该设备码已被处理');
      }
      setInfo(data);
    } catch (err: unknown) {
      devError('设备码查询失败:', err);
      setError(err instanceof Error ? err.message : '查询失败');
    } finally {
      setFetching(false);
    }
  }, []);

  useEffect(() => {
    if (!authLoading && !user) {
      const back = '/device' + (userCode ? `?user_code=${encodeURIComponent(userCode)}` : '');
      router.replace(`/login?redirect=${encodeURIComponent(back)}`);
    }
  }, [authLoading, user, router, userCode]);

  useEffect(() => {
    const code = searchParams.get('user_code');
    if (code && user) {
      const timer = setTimeout(() => {
        void lookup(code);
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [searchParams, user, lookup]);

  const normalize = (raw: string) => {
    const up = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (up.length > 4) return up.slice(0, 4) + '-' + up.slice(4, 8);
    return up;
  };

  const submit = async (action: 'approve' | 'deny') => {
    if (!info) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/oauth/device/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ user_code: info.user_code }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '操作失败');
      setResult(action === 'approve' ? 'approved' : 'denied');
    } catch (err: unknown) {
      devError('设备授权操作失败:', err);
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  if (authLoading || !user) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--labs-paper)]">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--labs-paper)] px-4 py-8">
      <Card variant="elevated" padding="lg" className="anim-page-in w-full max-w-[440px] rounded-[var(--rad-xl)]">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-[var(--rad-lg-inner)] bg-[var(--accent-soft)] text-[var(--accent)]">
            <Icon icon="lucide:monitor" width={26} height={26} />
          </div>
          <h1 className="text-[22px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
            设备登录授权
          </h1>
          <p className="mt-1.5 text-[13.5px] text-[var(--ink-2)]">
            确认下方设备码与您的终端或 Agent 显示一致
          </p>
        </div>

        {result ? (
          <div className="py-5 text-center">
            <div
              className={
                result === 'approved'
                  ? 'mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--ok-soft)] text-[var(--ok)]'
                  : 'mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--err-soft)] text-[var(--err)]'
              }
            >
              <Icon
                icon={result === 'approved' ? 'lucide:check-circle-2' : 'lucide:ban'}
                width={24}
                height={24}
              />
            </div>
            <p className="text-[15px] font-semibold text-[var(--ink-1)]">
              {result === 'approved' ? '已授权，请回到您的设备继续' : '已拒绝该设备的登录请求'}
            </p>
            <p className="mt-1.5 text-[13px] text-[var(--ink-3)]">您可以安全关闭此页面</p>
          </div>
        ) : info ? (
          <div>
            <div className="mb-4 rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-4 text-center">
              <div className="text-[12px] text-[var(--ink-3)]">申请接入的应用</div>
              <div className="mt-1 text-[16px] font-semibold text-[var(--ink-1)]">{info.app_name}</div>
              <div className="tnum mt-3 font-mono text-[26px] font-bold tracking-[0.2em] text-[var(--accent)]">
                {info.user_code}
              </div>
            </div>

            <div className="mb-5">
              <div className="mb-2 text-[13px] font-semibold text-[var(--ink-1)]">该设备将获得以下权限：</div>
              <div className="divide-y divide-[var(--border-hairline)] rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5">
                {info.scopes.map((s) => (
                  <div key={s} className="flex items-center gap-2 py-2.5 text-[13px] text-[var(--ink-2)]">
                    <Icon icon="lucide:check-circle-2" width={15} height={15} className="shrink-0 text-[var(--ok)]" />
                    <span>{scopeLabels[s] || s}</span>
                  </div>
                ))}
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="mb-3 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2 text-center text-[13px] text-[var(--err)]"
              >
                {error}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <Button variant="secondary" shape="pill" fullWidth onClick={() => submit('deny')} disabled={submitting}>
                拒绝
              </Button>
              <Button variant="primary" shape="pill" fullWidth onClick={() => submit('approve')} loading={submitting} disabled={submitting}>
                确认授权
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Input
              label="设备码 (User Code)"
              name="user_code"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="characters"
              enterKeyHint="go"
              value={userCode}
              onChange={(e) => setUserCode(normalize(e.target.value))}
              placeholder="XXXX-XXXX"
              maxLength={9}
              className="tnum text-center font-mono text-[18px] tracking-[0.15em]"
            />
            {error && (
              <div
                role="alert"
                className="my-3 rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2 text-center text-[13px] text-[var(--err)]"
              >
                {error}
              </div>
            )}
            <Button
              variant="primary"
              fullWidth
              className="mt-4"
              onClick={() => lookup(userCode)}
              loading={fetching}
              disabled={fetching || userCode.replace(/-/g, '').length !== 8}
            >
              查询设备码
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}

export default function DevicePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--labs-paper)]">
          <Spinner />
        </div>
      }
    >
      <DeviceContent />
    </Suspense>
  );
}
