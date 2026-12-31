'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import Avatar from '@/components/ui/Avatar';
import AvatarCropper from '@/components/ui/AvatarCropper';
import Badge from '@/components/ui/Badge';
import Button from '@/components/ui/Button';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Input from '@/components/ui/Input';
import Modal from '@/components/ui/Modal';
import Spinner from '@/components/ui/Spinner';
import Toast from '@/components/ui/Toast';
import ProfileSkeleton from '@/components/skeleton/ProfileSkeleton';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import { InfoModule, LinksModule } from '@/components/layout/modules';
import SocialAuthFlowPanel from '@/components/auth/SocialAuthFlowPanel';
import { GoogleMark, MicrosoftMark, XMark } from '@/components/icons/BrandMarks';
import { useAuth } from '@/hooks/useAuth';
import { invalidatePageCache, readPageCache, writePageCache } from '@/lib/page-cache';
import {
  canEmbedSocialProvider,
  openCenteredSocialPopup,
  resolveSocialCallbackAction,
  resolveTargetSocialProvider,
  shouldForceFullPageSocialRedirect,
  subscribeSocialAuthCallback,
} from '@/lib/social-auth-bridge';
import { devError } from '@/lib/utils';
import type { SocialIdentity, Passkey } from '@/types';
import BindingSection from './components/BindingSection';

interface ProfilePageCache {
  displayName: string;
  email: string;
  phone: string;
  avatarUrl: string;
  username: string;
  createdAt: string | null;
  hasPassword: boolean;
  hasTOTPSecret: boolean;
  emailVerified: boolean;
  phoneVerified: boolean;
  passkeys: Passkey[];
  linkedIdentities: SocialIdentity[];
  activeProviders: string[];
}

const socialProviders = [
  { key: 'wechat', name: '微信' },
  { key: 'qq', name: 'QQ' },
  { key: 'github', name: 'GitHub' },
  { key: 'google', name: 'Google' },
  { key: 'apple', name: 'Apple' },
  { key: 'weibo', name: '微博' },
  { key: 'gitee', name: 'Gitee' },
  { key: 'gitcode', name: 'GitCode' },
  { key: 'gitlab', name: 'GitLab' },
  { key: 'discord', name: 'Discord' },
  { key: 'feishu', name: '飞书' },
  { key: 'microsoft', name: '微软' },
  { key: 'facebook', name: 'Facebook' },
  { key: 'twitter', name: 'Twitter X' },
];

const socialMetadata: Record<string, { icon: React.ReactNode }> = {
  wechat: { icon: <Icon icon="simple-icons:wechat" width={18} style={{ color: 'var(--brand-wechat)' }} /> },
  qq: { icon: <Icon icon="simple-icons:tencentqq" width={18} style={{ color: 'var(--brand-qq)' }} /> },
  github: { icon: <Icon icon="simple-icons:github" width={18} style={{ color: 'var(--brand-github)' }} /> },
  google: { icon: <GoogleMark size={18} /> },
  apple: { icon: <Icon icon="simple-icons:apple" width={18} style={{ color: 'var(--brand-apple)' }} /> },
  weibo: { icon: <Icon icon="simple-icons:sinaweibo" width={18} style={{ color: 'var(--brand-weibo)' }} /> },
  gitee: { icon: <Icon icon="simple-icons:gitee" width={18} style={{ color: 'var(--brand-gitee)' }} /> },
  gitcode: { icon: <Icon icon="simple-icons:gitcode" width={18} style={{ color: 'var(--brand-gitcode)' }} /> },
  gitlab: { icon: <Icon icon="simple-icons:gitlab" width={18} style={{ color: 'var(--brand-gitlab)' }} /> },
  discord: { icon: <Icon icon="simple-icons:discord" width={18} style={{ color: 'var(--brand-discord)' }} /> },
  feishu: { icon: <img src="/favicons/feishu.ico" alt="飞书" className="h-[18px] w-[18px] object-contain" /> },
  microsoft: { icon: <MicrosoftMark size={18} /> },
  facebook: { icon: <Icon icon="simple-icons:facebook" width={18} style={{ color: 'var(--brand-facebook)' }} /> },
  twitter: { icon: <span className="inline-flex text-[var(--brand-x)]"><XMark size={18} /></span> },
};

const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,30}$/;

/**
 * 个人信息页（严格对标 Google 2026 M3 Expressive 图 5）：
 * - 清爽居中单列 (不挂载 ModulesPortal)
 * - 2px 微缝分段独立白卡，展示态零裸露输入框
 * - 点击各行弹出 Modal 编辑昵称 / 唯一用户名 / 邮箱 / 手机号 / 头像裁剪
 * - 关联第三方账号独立微缝分段卡
 */
