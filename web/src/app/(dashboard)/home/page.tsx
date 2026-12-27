'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { useAuth } from '@/hooks/useAuth';
import Avatar from '@/components/ui/Avatar';
import AvatarCropper from '@/components/ui/AvatarCropper';
import Button from '@/components/ui/Button';
import Spinner from '@/components/ui/Spinner';
import Toast from '@/components/ui/Toast';
import AccountHomeSkeleton from '@/components/skeleton/AccountHomeSkeleton';
import { readPageCache, writePageCache } from '@/lib/page-cache';
import type { Passkey } from '@/types';

interface HomeCacheData {
  profile: ProfileSummary | null;
  passkeys: Passkey[];
}

interface ProfileSummary {
  display_name?: string;
  username?: string;
  email?: string;
  phone?: string;
  avatar_url?: string;
  has_password?: boolean;
  email_verified?: boolean;
  phone_verified?: boolean;
  two_factor_enabled?: boolean;
  two_factor_mode?: string;
}

const QUICK_CHIPS = [
  { href: '/profile', label: '个人信息' },
  { href: '/security', label: '安全性与登录' },
  { href: '/orders', label: '付款与订单' },
  { href: '/sessions', label: '设备与会话' },
  { href: '/logs', label: '安全日志' },
] as const;

/**
 * 账号首页中枢（严格对标 Google 2026 M3 Expressive 图 4）：
 * - 居中光环头像（带右下铅笔编辑钮，复用 AvatarCropper 上传裁剪）
 * - 角色微胶囊 + 28px 昵称 + 邮箱
 * - 居中纯白大搜索胶囊（点击唤起 ⌘K 命令面板）
 * - 5 枚圆角方芯片快捷直达
 * - 唯一 1 张智能安全建议纯白卡片（未满分提示下一项待办；满分显示安全无虞）
 */
