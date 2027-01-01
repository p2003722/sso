'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import M3TextField from '@/components/ui/M3TextField';
import Button from '@/components/ui/Button';
import { useBranding } from '@/contexts/BrandingContext';
import { useAuth } from '@/hooks/useAuth';

interface SetupStatusResp {
  needs_setup: boolean;
  require_token: boolean;
}

/**
 * 首次启动可视化初始化向导（/setup）：
 * - 仅在数据库尚无任何用户时开放
 * - 无论本机还是远程访问，均需输入服务端 data/setup_token.txt 中的一次性引导令牌（防反代与 rewrites 绕过）
 * - 内置超级管理员用户名固定为 admin，确保与超管保护策略契约一致
 */
export default function SetupWizardPage() {
  const router = useRouter();
  const { refreshBranding } = useBranding();
  const { refreshUser } = useAuth();

  const [checking, setChecking] = useState(true);
  const [requireToken, setRequireToken] = useState(true);
  const [setupToken, setSetupToken] = useState('');
  const [email, setEmail] = useState('admin@example.com');
  const [displayName, setDisplayName] = useState('Administrator');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [brandName, setBrandName] = useState('SSO 账号');
  const [siteTitle, setSiteTitle] = useState('统一身份认证中心');
  const [frontendURL, setFrontendURL] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!cancelled && typeof window !== 'undefined') {
          setFrontendURL(window.location.origin);
        }
        const res = await fetch('/api/setup/status', { cache: 'no-store' });
        if (!res.ok) {
          if (!cancelled) setError('无法获取系统初始化状态，请确认后端服务已正常启动。');
          return;
        }
        const data = (await res.json()) as SetupStatusResp;
        if (!cancelled) {
          if (!data.needs_setup) {
            router.replace('/login');
            return;
          }
          setRequireToken(Boolean(data.require_token));
        }
      } catch {
        if (!cancelled) setError('连接后端服务失败，请稍后重试。');
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    if (requireToken && !setupToken.trim()) {
      setError('请输入服务端生成的初始化引导令牌（Setup Token）。');
      return;
    }
    if (!email.trim() || !email.includes('@')) {
      setError('请输入有效的管理员邮箱地址。');
      return;
    }
    if (password.length < 8) {
      setError('管理员密码长度至少 8 位，且需包含大小写字母、数字、特殊字符中的至少 3 类。');
      return;
    }
    if (password !== confirmPassword) {
      setError('两次输入的密码不一致。');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/setup/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          setup_token: setupToken.trim(),
          email: email.trim(),
          display_name: displayName.trim() || 'Administrator',
          password,
          brand_name: brandName.trim(),
          site_title: siteTitle.trim(),
          frontend_url: frontendURL.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || '系统初始化失败，请检查输入信息后重试。');
        return;
      }

      await Promise.allSettled([refreshBranding(), refreshUser()]);
      router.replace('/admin');
    } catch {
      setError('网络请求异常，请确认后端服务连接正常。');
    } finally {
      setSubmitting(false);
    }
  };

  if (checking) {
    return (
      <div className="animate-fade-in-up flex min-h-[280px] w-full flex-col items-center justify-center gap-3 text-[var(--ink-2)]">
        <Icon icon="lucide:loader-2" width={24} height={24} className="animate-spin text-[var(--accent)]" />
        <span className="text-[13.5px]">正在检测系统初始化状态…</span>
      </div>
    );
  }

  return (
    <div className="animate-fade-in-up flex w-full min-w-0 flex-col">
      <div className="mb-4 rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--ink-2)]">
        内置超管账号 <span className="font-mono font-medium text-[var(--ink-1)]">admin</span>{' '}
        拥有系统最高权限。完成初始化后，建议在管理后台另建日常个人账号，将超管账号仅用于关键变更。
      </div>

      {error && (
        <div
          role="alert"
          className="mb-4 flex items-start gap-2 rounded-[var(--rad-sm)] border border-[var(--err)]/30 bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]"
        >
          <Icon icon="lucide:alert-circle" width={16} height={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
        {requireToken && (
          <div className="flex flex-col gap-1.5">
            <M3TextField
              label="初始化引导令牌 (Setup Token)"
              value={setupToken}
              onChange={(e) => setSetupToken(e.target.value)}
              placeholder="请粘贴一次性引导令牌"
              required
            />
            <p className="text-[11.5px] leading-relaxed text-[var(--ink-3)]">
              读取方式：本地运行可执行{' '}
              <code className="rounded bg-[var(--bg-sunken)] px-1 py-0.5 font-mono text-[11px] text-[var(--ink-2)]">
                cat data/setup_token.txt
              </code>
              ；Docker 部署可执行{' '}
              <code className="rounded bg-[var(--bg-sunken)] px-1 py-0.5 font-mono text-[11px] text-[var(--ink-2)]">
                docker exec sso-server cat /app/data/setup_token.txt
              </code>
              。
            </p>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <M3TextField
            label="管理员邮箱"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="admin@example.com"
            required
          />
          <M3TextField
            label="显示名称"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Administrator"
          />
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <M3TextField
            label="超管密码"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="至少 8 位，含 3 类字符"
            required
          />
          <M3TextField
            label="确认密码"
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="再次输入密码"
            required
          />
        </div>

        <div className="my-1 border-t border-[var(--border-hairline)] pt-3">
          <div className="mb-3 text-[12px] font-medium text-[var(--ink-3)]">
            基础站点品牌（可选，后续可在管理后台随时热更新）
          </div>
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <M3TextField
              label="品牌简称"
              value={brandName}
              onChange={(e) => setBrandName(e.target.value)}
              placeholder="例如：MyLab 账号"
            />
            <M3TextField
              label="站点标题"
              value={siteTitle}
              onChange={(e) => setSiteTitle(e.target.value)}
              placeholder="例如：统一身份认证中心"
            />
          </div>
          <div className="mt-3.5">
            <M3TextField
              label="公网访问地址 (Frontend URL)"
              value={frontendURL}
              onChange={(e) => setFrontendURL(e.target.value)}
              placeholder="https://sso.example.com"
            />
          </div>
        </div>

        <Button type="submit" variant="primary" size="lg" loading={submitting} disabled={submitting} className="mt-2 w-full">
          {submitting ? '正在完成初始化…' : '完成初始化并进入控制台'}
        </Button>
      </form>
    </div>
  );
}