export default function ProfilePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, refreshUser } = useAuth();
  const userId = user?.id;

  const [initialCache] = useState<ProfilePageCache | null>(() => readPageCache<ProfilePageCache>(userId, 'profile'));
  const [displayName, setDisplayName] = useState(() => initialCache?.displayName ?? '');
  const [email, setEmail] = useState(() => initialCache?.email ?? '');
  const [phone, setPhone] = useState(() => initialCache?.phone ?? '');
  const [avatarUrl, setAvatarUrl] = useState(() => initialCache?.avatarUrl ?? '');
  const [username, setUsername] = useState(() => initialCache?.username ?? '');
  const [originalUsername, setOriginalUsername] = useState(() => initialCache?.username ?? '');
  const [createdAt, setCreatedAt] = useState<string | null>(() => initialCache?.createdAt ?? null);

  const [hasPassword, setHasPassword] = useState(() => initialCache?.hasPassword ?? false);
  const [hasTOTPSecret, setHasTOTPSecret] = useState(() => initialCache?.hasTOTPSecret ?? false);
  const [emailVerified, setEmailVerified] = useState(() => initialCache?.emailVerified ?? false);
  const [phoneVerified, setPhoneVerified] = useState(() => initialCache?.phoneVerified ?? false);
  const [passkeys, setPasskeys] = useState<Passkey[]>(() => initialCache?.passkeys ?? []);

  const [linkedIdentities, setLinkedIdentities] = useState<SocialIdentity[]>(() => initialCache?.linkedIdentities ?? []);
  const [activeProviders, setActiveProviders] = useState<string[]>(() => initialCache?.activeProviders ?? []);
  const [loading, setLoading] = useState(() => !initialCache);

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  // 弹窗编辑态
  const [editNicknameOpen, setEditNicknameOpen] = useState(false);
  const [nicknameDraft, setNicknameDraft] = useState('');
  const [savingNickname, setSavingNickname] = useState(false);

  const [editUsernameOpen, setEditUsernameOpen] = useState(false);
  const [usernameDraft, setUsernameDraft] = useState('');
  const [savingUsername, setSavingUsername] = useState(false);
  const [checkingUsername, setCheckingUsername] = useState(false);
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(null);
  const [usernameReason, setUsernameReason] = useState('');

  const [contactModalType, setContactModalType] = useState<'email' | 'phone' | null>(null);

  const [showCropModal, setShowCropModal] = useState(false);
  const [cropImageSrc, setCropImageSrc] = useState('');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);

  // BindingSection 弹窗状态
  const [showBindModal, setShowBindModal] = useState(false);
  const [bindModalType, setBindModalType] = useState<'email' | 'phone'>('email');
  const [bindModalAction, setBindModalAction] = useState<'bind' | 'change'>('bind');
  const [showUnbindModal, setShowUnbindModal] = useState(false);
  const [unbindType, setUnbindType] = useState<'email' | 'phone' | 'totp'>('email');
  const [unbindAction, setUnbindAction] = useState<'unbind' | 'change'>('unbind');

  // 第三方账号绑定弹窗态（复用内嵌扫码 / 独立弹出小窗面板）
  const [socialLinkOpen, setSocialLinkOpen] = useState(false);
  const [socialLinkFlow, setSocialLinkFlow] = useState<{
    providerKey: string;
    targetProvider: string;
    mode: 'embed' | 'popup';
    popupWindow: Window | null;
    retryToken: number;
  } | null>(null);
  const socialLinkCallbackRef = useRef(false);
  const socialLinkSeqRef = useRef(0);

  const showToast = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
  }, []);

  const isSuperAdmin =
    originalUsername === 'admin' ||
    email === 'admin@sso.local' ||
    Boolean(user?.is_super_admin);

  const fetchData = useCallback(async () => {
    try {
      const profileRes = await fetch('/api/user/profile', { credentials: 'include' });
      if (profileRes.status === 401) {
        return;
      }
      if (!profileRes.ok) {
        showToast('加载个人信息失败，请稍后重试', 'error');
        return;
      }
      const p = await profileRes.json();
      setDisplayName(p.display_name || '');
      setEmail(p.email || '');
      setPhone(p.phone || '');
      setAvatarUrl(p.avatar_url || '');
      setUsername(p.username || '');
      setOriginalUsername(p.username || '');
      setCreatedAt(p.created_at || null);
      setHasPassword(Boolean(p.has_password));
      setHasTOTPSecret(Boolean(p.has_totp_secret));
      setEmailVerified(Boolean(p.email_verified));
      setPhoneVerified(Boolean(p.phone_verified));

      const [identitiesRes, providersRes, passkeysRes] = await Promise.all([
        fetch('/api/user/identities', { credentials: 'include' }),
        fetch('/api/social/providers', { credentials: 'include' }),
        fetch('/api/user/passkeys', { credentials: 'include' }),
      ]);
      let nextIdentities: SocialIdentity[] = [];
      let nextProviders: string[] = [];
      let nextPasskeys: Passkey[] = [];
      if (identitiesRes.ok) {
        const d = await identitiesRes.json();
        nextIdentities = d.identities || [];
        setLinkedIdentities(nextIdentities);
      }
      if (providersRes.ok) {
        const d = await providersRes.json();
        nextProviders = d.providers || [];
        setActiveProviders(nextProviders);
      }
      if (passkeysRes.ok) {
        const d = await passkeysRes.json();
        nextPasskeys = Array.isArray(d) ? d : [];
        setPasskeys(nextPasskeys);
      }
      writePageCache<ProfilePageCache>(userId, 'profile', {
        displayName: p.display_name || '',
        email: p.email || '',
        phone: p.phone || '',
        avatarUrl: p.avatar_url || '',
        username: p.username || '',
        createdAt: p.created_at || null,
        hasPassword: Boolean(p.has_password),
        hasTOTPSecret: Boolean(p.has_totp_secret),
        emailVerified: Boolean(p.email_verified),
        phoneVerified: Boolean(p.phone_verified),
        passkeys: nextPasskeys,
        linkedIdentities: nextIdentities,
        activeProviders: nextProviders,
      });
    } catch (err) {
      devError('加载个人信息失败:', err);
    } finally {
      setLoading(false);
    }
  }, [userId, showToast]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchData]);

  useEffect(() => {
    const onPullRefresh = (event: Event) => {
      event.preventDefault();
      const done = (event as CustomEvent<{ done?: () => void }>).detail?.done;
      void fetchData().finally(() => done?.());
    };
    window.addEventListener('sso:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('sso:pull-refresh', onPullRefresh);
  }, [fetchData]);

  // 兼容旧锚点 #sec-login：自动跳转至独立「安全性与登录」页
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.hash === '#sec-login') {
      router.replace('/security');
    }
  }, [router]);

  // 处理第三方账号绑定回调提示
  useEffect(() => {
    const bindStatus = searchParams.get('bind');
    const errorParam = searchParams.get('error');
    const providerKey = searchParams.get('provider');
    if (bindStatus === 'success') {
      const providerName = socialProviders.find((p) => p.key === providerKey)?.name || '';
      const message = providerName ? `${providerName}账号绑定成功！` : '第三方账号绑定成功！';
      const timer = window.setTimeout(() => {
        showToast(message, 'success');
        router.replace('/profile');
      }, 0);
      return () => window.clearTimeout(timer);
    }
    if (bindStatus === 'error') {
      const timer = window.setTimeout(() => {
        showToast(errorParam || '绑定第三方账号失败', 'error');
        router.replace('/profile');
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [searchParams, router, showToast]);

  const handleAvatarFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      showToast('图片大小不能超过 2MB', 'error');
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

  const handleCropComplete = async (croppedBlob: Blob) => {
    setShowCropModal(false);
    if (croppedBlob.size > 2 * 1024 * 1024) {
      showToast('裁剪后的图片超过 2MB 上限，请更换更小的图片', 'error');
      return;
    }
    setUploadingAvatar(true);
    const formData = new FormData();
    formData.append('avatar', croppedBlob, 'avatar.jpg');
    try {
      const res = await fetch('/api/user/upload-avatar', {
        method: 'POST',
        credentials: 'include',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '头像上传失败');
      setAvatarUrl(data.avatar_url);
      invalidatePageCache(userId, 'home');
      invalidatePageCache(userId, 'profile');
      await refreshUser();
      showToast('头像更新成功', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '头像上传失败', 'error');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSaveNickname = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nicknameDraft.trim()) {
      showToast('昵称不能为空', 'error');
      return;
    }
    setSavingNickname(true);
    try {
      const res = await fetch('/api/user/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ display_name: nicknameDraft.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存失败');
      setEditNicknameOpen(false);
      await refreshUser();
      await fetchData();
      showToast('昵称已更新', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSavingNickname(false);
    }
  };

  const checkUsernameAvailability = async (val: string) => {
    if (!val || val === originalUsername) {
      setUsernameAvailable(val === originalUsername ? true : null);
      setUsernameReason('');
      return;
    }
    if (val.length < 3 || val.length > 30) {
      setUsernameAvailable(false);
      setUsernameReason('长度需在 3-30 个字符之间');
      return;
    }
    if (!USERNAME_REGEX.test(val)) {
      setUsernameAvailable(false);
      setUsernameReason('只能包含英文字母、数字和下划线');
      return;
    }
    setCheckingUsername(true);
    try {
      const res = await fetch(`/api/auth/check-username?username=${encodeURIComponent(val)}`);
      if (res.ok) {
        const d = await res.json();
        setUsernameAvailable(Boolean(d.available));
        setUsernameReason(d.message || '已被占用');
      } else {
        setUsernameAvailable(null);
      }
    } catch {
      setUsernameAvailable(null);
    } finally {
      setCheckingUsername(false);
    }
  };

  const handleSaveUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!USERNAME_REGEX.test(usernameDraft)) {
      showToast('用户名需为 3-30 位字母、数字或下划线', 'error');
      return;
    }
    if (usernameDraft !== originalUsername && usernameAvailable === false) {
      showToast(usernameReason || '用户名不可用或已被占用', 'error');
      return;
    }
    setSavingUsername(true);
    try {
      const res = await fetch('/api/user/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ username: usernameDraft }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存失败');
      setEditUsernameOpen(false);
      await refreshUser();
      await fetchData();
      showToast('用户名已更新', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSavingUsername(false);
    }
  };

  const openBindModal = (type: 'email' | 'phone', action: 'bind' | 'change') => {
    setContactModalType(null);
    setBindModalType(type);
    setBindModalAction(action);
    setShowBindModal(true);
  };

  const openUnbindModal = (type: 'email' | 'phone', action: 'unbind' | 'change') => {
    setContactModalType(null);
    setUnbindType(type);
    setUnbindAction(action);
    setShowUnbindModal(true);
  };

  const handleUnbindChangeComplete = (type: 'email' | 'phone' | 'totp') => {
    setShowUnbindModal(false);
    if (type === 'email' || type === 'phone') {
      openBindModal(type, 'change');
    }
  };

  const handleLinkSocial = (provider: string) => {
    socialLinkCallbackRef.current = false;
    const targetProvider = resolveTargetSocialProvider(provider, activeProviders);

    if (shouldForceFullPageSocialRedirect()) {
      window.location.assign(`/api/social/${targetProvider}/link`);
      return;
    }

    if (canEmbedSocialProvider(provider, activeProviders)) {
      setSocialLinkFlow({
        providerKey: provider,
        targetProvider,
        mode: 'embed',
        popupWindow: null,
        retryToken: ++socialLinkSeqRef.current,
      });
      setSocialLinkOpen(true);
      return;
    }

    const popup = openCenteredSocialPopup(`/api/social/${targetProvider}/link?ui_mode=popup`);
    if (!popup) {
      window.location.assign(`/api/social/${targetProvider}/link`);
      return;
    }

    setSocialLinkFlow({
      providerKey: provider,
      targetProvider,
      mode: 'popup',
      popupWindow: popup,
      retryToken: ++socialLinkSeqRef.current,
    });
    setSocialLinkOpen(true);
  };

  const closeSocialLinkModal = useCallback(() => {
    setSocialLinkOpen(false);
    setSocialLinkFlow((prev) => {
      if (prev?.popupWindow) {
        try {
          if (!prev.popupWindow.closed) {
            prev.popupWindow.close();
          }
        } catch {
          // 忽略跨源关窗权限限制
        }
      }
      return prev;
    });
  }, []);

  const hasSocialLinkCallback = useCallback(() => socialLinkCallbackRef.current, []);

  // 订阅独立小窗或内嵌扫码回传的第三方账号绑定结果，实现无刷新更新绑定状态
  useEffect(() => {
    return subscribeSocialAuthCallback((params) => {
      const action = resolveSocialCallbackAction(params);
      if (action.type === 'bind_success') {
        socialLinkCallbackRef.current = true;
        setSocialLinkOpen(false);
        const providerName = socialProviders.find((p) => p.key === action.provider)?.name || '';
        showToast(providerName ? `${providerName}账号绑定成功！` : '第三方账号绑定成功！', 'success');
        void fetchData();
      } else if (action.type === 'bind_error' || action.type === 'error') {
        socialLinkCallbackRef.current = true;
        setSocialLinkOpen(false);
        showToast(action.error || '绑定第三方账号失败', 'error');
      }
    });
  }, [showToast, fetchData]);

  const handleUnlinkSocial = (identityId: string, providerName: string) => {
    setConfirmModal({
      open: true,
      title: `解绑${providerName}`,
      message: `确定要解除当前账号与${providerName}的绑定吗？`,
      onConfirm: async () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));
        try {
          const res = await fetch(`/api/user/identities/${identityId}`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (!res.ok) {
            const d = await res.json();
            throw new Error(d.error || '解绑失败');
          }
          setLinkedIdentities((prev) => prev.filter((id) => id.id !== identityId));
          showToast('已解除绑定', 'success');
          void fetchData();
        } catch (err) {
          showToast(err instanceof Error ? err.message : '解绑失败', 'error');
        }
      },
    });
  };

  const visibleProviders = socialProviders.filter((p) => {
    if (p.key === 'wechat') {
      return (
        activeProviders.includes('wechat') ||
        activeProviders.includes('wechat_mp') ||
        linkedIdentities.some(
          (id) =>
            id.provider === 'wechat' ||
            id.provider === 'wechat_mp' ||
            id.provider === 'wechat_miniapp',
        )
      );
    }
    return activeProviders.includes(p.key) || linkedIdentities.some((id) => id.provider === p.key);
  });

  if (loading) {
    return <ProfileSkeleton />;
  }

  return (
    <div className={initialCache ? 'flex w-full flex-col gap-5 pb-8' : 'anim-content-reveal flex w-full flex-col gap-5 pb-8'}>
      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}

      <PageHeadPortal>
        <div className="pb-1">
          <div className="flex items-center gap-2">
            <MobileBackButton />
            <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
              个人信息
            </h1>
          </div>
          <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
            管理你在各接入应用中展示的基本资料与联系方式
          </p>
        </div>
      </PageHeadPortal>

      <ModulesPortal>
        <InfoModule
          title="资料与隐私说明"
          items={[
            {
              icon: 'lucide:user-check',
              hue: 'accent',
              text: <span>头像与昵称将同步展示给已授权的接入应用</span>,
            },
            {
              icon: 'lucide:mail',
              hue: 'accent',
              text: <span>邮箱与手机号用于登录找回与安全告警通知</span>,
            },
            {
              icon: 'lucide:link-2',
              hue: 'warn',
              text: <span>随时可在下方解绑第三方登录账号</span>,
            },
          ]}
        />
        <LinksModule
          title="相关设置"
          links={[
            { href: '/security', icon: 'lucide:shield-check', hue: 'accent', label: <span>前往<strong>安全性与登录</strong></span> },
            { href: '/orders', icon: 'lucide:wallet', hue: 'accent', label: <span>查看<strong>付款与订单</strong></span> },
            { href: '/authorized-apps', icon: 'lucide:blocks', hue: 'accent', label: <span>管理<strong>关联的应用</strong></span> },
          ]}
        />
      </ModulesPortal>

      {/* 分组 1：Google 2026 2px 微缝分段独立白卡（零裸露输入框） */}
      <div className="m3-seg-list">
        {/* 个人资料照片 */}
        <button
          type="button"
          disabled={uploadingAvatar}
          onClick={() => document.getElementById('profile-avatar-upload')?.click()}
          className="m3-seg-item group flex w-full cursor-pointer items-center gap-4 px-5 py-4 text-left transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
        >
          <Icon icon="lucide:camera" width={21} height={21} className="shrink-0 text-[var(--ink-1)]" />
          <div className="min-w-0 flex-1">
            <div className="text-[15.5px] font-medium text-[var(--ink-1)]">个人资料照片</div>
            <div className="mt-0.5 text-[13.5px] text-[var(--ink-2)]">
              点击上传并裁剪头像，用于识别你的统一账号
            </div>
          </div>
          <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-full bg-[var(--bg-sunken)]">
            {avatarUrl ? (
              <img src={avatarUrl} alt={displayName || username} className="h-full w-full object-cover" />
            ) : (
              <Avatar name={displayName || username || 'U'} size="md" className="!h-full !w-full !text-[18px]" />
            )}
            {uploadingAvatar && (
              <span className="absolute inset-0 grid place-items-center bg-[var(--scrim)]">
                <Spinner size="sm" className="!border-white/30 !border-t-white" />
              </span>
            )}
          </div>
        </button>
        <input
          id="profile-avatar-upload"
          type="file"
          accept="image/*"
          onChange={handleAvatarFileChange}
          className="hidden"
        />

        {/* 昵称 */}
        <button
          type="button"
          onClick={() => {
            setNicknameDraft(displayName);
            setEditNicknameOpen(true);
          }}
          className="m3-seg-item group flex w-full cursor-pointer items-center gap-4 px-5 py-4 text-left transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
        >
          <Icon icon="lucide:user-round" width={21} height={21} className="shrink-0 text-[var(--ink-1)]" />
          <div className="min-w-0 flex-1">
            <div className="text-[15.5px] font-medium text-[var(--ink-1)]">昵称</div>
            <div className="mt-0.5 truncate text-[13.5px] text-[var(--ink-2)]">
              {displayName || '未设置'}
            </div>
          </div>
          <Icon icon="lucide:chevron-right" width={18} height={18} className="shrink-0 text-[var(--ink-3)] transition-transform duration-150 group-hover:translate-x-0.5" />
        </button>

        {/* 唯一用户名 */}
        <button
          type="button"
          onClick={() => {
            setUsernameDraft(username);
            setUsernameAvailable(true);
            setUsernameReason('');
            setEditUsernameOpen(true);
          }}
          className="m3-seg-item group flex w-full cursor-pointer items-center gap-4 px-5 py-4 text-left transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
        >
          <Icon icon="lucide:at-sign" width={21} height={21} className="shrink-0 text-[var(--ink-1)]" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15.5px] font-medium text-[var(--ink-1)]">唯一用户名</span>
              {isSuperAdmin && <Badge variant="default">系统保留</Badge>}
            </div>
            <div className="tnum mt-0.5 truncate text-[13.5px] text-[var(--ink-2)]">
              @{username}
            </div>
          </div>
          <Icon icon="lucide:chevron-right" width={18} height={18} className="shrink-0 text-[var(--ink-3)] transition-transform duration-150 group-hover:translate-x-0.5" />
        </button>

        {/* 电子邮箱 */}
        <button
          type="button"
          onClick={() => setContactModalType('email')}
          className="m3-seg-item group flex w-full cursor-pointer items-center gap-4 px-5 py-4 text-left transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
        >
          <Icon icon="lucide:mail" width={21} height={21} className="shrink-0 text-[var(--ink-1)]" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15.5px] font-medium text-[var(--ink-1)]">电子邮箱</span>
              {email ? (
                <Badge variant={emailVerified ? 'success' : 'warning'}>
                  {emailVerified ? '已验证' : '未验证'}
                </Badge>
              ) : (
                <Badge variant="default">未绑定</Badge>
              )}
            </div>
            <div className="tnum mt-0.5 truncate text-[13.5px] text-[var(--ink-2)]">
              {email || '用于接收安全通知及邮箱验证码登录'}
            </div>
          </div>
          <Icon icon="lucide:chevron-right" width={18} height={18} className="shrink-0 text-[var(--ink-3)] transition-transform duration-150 group-hover:translate-x-0.5" />
        </button>

        {/* 手机号码 */}
        <button
          type="button"
          onClick={() => setContactModalType('phone')}
          className="m3-seg-item group flex w-full cursor-pointer items-center gap-4 px-5 py-4 text-left transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
        >
          <Icon icon="lucide:smartphone" width={21} height={21} className="shrink-0 text-[var(--ink-1)]" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15.5px] font-medium text-[var(--ink-1)]">手机号码</span>
              {phone ? (
                <Badge variant={phoneVerified ? 'success' : 'warning'}>
                  {phoneVerified ? '已验证' : '未验证'}
                </Badge>
              ) : (
                <Badge variant="default">未绑定</Badge>
              )}
            </div>
            <div className="tnum mt-0.5 truncate text-[13.5px] text-[var(--ink-2)]">
              {phone || '用于短信快捷登录及敏感操作确认'}
            </div>
          </div>
          <Icon icon="lucide:chevron-right" width={18} height={18} className="shrink-0 text-[var(--ink-3)] transition-transform duration-150 group-hover:translate-x-0.5" />
        </button>

        {/* 注册时间（只读） */}
        <div className="m3-seg-item flex w-full items-center gap-4 px-5 py-4">
          <Icon icon="lucide:calendar" width={21} height={21} className="shrink-0 text-[var(--ink-1)]" />
          <div className="min-w-0 flex-1">
            <div className="text-[15.5px] font-medium text-[var(--ink-1)]">注册时间</div>
            <div className="tnum mt-0.5 text-[13.5px] text-[var(--ink-2)]">
              {createdAt ? new Date(createdAt).toLocaleDateString('zh-CN') : '—'}
            </div>
          </div>
        </div>
      </div>

      {/* 分组 2：关联的第三方账号 */}
      <section id="sec-social" className="mt-8 scroll-mt-20">
        <h2 className="mb-1 text-[17px] font-medium text-[var(--ink-1)]">关联的第三方账号</h2>
        <p className="mb-3 text-[13px] text-[var(--ink-3)]">
          绑定外部账号后可使用社交快捷登录
        </p>

        {visibleProviders.length > 0 ? (
          <div className="m3-seg-list">
            {visibleProviders.flatMap((provider) => {
              const meta = socialMetadata[provider.key];
              if (provider.key === 'wechat') {
                const wechatLinks = linkedIdentities.filter(
                  (id) =>
                    id.provider === 'wechat' ||
                    id.provider === 'wechat_mp' ||
                    id.provider === 'wechat_miniapp',
                );
                const wechatSubLabels: Record<string, string> = {
                  wechat: '微信开放平台',
                  wechat_mp: '微信公众号',
                  wechat_miniapp: '微信小程序',
                };
                const rows = wechatLinks.map((link) => {
                  const subLabel = wechatSubLabels[link.provider] || '微信';
                  const linkUser = link.provider_name || link.provider_email || '已授权';
                  return (
                    <div
                      key={`${provider.key}-${link.id}`}
                      className="m3-seg-item flex flex-wrap items-center justify-between gap-3 px-5 py-4"
                    >
                      <div className="flex min-w-0 items-center gap-4">
                        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center">
                          {meta?.icon}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14.5px] font-medium text-[var(--ink-1)]">
                              {subLabel}
                            </span>
                            <Badge variant="success">已绑定</Badge>
                          </div>
                          <div className="mt-0.5 truncate text-[13px] text-[var(--ink-3)]">
                            {linkUser}
                          </div>
                        </div>
                      </div>
                      <Button
                        variant="danger-outline"
                        size="sm"
                        onClick={() => handleUnlinkSocial(link.id, subLabel)}
                      >
                        解绑
                      </Button>
                    </div>
                  );
                });

                const hasWebWechatEnabled =
                  activeProviders.includes('wechat') || activeProviders.includes('wechat_mp');
                const targetWebWechat = resolveTargetSocialProvider('wechat', activeProviders);
                const targetAlreadyBound = wechatLinks.some((l) => l.provider === targetWebWechat);
                if (hasWebWechatEnabled && (wechatLinks.length === 0 || !targetAlreadyBound)) {
                  const bindLabel = targetWebWechat === 'wechat_mp' ? '微信公众号' : '微信';
                  rows.push(
                    <div
                      key="wechat-bind-new"
                      className="m3-seg-item flex flex-wrap items-center justify-between gap-3 px-5 py-4"
                    >
                      <div className="flex min-w-0 items-center gap-4">
                        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center">
                          {meta?.icon}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14.5px] font-medium text-[var(--ink-1)]">
                              {wechatLinks.length > 0 ? bindLabel : provider.name}
                            </span>
                            <Badge variant="default" dot={false}>未绑定</Badge>
                          </div>
                          <div className="mt-0.5 truncate text-[13px] text-[var(--ink-3)]">
                            {`点击绑定你的${bindLabel}账号`}
                          </div>
                        </div>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => handleLinkSocial('wechat')}
                      >
                        绑定
                      </Button>
                    </div>,
                  );
                }
                return rows;
              }

              const link = linkedIdentities.find((id) => id.provider === provider.key);
              const linkUser = link ? link.provider_name || link.provider_email || '已授权' : '';

              return [
                <div
                  key={provider.key}
                  className="m3-seg-item flex flex-wrap items-center justify-between gap-3 px-5 py-4"
                >
                  <div className="flex min-w-0 items-center gap-4">
                    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center">
                      {meta?.icon}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14.5px] font-medium text-[var(--ink-1)]">
                          {provider.name}
                        </span>
                        {link ? (
                          <Badge variant="success">已绑定</Badge>
                        ) : (
                          <Badge variant="default" dot={false}>未绑定</Badge>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-[13px] text-[var(--ink-3)]">
                        {link ? linkUser : `点击绑定你的${provider.name}账号`}
                      </div>
                    </div>
                  </div>

                  {link ? (
                    <Button
                      variant="danger-outline"
                      size="sm"
                      onClick={() => handleUnlinkSocial(link.id, provider.name)}
                    >
                      解绑
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleLinkSocial(provider.key)}
                    >
                      绑定
                    </Button>
                  )}
                </div>,
              ];
            })}
          </div>
        ) : (
          <div className="m3-seg-card px-5 py-4 text-[13.5px] text-[var(--ink-3)]">
            当前实例暂未启用第三方登录渠道，如需绑定请联系管理员在系统设置中配置。
          </div>
        )}
      </section>

      {/* 分组 3：引导前往「安全性与登录」 */}
      <Link
        href="/security"
        className="m3-seg-card group mt-8 flex items-center justify-between gap-4 px-5 py-4 transition-[background-color,transform] duration-150 hover:bg-[var(--bg-hover)]/45 active:scale-[0.993]"
      >
        <div className="flex min-w-0 items-center gap-4">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
            <Icon icon="lucide:shield-check" width={18} height={18} />
          </span>
          <div className="min-w-0">
            <div className="text-[14.5px] font-medium text-[var(--ink-1)]">
              正在寻找密码、两步验证或通行密钥？
            </div>
            <div className="mt-0.5 text-[13px] text-[var(--ink-3)]">
              前往「安全性与登录」管理全部登录选项与账号注销
            </div>
          </div>
        </div>
        <Icon icon="lucide:chevron-right" width={18} height={18} className="shrink-0 text-[var(--ink-3)] transition-transform duration-150 group-hover:translate-x-0.5" />
      </Link>

      {/* 修改昵称弹窗 */}
      <Modal
        open={editNicknameOpen}
        onClose={() => setEditNicknameOpen(false)}
        title="修改昵称"
        description="该名称将展示给已授权的接入应用"
      >
        <form onSubmit={handleSaveNickname} className="space-y-4">
          <Input
            label="昵称"
            value={nicknameDraft}
            onChange={(e) => setNicknameDraft(e.target.value)}
            placeholder="请输入你的昵称"
            required
            autoFocus
          />
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setEditNicknameOpen(false)}>
              取消
            </Button>
            <Button variant="primary" type="submit" loading={savingNickname} disabled={!nicknameDraft.trim()}>
              保存
            </Button>
          </div>
        </form>
      </Modal>

      {/* 修改唯一用户名弹窗 */}
      <Modal
        open={editUsernameOpen}
        onClose={() => setEditUsernameOpen(false)}
        title="修改唯一用户名"
        description="仅支持 3-30 位字母、数字或下划线，每 30 天可修改一次"
      >
        <form onSubmit={handleSaveUsername} className="space-y-4">
          <Input
            label="唯一用户名"
            value={usernameDraft}
            onChange={(e) => {
              const v = e.target.value;
              setUsernameDraft(v);
              setUsernameAvailable(null);
            }}
            onBlur={() => void checkUsernameAvailability(usernameDraft)}
            placeholder="3-30 位字母、数字或下划线"
            disabled={isSuperAdmin}
            required
            autoFocus
          />
          {isSuperAdmin ? (
            <p className="text-[12.5px] text-[var(--ink-3)]">系统内置管理员用户名不支持修改。</p>
          ) : checkingUsername ? (
            <p className="text-[12.5px] text-[var(--ink-3)]">正在检查可用性…</p>
          ) : usernameAvailable === true && usernameDraft !== originalUsername ? (
            <p className="text-[12.5px] text-[var(--ok)]">该用户名可以使用</p>
          ) : usernameAvailable === false ? (
            <p className="text-[12.5px] text-[var(--err)]">{usernameReason || '已被占用'}</p>
          ) : null}
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setEditUsernameOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              type="submit"
              loading={savingUsername}
              disabled={
                isSuperAdmin ||
                usernameDraft === originalUsername ||
                checkingUsername ||
                usernameAvailable === false ||
                !USERNAME_REGEX.test(usernameDraft)
              }
            >
              保存
            </Button>
          </div>
        </form>
      </Modal>

      {/* 电子邮箱 / 手机号码管理弹窗 */}
      <Modal
        open={contactModalType !== null}
        onClose={() => setContactModalType(null)}
        title={contactModalType === 'email' ? '管理电子邮箱' : '管理手机号码'}
      >
        {contactModalType === 'email' && (
          <div className="space-y-4">
            <div className="rounded-[var(--rad-sm)] bg-[var(--bg-sunken)] px-4 py-3 text-[13.5px]">
              <div className="text-[12px] text-[var(--ink-3)]">当前邮箱</div>
              <div className="tnum mt-0.5 font-medium text-[var(--ink-1)]">{email || '未绑定'}</div>
            </div>
            {isSuperAdmin && (
              <p className="text-[12.5px] text-[var(--ink-3)]">系统默认管理员账号暂不支持修改或解绑邮箱。</p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              {email ? (
                <>
                  {!emailVerified && (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={isSuperAdmin}
                      onClick={() => openBindModal('email', 'bind')}
                    >
                      立即验证
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isSuperAdmin}
                    onClick={() => openUnbindModal('email', 'change')}
                  >
                    更换邮箱
                  </Button>
                  <Button
                    variant="danger-outline"
                    size="sm"
                    disabled={isSuperAdmin}
                    onClick={() => openUnbindModal('email', 'unbind')}
                  >
                    解绑邮箱
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={isSuperAdmin}
                  onClick={() => openBindModal('email', 'bind')}
                >
                  绑定邮箱
                </Button>
              )}
            </div>
          </div>
        )}

        {contactModalType === 'phone' && (
          <div className="space-y-4">
            <div className="rounded-[var(--rad-sm)] bg-[var(--bg-sunken)] px-4 py-3 text-[13.5px]">
              <div className="text-[12px] text-[var(--ink-3)]">当前手机号</div>
              <div className="tnum mt-0.5 font-medium text-[var(--ink-1)]">{phone || '未绑定'}</div>
            </div>
            {isSuperAdmin && (
              <p className="text-[12.5px] text-[var(--ink-3)]">系统默认管理员账号暂不支持修改或解绑手机号。</p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              {phone ? (
                <>
                  {!phoneVerified && (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={isSuperAdmin}
                      onClick={() => openBindModal('phone', 'bind')}
                    >
                      立即验证
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isSuperAdmin}
                    onClick={() => openUnbindModal('phone', 'change')}
                  >
                    更换手机号
                  </Button>
                  <Button
                    variant="danger-outline"
                    size="sm"
                    disabled={isSuperAdmin}
                    onClick={() => openUnbindModal('phone', 'unbind')}
                  >
                    解绑手机号
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={isSuperAdmin}
                  onClick={() => openBindModal('phone', 'bind')}
                >
                  绑定手机号
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* 复用 BindingSection 绑定/验证/解绑弹窗 */}
      <BindingSection
        showBindModal={showBindModal}
        onCloseBindModal={() => setShowBindModal(false)}
        bindModalType={bindModalType}
        bindModalAction={bindModalAction}
        showUnbindModal={showUnbindModal}
        onCloseUnbindModal={() => setShowUnbindModal(false)}
        unbindType={unbindType}
        unbindAction={unbindAction}
        hasPassword={hasPassword}
        hasTOTPSecret={hasTOTPSecret}
        emailVerified={emailVerified}
        phoneVerified={phoneVerified}
        email={email}
        phone={phone}
        passkeys={passkeys}
        showToast={showToast}
        onSuccess={() => void fetchData()}
        onUnbindChangeComplete={handleUnbindChangeComplete}
      />

      <ConfirmDialog
        open={confirmModal.open}
        onClose={() => setConfirmModal((prev) => ({ ...prev, open: false }))}
        title={confirmModal.title}
        message={confirmModal.message}
        onConfirm={confirmModal.onConfirm}
        confirmLabel="确定"
        confirmVariant="danger"
      />

      <AvatarCropper
        open={showCropModal}
        onClose={() => setShowCropModal(false)}
        imageSrc={cropImageSrc}
        onCrop={handleCropComplete}
      />

      <Modal
        open={socialLinkOpen}
        onClose={closeSocialLinkModal}
        title={
          socialLinkFlow
            ? `绑定${socialProviders.find((p) => p.key === socialLinkFlow.providerKey)?.name || '第三方'}账号`
            : '绑定第三方账号'
        }
        description={
          socialLinkFlow?.mode === 'embed'
            ? '扫码确认后将自动绑定至当前 SSO 账号'
            : '在弹出的独立窗口中完成授权即可自动绑定'
        }
        size="sm"
      >
        {socialLinkFlow && (
          <SocialAuthFlowPanel
            key={`${socialLinkFlow.targetProvider}-${socialLinkFlow.mode}-${socialLinkFlow.retryToken}`}
            scene="bind"
            providerKey={socialLinkFlow.providerKey}
            targetProvider={socialLinkFlow.targetProvider}
            mode={socialLinkFlow.mode}
            authorizeBasePath={`/api/social/${socialLinkFlow.targetProvider}/link`}
            popupWindow={socialLinkFlow.popupWindow}
            hasReceivedCallback={hasSocialLinkCallback}
            onCancel={closeSocialLinkModal}
            onFallbackRedirect={() => {
              setSocialLinkOpen(false);
              window.location.assign(`/api/social/${socialLinkFlow.targetProvider}/link`);
            }}
            onOpenPopup={(nextPopup) => {
              socialLinkCallbackRef.current = false;
              const nextToken = ++socialLinkSeqRef.current;
              setSocialLinkFlow((prev) =>
                prev
                  ? {
                      ...prev,
                      mode: 'popup',
                      popupWindow: nextPopup,
                      retryToken: nextToken,
                    }
                  : null,
              );
            }}
            onPopupClosedByUser={() => {
              setSocialLinkOpen(false);
              const providerName =
                socialProviders.find((p) => p.key === socialLinkFlow.providerKey)?.name || '第三方';
              showToast(`已取消${providerName}授权窗口`, 'error');
            }}
          />
        )}
      </Modal>
    </div>
  );
}