export default function AccountHomePage() {
  const router = useRouter();
  const { user, isAdmin, refreshUser } = useAuth();
  const userId = user?.id;

  const [initialCache] = useState<HomeCacheData | null>(() => readPageCache<HomeCacheData>(userId, 'home'));
  const [profile, setProfile] = useState<ProfileSummary | null>(() => initialCache?.profile ?? null);
  const [passkeys, setPasskeys] = useState<Passkey[]>(() => initialCache?.passkeys ?? []);
  const [loading, setLoading] = useState<boolean>(() => !initialCache);
  const [dismissedTip, setDismissedTip] = useState(false);

  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [showCropModal, setShowCropModal] = useState(false);
  const [cropImageSrc, setCropImageSrc] = useState('');
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const [pRes, kRes] = await Promise.all([
        fetch('/api/user/profile', { credentials: 'include' }),
        fetch('/api/user/passkeys', { credentials: 'include' }),
      ]);
      if (pRes.status === 401) {
        router.replace('/login?redirect=%2Fhome');
        return;
      }
      let nextProfile: ProfileSummary | null = null;
      let nextPasskeys: Passkey[] = [];
      if (pRes.ok) {
        nextProfile = (await pRes.json()) as ProfileSummary;
        setProfile(nextProfile);
      }
      if (kRes.ok) {
        const kd = await kRes.json();
        nextPasskeys = Array.isArray(kd) ? (kd as Passkey[]) : [];
        setPasskeys(nextPasskeys);
      }
      if (pRes.ok) {
        writePageCache<HomeCacheData>(userId, 'home', {
          profile: nextProfile,
          passkeys: nextPasskeys,
        });
      }
    } catch {
      // 静默忽略网络抖动
    } finally {
      setLoading(false);
    }
  }, [router, userId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchData]);

  const handleAvatarFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setToast({ message: '图片大小不能超过 5MB', type: 'error' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setCropImageSrc(String(reader.result || ''));
      setShowCropModal(true);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleCropComplete = async (blob: Blob) => {
    setShowCropModal(false);
    setUploadingAvatar(true);
    const formData = new FormData();
    formData.append('avatar', blob, 'avatar.jpg');
    try {
      const res = await fetch('/api/user/upload-avatar', {
        method: 'POST',
        credentials: 'include',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '头像上传失败');
      setProfile((prev) => {
        const next = prev ? { ...prev, avatar_url: data.avatar_url } : prev;
        writePageCache<HomeCacheData>(userId, 'home', { profile: next, passkeys });
        return next;
      });
      await refreshUser();
      setToast({ message: '头像已更新', type: 'success' });
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : '头像上传失败', type: 'error' });
    } finally {
      setUploadingAvatar(false);
    }
  };

  if (loading) {
    return <AccountHomeSkeleton />;
  }

  const displayName = profile?.display_name || profile?.username || '用户';
  const secondaryLine = profile?.email || (profile?.username ? `@${profile.username}` : '');

  // 根据 5 项安全完成情况推导唯一最值得处理的建议卡
  const nextSuggestion = (() => {
    if (!profile) return null;
    if (!profile.has_password) {
      return {
        icon: 'lucide:lock-keyhole',
        tone: 'bg-[var(--warn-soft)] text-[var(--warn)]',
        title: '为您的账号设置登录密码',
        desc: '设置高强度密码可作为备用登录手段，避免仅依赖单一验证渠道。',
        actionLabel: '前往设置',
        href: '/security',
      };
    }
    if (!profile.email || !profile.email_verified) {
      return {
        icon: 'lucide:mail',
        tone: 'bg-[var(--accent-soft)] text-[var(--accent)]',
        title: '绑定并验证电子邮箱',
        desc: '用于接收异常登录安全告警、账户恢复链接与验证码。',
        actionLabel: '去绑定',
        href: '/profile',
      };
    }
    if (!profile.two_factor_enabled) {
      return {
        icon: 'lucide:shield-alert',
        tone: 'bg-[var(--accent-soft)] text-[var(--accent)]',
        title: '开启两步验证 (2FA)',
        desc: '即使密码意外泄露，异地或新设备登录仍需经过二次验证。',
        actionLabel: '立即开启',
        href: '/security',
      };
    }
    if (passkeys.length === 0) {
      return {
        icon: 'lucide:fingerprint',
        tone: 'bg-[var(--accent-soft)] text-[var(--accent)]',
        title: '添加通行密钥实现免密登录',
        desc: '使用指纹、面容或安全密钥快速认证，私钥永不离开本机。',
        actionLabel: '立即添加',
        href: '/security',
      };
    }
    if (!profile.phone || !profile.phone_verified) {
      return {
        icon: 'lucide:smartphone',
        tone: 'bg-[var(--accent-soft)] text-[var(--accent)]',
        title: '绑定并验证手机号码',
        desc: '补充短信验证与快速找回通道，进一步提高账号安全等级。',
        actionLabel: '去绑定',
        href: '/profile',
      };
    }
    return null;
  })();

  const showActionCard = Boolean(nextSuggestion && !dismissedTip);

  return (
    <div className={initialCache ? 'mx-auto flex w-full max-w-[620px] flex-col items-center pb-10 pt-4 text-center sm:pt-8' : 'anim-content-reveal mx-auto flex w-full max-w-[620px] flex-col items-center pb-10 pt-4 text-center sm:pt-8'}>
      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast(null)}
        />
      )}

      {/* 居中光环头像 + 右下角纯白铅笔编辑按钮 */}
      <div className="relative">
        <div
          className="rounded-full p-[3px]"
          style={{
            background:
              'conic-gradient(from 210deg, #48f08b, #5e9bff, #0b57d0, #ffbdf9, #fcc934, #48f08b)',
          }}
        >
          <div className="rounded-full bg-[var(--bg-canvas)] p-[3px]">
            <button
              type="button"
              disabled={uploadingAvatar}
              onClick={() => document.getElementById('home-avatar-upload')?.click()}
              aria-label="更换头像"
              title="更换头像"
              className="group relative block h-[92px] w-[92px] cursor-pointer overflow-hidden rounded-full bg-[var(--bg-surface)] disabled:cursor-not-allowed"
            >
              {profile?.avatar_url ? (
                <img
                  src={profile.avatar_url}
                  alt={displayName}
                  className="block h-full w-full object-cover"
                />
              ) : (
                <Avatar
                  name={displayName}
                  size="lg"
                  className="!h-full !w-full !text-[34px]"
                />
              )}
              {uploadingAvatar && (
                <span className="absolute inset-0 grid place-items-center bg-[var(--scrim)]">
                  <Spinner size="sm" className="!border-white/30 !border-t-white" />
                </span>
              )}
            </button>
          </div>
        </div>

        <button
          type="button"
          disabled={uploadingAvatar}
          onClick={() => document.getElementById('home-avatar-upload')?.click()}
          aria-label="编辑头像"
          className="absolute bottom-1 right-1 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--ink-1)] shadow-[var(--shadow-overlay)] transition hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed"
        >
          <Icon icon="lucide:pencil" width={13} height={13} />
        </button>

        <input
          id="home-avatar-upload"
          type="file"
          accept="image/*"
          onChange={handleAvatarFileChange}
          className="hidden"
        />
      </div>

      {/* 角色小徽章 */}
      <span className="mt-2.5 inline-flex items-center rounded-full bg-[var(--bg-surface)] px-3 py-0.5 text-[11.5px] font-medium text-[var(--ink-2)] shadow-[var(--shadow-ambient)]">
        {isAdmin ? '平台管理员' : '统一账号'}
      </span>

      {/* 昵称与主标识 */}
      <h1 className="mt-3 text-[clamp(24px,3.2vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
        {displayName}
      </h1>
      {secondaryLine && (
        <p className="mt-1 text-[14px] text-[var(--ink-2)]">{secondaryLine}</p>
      )}

      {/* 居中大搜索白胶囊（直通 ⌘K 全局命令面板） */}
      <button
        type="button"
        onClick={() => window.dispatchEvent(new CustomEvent('sso:open-palette'))}
        className="mt-7 flex h-[52px] w-full cursor-pointer items-center justify-between gap-3 rounded-full bg-[var(--bg-surface)] px-5 text-left text-[15px] text-[var(--ink-2)] shadow-[var(--shadow-ambient)] transition hover:bg-[var(--bg-surface)] hover:shadow-[var(--shadow-control)]"
      >
        <span className="flex min-w-0 items-center gap-3">
          <Icon icon="lucide:search" width={19} height={19} className="shrink-0 text-[var(--ink-2)]" />
          <span className="truncate">搜索 SSO 账号中心</span>
        </span>
        <kbd className="hidden shrink-0 rounded-[6px] bg-[var(--bg-sunken)] px-2 py-0.5 font-mono-cn text-[11px] font-medium text-[var(--ink-3)] sm:inline-flex">
          ⌘K
        </kbd>
      </button>

      {/* 5 枚圆角方芯片 */}
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        {QUICK_CHIPS.map((chip) => (
          <Link
            key={chip.href}
            href={chip.href}
            className="inline-flex h-8 items-center rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--ink-1)] transition-[background-color,transform,box-shadow] duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:-translate-y-0.5 hover:bg-[var(--bg-hover)] hover:shadow-[var(--shadow-control)] active:translate-y-0 active:scale-[0.97]"
          >
            {chip.label}
          </Link>
        ))}
      </div>

      {/* 唯一 1 张智能安全建议纯白卡片 */}
      <div className="mt-7 w-full rounded-[24px] bg-[var(--bg-surface)] p-6 text-left shadow-[var(--shadow-ambient)]">
        <div key={showActionCard ? 'action' : 'safe'} className="anim-tab-panel">
        {showActionCard && nextSuggestion ? (
          <div className="flex flex-col gap-5">
            <div className="flex items-start gap-4">
              <span
                className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${nextSuggestion.tone}`}
              >
                <Icon icon={nextSuggestion.icon} width={20} height={20} />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-[16px] font-medium leading-snug text-[var(--ink-1)]">
                  {nextSuggestion.title}
                </h2>
                <p className="mt-1 text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                  {nextSuggestion.desc}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setDismissedTip(true)}
                className="text-[var(--accent)] hover:bg-[var(--accent-soft)]/50"
              >
                忽略
              </Button>
              <Link href={nextSuggestion.href}>
                <Button variant="primary" size="sm" className="px-5">
                  {nextSuggestion.actionLabel}
                </Button>
              </Link>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-4">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--ok-soft)] text-[var(--ok)]">
                <Icon icon="lucide:shield-check" width={20} height={20} />
              </span>
              <div className="min-w-0">
                <h2 className="text-[16px] font-medium text-[var(--ink-1)]">
                  {nextSuggestion ? '已暂收安全提示' : '您的账号安全无虞'}
                </h2>
                <p className="mt-0.5 text-[13px] text-[var(--ink-2)]">
                  {nextSuggestion
                    ? '可随时前往「安全性与登录」继续完善账号保护。'
                    : '密码、邮箱、手机、两步验证与通行密钥均已就绪。'}
                </p>
              </div>
            </div>
            <Link href="/security" className="shrink-0">
              <Button variant="secondary" size="sm">
                查看详情
              </Button>
            </Link>
          </div>
        )}
        </div>
      </div>

      {/* 极简隐私说明脚注 */}
      <div className="mt-12 flex max-w-[460px] items-center justify-center gap-3 text-left text-[12px] leading-relaxed text-[var(--ink-3)]">
        <Icon icon="lucide:shield" width={20} height={20} className="shrink-0 text-[var(--accent)]" />
        <p>
          只有您本人可以查看和修改自己的账号设置。所有凭证签名与敏感配置均在服务端隔离加密保护。
        </p>
      </div>

      <AvatarCropper
        open={showCropModal}
        onClose={() => setShowCropModal(false)}
        imageSrc={cropImageSrc}
        onCrop={handleCropComplete}
      />
    </div>
  );
}
