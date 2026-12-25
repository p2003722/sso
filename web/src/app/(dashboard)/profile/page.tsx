'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import Toast from '@/components/ui/Toast';
import { useRouter, useSearchParams } from 'next/navigation';
import Card from '@/components/ui/Card';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Avatar from '@/components/ui/Avatar';
import AvatarCropper from '@/components/ui/AvatarCropper';
import Badge from '@/components/ui/Badge';
import Select from '@/components/ui/Select';
import Spinner from '@/components/ui/Spinner';
import ProfileSkeleton from '@/components/skeleton/ProfileSkeleton';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Skeleton from '@/components/ui/Skeleton';
import { Icon } from '@iconify/react';
import { GoogleMark, MicrosoftMark, XMark } from '@/components/icons/BrandMarks';
import { devError } from '@/lib/utils';
import type { SocialIdentity, Passkey } from '@/types';

// Extracted components
import PasswordModal from './components/PasswordModal';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import { ModuleCard } from '@/components/layout/modules';
import TwoFactorSection from './components/TwoFactorSection';
import PasskeySection from './components/PasskeySection';
import CancelAccountModal from './components/CancelAccountModal';
import BindingSection from './components/BindingSection';

const ACTION_LABELS: Record<string, string> = {
  login: '密码登录',
  login_2fa: '两步验证登录',
  login_2fa_passkey: '通行密钥两步验证',
  social_bind_exist: '关联已有账号',
  social_bind_new: '创建关联账号',
  bind_phone_miniapp: '小程序绑定手机',
  miniapp_auto_register: '小程序自动建号',
  update_2fa_mode: '调整两步验证模式',
  revoke_other_sessions: '下线其他会话',
  session_auto_revoke: '会话超限清理',
  device_flow_approve: '设备登录授权',
  device_flow_deny: '拒绝设备登录',
  device_flow_token: '设备令牌发放',
  agent_delegation_request: 'Agent 委托请求',
  agent_delegation_approve: '批准 Agent 委托',
  agent_delegation_deny: '拒绝 Agent 委托',
  agent_delegation_consume: 'Agent 领取委托令牌',
  ai_assistant_chat: 'AI 助手对话',
  ai_assistant_disable_user: 'AI 助手禁用用户',
  ai_assistant_enable_user: 'AI 助手启用用户',
  ai_assistant_revoke_sessions: 'AI 助手强退会话',
  dynamic_client_register: '动态注册客户端',
  upload_avatar: '更新头像',
  update_profile: '更新资料',
  app_authorize: '授权应用',
  app_login: '应用登录',
  login_code: '验证码登录',
  social_login: '社交登录',
  miniapp_login: '小程序登录',
  logout: '登出',
  update_password: '修改密码',
  bind_email: '绑定邮箱',
  bind_phone: '绑定手机',
  enable_2fa: '开启 2FA',
  disable_2fa: '关闭 2FA',
  bind_passkey: '绑定通行密钥',
  login_passkey: '通行密钥登录',
};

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
  // Iconify simple-icons 无 feishu，按规范保留本地 favicon 引用（见清理报告例外清单）
  feishu: { icon: <img src="/favicons/feishu.ico" alt="飞书" className="h-[18px] w-[18px] object-contain" /> },
  microsoft: { icon: <MicrosoftMark size={18} /> },
  facebook: { icon: <Icon icon="simple-icons:facebook" width={18} style={{ color: 'var(--brand-facebook)' }} /> },
  twitter: { icon: <span className="inline-flex text-[var(--brand-x)]"><XMark size={18} /></span> },
};

/** 邮箱脱敏：保留 @ 前最多 3 位 + *** + 域名 */
function maskEmail(val: string): string {
  const idx = val.indexOf('@');
  if (idx <= 0) return '已绑定';
  const local = val.slice(0, idx);
  const domain = val.slice(idx);
  const prefix = local.slice(0, Math.min(3, Math.max(1, local.length - 1)));
  return `${prefix}***${domain}`;
}

/** 手机号脱敏：仅展示后 4 位 */
function maskPhone(val: string): string {
  const digits = val.trim();
  if (digits.length < 4) return '已绑定';
  return `****${digits.slice(-4)}`;
}

export default function ProfilePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [showCropModal, setShowCropModal] = useState(false);
  const [cropImageSrc, setCropImageSrc] = useState('');
  const [hasPassword, setHasPassword] = useState(false);
  const [emailVerified, setEmailVerified] = useState(false);
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [username, setUsername] = useState('');
  
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(false);
  const [hasTOTPSecret, setHasTOTPSecret] = useState(false);
  const [twoFactorMode, setTwoFactorMode] = useState<'loose' | 'smart' | 'strict'>('strict');
  const [is2FAForced, setIs2FAForced] = useState(false);

  const [loading, setLoading] = useState(true);
  const [linkedIdentities, setLinkedIdentities] = useState<SocialIdentity[]>([]);

  // Bound at states
  const [emailBoundAt, setEmailBoundAt] = useState<string | null>(null);
  const [phoneBoundAt, setPhoneBoundAt] = useState<string | null>(null);
  const [createdAt, setCreatedAt] = useState<string | null>(null);

  // Active providers state
  const [activeProviders, setActiveProviders] = useState<string[]>([]);

  // Passkey states
  const [passkeys, setPasskeys] = useState<Passkey[]>([]);

  // 右轨「最近活动」模块数据
  const [recentLogs, setRecentLogs] = useState<Array<{ id: string; action: string; ip_address?: string; location?: string; created_at: string }>>([]);

  // Toast notifications state
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  
  // Custom Confirm Modal state
  const [confirmModal, setConfirmModal] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({
    open: false,
    title: '',
    message: '',
    onConfirm: () => {},
  });

  useEffect(() => {
    let active = true;
    fetch('/api/user/logs?page=1&page_size=4', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.logs) setRecentLogs(data.logs);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // --- Modal visibility states (controlled by parent, rendered by child components) ---
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [show2FASetupModal, setShow2FASetupModal] = useState(false);
  const [show2FADisableModal, setShow2FADisableModal] = useState(false);
  const [pendingMode, setPendingMode] = useState<'loose' | 'smart' | 'strict' | null>(null);
  const [showPasskeyModal, setShowPasskeyModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [showBindModal, setShowBindModal] = useState(false);
  const [bindModalType, setBindModalType] = useState<'email' | 'phone'>('email');
  const [bindModalAction, setBindModalAction] = useState<'bind' | 'change'>('bind');
  const [showUnbindModal, setShowUnbindModal] = useState(false);
  const [unbindType, setUnbindType] = useState<'email' | 'phone' | 'totp'>('email');
  const [unbindAction, setUnbindAction] = useState<'unbind' | 'change'>('unbind');
  const [cancelVerifyType, setCancelVerifyType] = useState<'email' | 'sms' | 'totp'>('email');
  const [passkeyInitialRegMethod, setPasskeyInitialRegMethod] = useState('');

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
  };

  
  const [originalUsername, setOriginalUsername] = useState('');

  // Handle third-party account link success/error notifications from URL
  useEffect(() => {
    const bindStatus = searchParams.get('bind');
    const errorParam = searchParams.get('error');
    const providerKey = searchParams.get('provider');
    if (bindStatus === 'success') {
      const providerObj = socialProviders.find((p) => p.key === providerKey);
      const providerName = providerObj ? providerObj.name : '';
      const message = providerName ? `${providerName}账号绑定成功！` : '第三方账号绑定成功！';
      const timer = setTimeout(() => {
        showToast(message, 'success');
        router.replace('/profile');
      }, 0);
      return () => clearTimeout(timer);
    } else if (bindStatus === 'error') {
      const timer = setTimeout(() => {
        showToast(errorParam || '绑定第三方账号失败', 'error');
        router.replace('/profile');
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [searchParams, router]);

  const showConfirm = (title: string, message: string, onConfirm: () => void) => {
    setConfirmModal({
      open: true,
      title,
      message,
      onConfirm: () => {
        onConfirm();
        setConfirmModal((prev) => ({ ...prev, open: false }));
      },
    });
  };

  const fetchPasskeys = useCallback(async () => {
    try {
      const res = await fetch('/api/user/passkeys', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          setPasskeys(data);
        }
      }
    } catch (err) {
      devError('Failed to fetch passkeys:', err);
    }
  }, []);

  const fetchData = useCallback(async () => {
    try {
      const profileRes = await fetch('/api/user/profile', { credentials: 'include' });
      if (!profileRes.ok) {
        router.replace('/login');
        return;
      }
      const profileData = await profileRes.json();
      setDisplayName(profileData.display_name || '');
      setEmail(profileData.email || '');
      setPhone(profileData.phone || '');
      setAvatarUrl(profileData.avatar_url || '');
      setHasPassword(profileData.has_password || false);
      setEmailVerified(profileData.email_verified || false);
      setPhoneVerified(profileData.phone_verified || false);
      setUsername(profileData.username || '');
      setOriginalUsername(profileData.username || '');
      setTwoFactorEnabled(profileData.two_factor_enabled || false);
      setHasTOTPSecret(profileData.has_totp_secret || false);
      setTwoFactorMode(profileData.two_factor_mode || 'strict');
      setIs2FAForced(profileData.is_2fa_forced || false);
      setEmailBoundAt(profileData.email_bound_at || null);
      setPhoneBoundAt(profileData.phone_bound_at || null);
      setCreatedAt(profileData.created_at || null);

      const identitiesRes = await fetch('/api/user/identities', { credentials: 'include' });
      if (identitiesRes.ok) {
        const identitiesData = await identitiesRes.json();
        setLinkedIdentities(identitiesData.identities || []);
      }

      const providersRes = await fetch('/api/social/providers', { credentials: 'include' });
      if (providersRes.ok) {
        const providersData = await providersRes.json();
        setActiveProviders(providersData.providers || []);
      }

      await fetchPasskeys();
    } catch {
      // error handled silently
    } finally {
      setLoading(false);
    }
  }, [router, fetchPasskeys]);

  const handleUpdateTwoFactorMode = async (mode: 'loose' | 'smart' | 'strict') => {
    try {
      const res = await fetch('/api/user/profile/2fa-mode', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '更新失败');
      }
      setTwoFactorMode(mode);
      showToast('两步验证策略已更新', 'success');
      fetchData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新失败，请重试', 'error');
    }
  };

  const handleEnable2FAAndSetMode = async (mode: 'smart' | 'strict') => {
    try {
      const enableRes = await fetch('/api/auth/2fa/enable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });
      const enableData = await enableRes.json();
      if (!enableRes.ok) {
        throw new Error(enableData.error || '开启两步验证失败');
      }

      const modeRes = await fetch('/api/user/profile/2fa-mode', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const modeData = await modeRes.json();
      if (!modeRes.ok) {
        throw new Error(modeData.error || '设置验证策略失败');
      }

      setTwoFactorMode(mode);
      showToast('两步验证已成功开启并更新策略', 'success');
      fetchData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '开启失败，请重试', 'error');
    }
  };

  const handle2FASuccess = async () => {
    await fetchData();
    if (pendingMode) {
      try {
        const res = await fetch('/api/user/profile/2fa-mode', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: pendingMode }),
        });
        if (res.ok) {
          setTwoFactorMode(pendingMode);
          showToast('两步验证已开启并设置为指定策略', 'success');
        }
      } catch {
        // ignore
      } finally {
        setPendingMode(null);
      }
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchData();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchData]);

  const [savingNickname, setSavingNickname] = useState(false);
  const [savingUsername, setSavingUsername] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(null);
  const [usernameUnavailableReason, setUsernameUnavailableReason] = useState<string>('');
  const [checkingUsername, setCheckingUsername] = useState(false);

  const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,30}$/;

  const handleUsernameBlur = async () => {
    if (!username) {
      setUsernameAvailable(null);
      setUsernameUnavailableReason('');
      return;
    }
    if (username === originalUsername) {
      setUsernameAvailable(true);
      return;
    }
    if (username.length < 3 || username.length > 30) {
      setUsernameAvailable(false);
      setUsernameUnavailableReason('长度需在 3-30 个字符之间');
      return;
    }
    if (!USERNAME_REGEX.test(username)) {
      setUsernameAvailable(false);
      setUsernameUnavailableReason('只能包含英文字母、数字和下划线');
      return;
    }

    setCheckingUsername(true);
    try {
      const res = await fetch(`/api/auth/check-username?username=${encodeURIComponent(username)}`);
      if (res.ok) {
        const data = await res.json();
        setUsernameAvailable(data.available);
        setUsernameUnavailableReason(data.message || '已被占用');
      } else {
        setUsernameAvailable(null);
      }
    } catch {
      setUsernameAvailable(null);
    } finally {
      setCheckingUsername(false);
    }
  };

  const handleSaveNickname = async () => {
    setSavingNickname(true);
    try {
      const res = await fetch('/api/user/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ display_name: displayName }),
      });
      if (res.ok) {
        showToast('昵称保存成功！', 'success');
        fetchData();
      } else {
        const data = await res.json();
        showToast(data.error || '保存失败，请稍后重试', 'error');
      }
    } catch {
      showToast('保存失败，请稍后重试', 'error');
    } finally {
      setSavingNickname(false);
    }
  };

  const handleSaveUsername = async () => {
    if (!username) {
      showToast('用户名不能为空', 'error');
      return;
    }
    if (username.length < 3 || username.length > 30) {
      showToast('用户名长度需在 3-30 个字符之间', 'error');
      return;
    }
    if (!USERNAME_REGEX.test(username)) {
      showToast('用户名只能包含英文字母、数字和下划线', 'error');
      return;
    }
    if (!usernameAvailable && username !== originalUsername) {
      showToast(usernameUnavailableReason || '用户名不可用或已被占用', 'error');
      return;
    }
    setSavingUsername(true);
    try {
      const res = await fetch('/api/user/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ username: username }),
      });
      if (res.ok) {
        showToast('用户名保存成功！', 'success');
        fetchData();
      } else {
        const data = await res.json();
        showToast(data.error || '保存失败，请稍后重试', 'error');
      }
    } catch {
      showToast('保存失败，请稍后重试', 'error');
    } finally {
      setSavingUsername(false);
    }
  };

  const handleAvatarFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      showToast('文件大小不能超过 5MB', 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setCropImageSrc(reader.result as string);
      setShowCropModal(true);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleCropComplete = async (croppedBlob: Blob) => {
    setShowCropModal(false);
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
      if (res.ok) {
        setAvatarUrl(data.avatar_url);
        showToast('头像上传成功！', 'success');
      } else {
        showToast(data.error || '头像上传失败', 'error');
      }
    } catch {
      showToast('头像上传失败，请重试', 'error');
    } finally {
      setUploadingAvatar(false);
    }
  };

  // Open binding modal
  const openBindModal = (type: 'email' | 'phone', action: 'bind' | 'change') => {
    setBindModalType(type);
    setBindModalAction(action);
    setShowBindModal(true);
  };

  // Unbind Login Methods
  const handleUnbindMethod = (type: 'email' | 'phone' | 'totp') => {
    setUnbindType(type);
    setShowUnbindModal(true);
  };

  const handleLinkSocial = (provider: string) => {
    let targetProvider = provider;
    if (provider === 'wechat') {
      const isWeChatClient = typeof window !== 'undefined' && /MicroMessenger/i.test(window.navigator.userAgent);
      if (isWeChatClient && activeProviders.includes('wechat_mp')) {
        targetProvider = 'wechat_mp';
      } else if (activeProviders.includes('wechat')) {
        targetProvider = 'wechat';
      } else {
        targetProvider = activeProviders.includes('wechat_mp') ? 'wechat_mp' : 'wechat';
      }
    }
    window.location.assign(`/api/social/${targetProvider}/link`);
  };

  const handleUnlinkSocial = async (identityId: string) => {
    showConfirm(
      '解除绑定',
      '确定要解绑此第三方账号吗？',
      async () => {
        try {
          const res = await fetch(`/api/user/identities/${identityId}`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (res.ok) {
            setLinkedIdentities((prev) => prev.filter((id) => id.id !== identityId));
            showToast('解绑成功', 'success');
            fetchData(); // Reload to check for rules
          } else {
            const data = await res.json();
            showToast(data.error || '解绑失败', 'error');
          }
        } catch {
          showToast('解绑失败', 'error');
        }
      }
    );
  };

  const isBindingTimeValid = (boundAt: string | null, creationTime: string | null) => {
    const checkTimeStr = boundAt || creationTime;
    if (!checkTimeStr) return false;
    const checkTime = new Date(checkTimeStr).getTime();
    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
    return (Date.now() - checkTime) >= threeDaysMs;
  };

  const openCancelModal = () => {
    const emailValid = emailVerified && isBindingTimeValid(emailBoundAt, createdAt);
    const phoneValid = phoneVerified && isBindingTimeValid(phoneBoundAt, createdAt);
    const totpValid = twoFactorEnabled;

    if (totpValid) {
      setCancelVerifyType('totp');
    } else if (emailValid) {
      setCancelVerifyType('email');
    } else if (phoneValid) {
      setCancelVerifyType('sms');
    } else {
      setCancelVerifyType('email');
    }
    
    setShowCancelModal(true);
  };

  const handleOpen2FASetup = () => {
    if (hasTOTPSecret) {
      // Will be handled by TwoFactorSection via direct enable
      setShow2FASetupModal(true);
      return;
    }
    setShow2FASetupModal(true);
  };

  const handleOpen2FADisable = () => {
    setShow2FADisableModal(true);
  };

  const visibleProviders = socialProviders.filter((p) => {
    if (p.key === 'wechat') {
      return (
        activeProviders.includes('wechat') ||
        activeProviders.includes('wechat_mp') ||
        linkedIdentities.some((id) => id.provider === 'wechat' || id.provider === 'wechat_mp' || id.provider === 'wechat_miniapp')
      );
    }
    return activeProviders.includes(p.key) || linkedIdentities.some((id) => id.provider === p.key);
  });

  // Handle unbind 'change' flow completion
  const handleUnbindChangeComplete = (type: 'email' | 'phone' | 'totp') => {
    setShowUnbindModal(false);
    if (type === 'totp') {
      // Auto-open 2FA setup flow
      setShow2FASetupModal(true);
    } else {
      // Open bind modal for the new email/phone
      openBindModal(type, 'change');
    }
  };

  const securityCompletedCount = (() => {
    let count = 0;
    if (hasPassword) count += 1;
    if (email && emailVerified) count += 1;
    if (phone && phoneVerified) count += 1;
    if (twoFactorEnabled) count += 1;
    if (passkeys && passkeys.length > 0) count += 1;
    return count;
  })();
  const securityScore = securityCompletedCount * 20;
  const securityRemainingCount = 5 - securityCompletedCount;
  const securityHeading =
    securityScore === 100
      ? '你的账号受到全面保护'
      : securityScore >= 50
        ? `还有 ${securityRemainingCount} 项安全设置可以完善`
        : '账号存在安全风险，建议立即完善';
  const securityToneColor =
    securityScore === 100
      ? 'var(--ok)'
      : securityScore >= 50
        ? 'var(--accent)'
        : 'var(--warn)';

  if (loading) {
    return <ProfileSkeleton />;
  }

  return (
    <div className="anim-page-in flex flex-col gap-6">
      {/* 右轨粘性模块：保留最近活动与账号信息 */}
      <ModulesPortal>
        <ModuleCard
          title="最近活动"
          action={
            <Link href="/logs" className="text-[12px] font-medium text-[var(--accent)] hover:underline">
              全部
            </Link>
          }
        >
          {recentLogs.length === 0 ? (
            <div className="flex flex-col gap-2.5 py-1">
              <Skeleton width="100%" height="14px" />
              <Skeleton width="88%" height="14px" />
              <Skeleton width="94%" height="14px" />
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)]">
              {recentLogs.map((log) => (
                <div key={log.id} className="flex items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0 text-[12.5px]">
                  <div className="min-w-0 flex-1 truncate">
                    <span className="font-medium text-[var(--ink-1)]">
                      {ACTION_LABELS[log.action] || log.action}
                    </span>
                    {log.location && (
                      <span className="ml-1.5 text-[var(--ink-3)]">· {log.location}</span>
                    )}
                  </div>
                  <span className="tnum shrink-0 whitespace-nowrap font-mono text-[11px] text-[var(--ink-3)]">
                    {new Date(log.created_at).toLocaleString('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </ModuleCard>

        <ModuleCard title="账号信息">
          <dl className="divide-y divide-[var(--border-hairline)] text-[12.5px]">
            <div className="flex items-center justify-between gap-3 py-2.5 first:pt-0">
              <dt className="shrink-0 text-[var(--ink-3)]">用户名</dt>
              <dd className="tnum min-w-0 truncate font-medium text-[var(--ink-1)]">
                @{username}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="shrink-0 text-[var(--ink-3)]">注册于</dt>
              <dd className="tnum font-medium text-[var(--ink-1)]">
                {createdAt ? new Date(createdAt).toLocaleDateString('zh-CN') : '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="shrink-0 text-[var(--ink-3)]">邮箱</dt>
              <dd className="tnum min-w-0 truncate font-medium text-[var(--ink-1)]">
                {email ? maskEmail(email) : '未绑定'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5 last:pb-0">
              <dt className="shrink-0 text-[var(--ink-3)]">手机</dt>
              <dd className="tnum font-medium text-[var(--ink-1)]">
                {phone ? maskPhone(phone) : '未绑定'}
              </dd>
            </div>
          </dl>
        </ModuleCard>
      </ModulesPortal>

      {/* 居中欢迎区（对标大厂账号首页） */}
      <PageHeadPortal>
        <div className="flex flex-col items-center border-b border-[var(--border-hairline)] pb-6 text-center">
          <button
            type="button"
            onClick={() => !uploadingAvatar && document.getElementById('avatar-upload')?.click()}
            disabled={uploadingAvatar}
            title="更换头像"
            aria-label="更换头像"
            className="group relative h-[88px] w-[88px] shrink-0 cursor-pointer overflow-hidden rounded-full border border-[var(--border-hairline)] bg-[var(--bg-sunken)] disabled:cursor-not-allowed"
          >
            {avatarUrl ? (
              <img src={avatarUrl} alt={displayName || '用户头像'} className="block h-full w-full object-cover" />
            ) : (
              <Avatar name={displayName || username || 'U'} src={avatarUrl} size="lg" className="!h-full !w-full !text-[32px]" />
            )}
            {uploadingAvatar ? (
              <div className="absolute inset-0 grid place-items-center bg-[var(--scrim)]">
                <Spinner size="sm" className="!border-white/30 !border-t-white" />
              </div>
            ) : (
              <div className="absolute inset-0 grid place-items-center bg-[var(--scrim)] opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                <Icon icon="lucide:camera" width={20} height={20} className="text-white" />
              </div>
            )}
          </button>
          <input
            type="file"
            id="avatar-upload"
            accept="image/*"
            onChange={handleAvatarFileChange}
            className="hidden"
          />

          <h1 className="mt-4 text-[clamp(24px,2.6vw,32px)] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
            欢迎，{displayName || username}
          </h1>
          <p className="mt-1.5 max-w-[46ch] text-[14px] text-[var(--ink-2)]">
            管理你的信息、隐私与安全，让账号更好地为你服务
          </p>

          {(emailVerified && email) || (phoneVerified && phone) || twoFactorEnabled ? (
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              {email && emailVerified && <Badge variant="success">邮箱已验证</Badge>}
              {phone && phoneVerified && <Badge variant="success">手机已绑定</Badge>}
              {twoFactorEnabled && <Badge variant="primary">2FA</Badge>}
            </div>
          ) : null}
        </div>
      </PageHeadPortal>

      {/* 单列信息流（中栏） */}
      <div className="flex flex-col gap-6">
        {/* 安全检查卡 */}
        <Card>
          <div className="mb-4 flex items-center justify-between gap-2">
            <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--ink-1)]">
              账号安全检查
            </h2>
            <Badge
              variant={
                securityScore === 100
                  ? 'success'
                  : securityScore >= 50
                    ? 'warning'
                    : 'default'
              }
            >
              {securityScore === 100 ? '极佳' : securityScore >= 50 ? '良好' : '待加强'}
            </Badge>
          </div>

          <div className="grid gap-6 @2xl:grid-cols-[220px_1fr] @2xl:items-center">
            <div className="flex flex-col items-center justify-center gap-3 rounded-[var(--rad-md)] bg-[var(--bg-rail)] px-4 py-5 text-center">
              <Icon
                icon={securityScore === 100 ? 'lucide:shield-check' : 'lucide:shield-alert'}
                width={26}
                height={26}
                style={{ color: securityToneColor }}
              />
              <div className="relative flex h-[88px] w-[88px] items-center justify-center">
                <svg width="88" height="88" viewBox="0 0 88 88" aria-hidden="true" className="-rotate-90">
                  <circle
                    cx="44"
                    cy="44"
                    r="36"
                    fill="none"
                    stroke="var(--border-hairline)"
                    strokeWidth="8"
                  />
                  <circle
                    cx="44"
                    cy="44"
                    r="36"
                    fill="none"
                    stroke={securityToneColor}
                    strokeWidth="8"
                    strokeLinecap="round"
                    strokeDasharray="226.2"
                    strokeDashoffset={226.2 * (1 - securityScore / 100)}
                    className="transition-[stroke-dashoffset] duration-300 ease-[var(--ease-out)]"
                  />
                </svg>
                <div className="tnum absolute flex items-baseline gap-0.5 text-[20px] font-bold tracking-[-0.03em] text-[var(--ink-1)]">
                  <span>{securityScore}</span>
                  <span className="text-[10.5px] font-medium text-[var(--ink-3)]">/100</span>
                </div>
              </div>
              <p className="text-[13.5px] font-medium leading-snug text-[var(--ink-1)]">
                {securityHeading}
              </p>
            </div>

            <div className="divide-y divide-[var(--border-hairline)]">
              <button
                type="button"
                onClick={() => { if (!hasPassword) setShowPasswordModal(true); }}
                disabled={hasPassword}
                className={`flex w-full items-center gap-3 py-2.5 first:pt-0 text-left text-[13px] transition-colors ${
                  hasPassword
                    ? 'cursor-default text-[var(--ink-2)]'
                    : 'cursor-pointer rounded-[var(--rad-xs)] px-1.5 text-[var(--ink-1)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                    hasPassword
                      ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                      : 'bg-[var(--bg-sunken)] text-[var(--ink-3)]'
                  }`}
                >
                  <Icon icon={hasPassword ? 'lucide:check' : 'lucide:plus'} width={12} height={12} />
                </span>
                <span className="truncate">
                  <strong className="font-medium text-[var(--ink-1)]">账号密码</strong>
                  <span className="text-[var(--ink-3)]"> · {hasPassword ? '已设置' : '点击设置'}</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!(email && emailVerified)) {
                    setBindModalType('email');
                    setBindModalAction('bind');
                    setShowBindModal(true);
                  }
                }}
                disabled={Boolean(email && emailVerified)}
                className={`flex w-full items-center gap-3 py-2.5 text-left text-[13px] transition-colors ${
                  email && emailVerified
                    ? 'cursor-default text-[var(--ink-2)]'
                    : 'cursor-pointer rounded-[var(--rad-xs)] px-1.5 text-[var(--ink-1)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                    email && emailVerified
                      ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                      : 'bg-[var(--bg-sunken)] text-[var(--ink-3)]'
                  }`}
                >
                  <Icon icon={email && emailVerified ? 'lucide:check' : 'lucide:plus'} width={12} height={12} />
                </span>
                <span className="truncate">
                  <strong className="font-medium text-[var(--ink-1)]">电子邮箱</strong>
                  <span className="text-[var(--ink-3)]"> · {email && emailVerified ? '已验证' : '点击绑定'}</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!(phone && phoneVerified)) {
                    setBindModalType('phone');
                    setBindModalAction('bind');
                    setShowBindModal(true);
                  }
                }}
                disabled={Boolean(phone && phoneVerified)}
                className={`flex w-full items-center gap-3 py-2.5 text-left text-[13px] transition-colors ${
                  phone && phoneVerified
                    ? 'cursor-default text-[var(--ink-2)]'
                    : 'cursor-pointer rounded-[var(--rad-xs)] px-1.5 text-[var(--ink-1)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                    phone && phoneVerified
                      ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                      : 'bg-[var(--bg-sunken)] text-[var(--ink-3)]'
                  }`}
                >
                  <Icon icon={phone && phoneVerified ? 'lucide:check' : 'lucide:plus'} width={12} height={12} />
                </span>
                <span className="truncate">
                  <strong className="font-medium text-[var(--ink-1)]">手机绑定</strong>
                  <span className="text-[var(--ink-3)]"> · {phone && phoneVerified ? '已绑定' : '点击绑定'}</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => { if (!twoFactorEnabled) handleOpen2FASetup(); }}
                disabled={twoFactorEnabled}
                className={`flex w-full items-center gap-3 py-2.5 text-left text-[13px] transition-colors ${
                  twoFactorEnabled
                    ? 'cursor-default text-[var(--ink-2)]'
                    : 'cursor-pointer rounded-[var(--rad-xs)] px-1.5 text-[var(--ink-1)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                    twoFactorEnabled
                      ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                      : 'bg-[var(--bg-sunken)] text-[var(--ink-3)]'
                  }`}
                >
                  <Icon icon={twoFactorEnabled ? 'lucide:check' : 'lucide:plus'} width={12} height={12} />
                </span>
                <span className="truncate">
                  <strong className="font-medium text-[var(--ink-1)]">两步验证</strong>
                  <span className="text-[var(--ink-3)]"> · {twoFactorEnabled ? '已开启' : '点击开启'}</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => { if (passkeys.length === 0) setShowPasskeyModal(true); }}
                disabled={passkeys.length > 0}
                className={`flex w-full items-center gap-3 py-2.5 last:pb-0 text-left text-[13px] transition-colors ${
                  passkeys.length > 0
                    ? 'cursor-default text-[var(--ink-2)]'
                    : 'cursor-pointer rounded-[var(--rad-xs)] px-1.5 text-[var(--ink-1)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                    passkeys.length > 0
                      ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                      : 'bg-[var(--bg-sunken)] text-[var(--ink-3)]'
                  }`}
                >
                  <Icon icon={passkeys.length > 0 ? 'lucide:check' : 'lucide:plus'} width={12} height={12} />
                </span>
                <span className="truncate">
                  <strong className="font-medium text-[var(--ink-1)]">通行密钥</strong>
                  <span className="text-[var(--ink-3)]"> · {passkeys.length > 0 ? `${passkeys.length} 个` : '点击添加'}</span>
                </span>
              </button>
            </div>
          </div>
        </Card>

        {/* 快捷磁贴网格 */}
        <div className="grid gap-3 @lg:grid-cols-2 @4xl:grid-cols-3">
          {[
            {
              key: 'basic',
              kind: 'anchor' as const,
              href: '#sec-basic',
              icon: 'lucide:user-round',
              title: '个人资料',
              desc: '昵称与唯一用户名',
              soft: 'var(--accent-soft)',
              fg: 'var(--accent)',
            },
            {
              key: 'login',
              kind: 'anchor' as const,
              href: '#sec-login',
              icon: 'lucide:key-round',
              title: '登录方式',
              desc: '密码、邮箱与通行密钥',
              soft: 'var(--ok-soft)',
              fg: 'var(--ok)',
            },
            {
              key: 'social',
              kind: 'anchor' as const,
              href: '#sec-social',
              icon: 'lucide:link-2',
              title: '三方账号',
              desc: '微信、GitHub 等关联',
              soft: 'var(--bg-sunken)',
              fg: 'var(--ink-1)',
            },
            {
              key: 'sessions',
              kind: 'route' as const,
              href: '/sessions',
              icon: 'lucide:monitor-smartphone',
              title: '设备与会话',
              desc: '管理并下线活跃设备',
              soft: 'var(--warn-soft)',
              fg: 'var(--warn)',
            },
            {
              key: 'apps',
              kind: 'route' as const,
              href: '/authorized-apps',
              icon: 'lucide:blocks',
              title: '应用授权',
              desc: '查看或撤销 OIDC 授权',
              soft: 'var(--accent-soft)',
              fg: 'var(--accent)',
            },
            {
              key: 'logs',
              kind: 'route' as const,
              href: '/logs',
              icon: 'lucide:scroll-text',
              title: '安全日志',
              desc: '追溯登录与变更记录',
              soft: 'var(--ok-soft)',
              fg: 'var(--ok)',
            },
          ].map((tile) => {
            const tileCls =
              'group flex items-start gap-3.5 rounded-[var(--rad-md)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 transition-all duration-150 hover:-translate-y-0.5 hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]';
            const inner = (
              <>
                <span
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
                  style={{ backgroundColor: tile.soft, color: tile.fg }}
                >
                  <Icon icon={tile.icon} width={18} height={18} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2 text-[14px] font-semibold text-[var(--ink-1)]">
                    <span className="truncate">{tile.title}</span>
                    <Icon
                      icon="lucide:chevron-right"
                      width={15}
                      height={15}
                      className="shrink-0 text-[var(--ink-3)] transition-transform group-hover:translate-x-0.5"
                    />
                  </span>
                  <span className="mt-0.5 block truncate text-[12.5px] text-[var(--ink-3)]">
                    {tile.desc}
                  </span>
                </span>
              </>
            );

            return tile.kind === 'anchor' ? (
              <a key={tile.key} href={tile.href} className={tileCls}>
                {inner}
              </a>
            ) : (
              <Link key={tile.key} href={tile.href} className={tileCls}>
                {inner}
              </Link>
            );
          })}
        </div>

        <span id="sec-basic" className="block scroll-mt-20" />
        {/* 基础资料设置 */}
        <Card>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-[var(--ink-1)]">
              基础资料设置
            </h2>
          </div>

          <div className="divide-y divide-[var(--border-hairline)]">
            <div className="grid grid-cols-1 gap-2 py-4 @lg:grid-cols-[160px_1fr] sm:items-start sm:gap-5">
              <div className="pt-2 text-[13.5px] font-medium text-[var(--ink-2)]">用户昵称</div>
              <div className="flex items-start gap-2.5">
                <div className="min-w-0 flex-1">
                  <Input
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="请输入您的昵称"
                    hint="展示给授权应用的名称"
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  shape="rounded"
                  onClick={handleSaveNickname}
                  loading={savingNickname}
                  disabled={!displayName.trim()}
                  className="h-10 shrink-0 whitespace-nowrap"
                >
                  保存
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 pt-4 @lg:grid-cols-[160px_1fr] sm:items-start sm:gap-5">
              <div className="pt-2 text-[13.5px] font-medium text-[var(--ink-2)]">唯一用户名</div>
              <div className="flex flex-col gap-2">
                <div className="flex items-start gap-2.5">
                  <div className="min-w-0 flex-1">
                    <Input
                      value={username}
                      onChange={(e) => {
                        setUsername(e.target.value);
                        setUsernameAvailable(null);
                      }}
                      onBlur={handleUsernameBlur}
                      placeholder="3-30 位字母、数字或下划线"
                      disabled={originalUsername === 'admin'}
                      hint="字母 / 数字 / 下划线 · 30 天可改一次"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    shape="rounded"
                    onClick={handleSaveUsername}
                    loading={savingUsername}
                    disabled={
                      originalUsername === 'admin' ||
                      username === originalUsername ||
                      checkingUsername ||
                      usernameAvailable === false ||
                      !USERNAME_REGEX.test(username)
                    }
                    className="h-10 shrink-0 whitespace-nowrap"
                  >
                    保存
                  </Button>
                </div>

                {username && username !== originalUsername && (
                  <div className="text-[12px]">
                    {checkingUsername ? (
                      <span className="text-[var(--ink-3)]">正在校验可用性…</span>
                    ) : usernameAvailable === true ? (
                      <span className="inline-flex items-center gap-1 font-medium text-[var(--ok)]">
                        <Icon icon="lucide:circle-check" width={13} height={13} />
                        用户名可用
                      </span>
                    ) : usernameAvailable === false ? (
                      <span className="inline-flex items-center gap-1 font-medium text-[var(--err)]">
                        <Icon icon="lucide:circle-x" width={13} height={13} />
                        {usernameUnavailableReason || '已被占用'}
                      </span>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          </div>
        </Card>

        <span id="sec-login" className="block scroll-mt-20" />
        {/* 登录方式与账号安全 */}
        <Card>
          <h2 className="mb-2 text-[17px] font-semibold tracking-[-0.01em] text-[var(--ink-1)]">
            登录方式与账号安全
          </h2>

          <div className="divide-y divide-[var(--border-hairline)]">
            {/* Password Method */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-semibold text-[var(--ink-1)]">账号密码</span>
                  <Badge variant={hasPassword ? 'success' : 'warning'}>
                    {hasPassword ? '已设置' : '未设置'}
                  </Badge>
                </div>
                <span className="text-[13px] text-[var(--ink-3)]">用于账号的基础账号密码登录</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={() => setShowPasswordModal(true)}>
                  {hasPassword ? '修改' : '设置'}
                </Button>
              </div>
            </div>

            {/* Email Method */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-semibold text-[var(--ink-1)]">电子邮箱</span>
                  {email ? (
                    <Badge variant={emailVerified ? 'success' : 'warning'}>
                      {emailVerified ? '已绑定' : '未验证'}
                    </Badge>
                  ) : (
                    <Badge variant="default">未绑定</Badge>
                  )}
                </div>
                <span className="tnum truncate text-[13px] text-[var(--ink-3)]">
                  {email ? `当前邮箱：${email}` : '用于接收安全通知及进行邮箱验证码登录'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {email ? (
                  <>
                    {!emailVerified && (
                      <Button type="button" variant="secondary" size="sm" onClick={() => openBindModal('email', 'bind')}>
                        验证
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setUnbindAction('change');
                        handleUnbindMethod('email');
                      }}
                      disabled={originalUsername === 'admin'}
                    >
                      更换
                    </Button>
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      onClick={() => {
                        setUnbindAction('unbind');
                        handleUnbindMethod('email');
                      }}
                      disabled={originalUsername === 'admin'}
                    >
                      解绑
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => openBindModal('email', 'bind')}
                    disabled={originalUsername === 'admin'}
                  >
                    绑定
                  </Button>
                )}
              </div>
            </div>

            {/* Phone Method */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-semibold text-[var(--ink-1)]">手机号码</span>
                  {phone ? (
                    <Badge variant={phoneVerified ? 'success' : 'warning'}>
                      {phoneVerified ? '已绑定' : '未验证'}
                    </Badge>
                  ) : (
                    <Badge variant="default">未绑定</Badge>
                  )}
                </div>
                <span className="tnum truncate text-[13px] text-[var(--ink-3)]">
                  {phone ? `当前手机：${phone}` : '用于进行短信快捷验证码登录'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {phone ? (
                  <>
                    {!phoneVerified && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => openBindModal('phone', 'bind')}
                        disabled={originalUsername === 'admin'}
                      >
                        验证
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setUnbindAction('change');
                        handleUnbindMethod('phone');
                      }}
                      disabled={originalUsername === 'admin'}
                    >
                      更换
                    </Button>
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      onClick={() => {
                        setUnbindAction('unbind');
                        handleUnbindMethod('phone');
                      }}
                      disabled={originalUsername === 'admin'}
                    >
                      解绑
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => openBindModal('phone', 'bind')}
                    disabled={originalUsername === 'admin'}
                  >
                    绑定
                  </Button>
                )}
              </div>
            </div>

            {/* Authenticator App (TOTP) */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-semibold text-[var(--ink-1)]">验证器 App (TOTP)</span>
                  <Badge variant={hasTOTPSecret ? 'success' : 'default'}>
                    {hasTOTPSecret ? '已绑定' : '未绑定'}
                  </Badge>
                </div>
                <span className="text-[13px] text-[var(--ink-3)]">使用安全验证器 App 生成动态验证码</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {hasTOTPSecret ? (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setUnbindAction('change');
                        handleUnbindMethod('totp');
                      }}
                    >
                      更换
                    </Button>
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      onClick={() => {
                        setUnbindAction('unbind');
                        handleUnbindMethod('totp');
                      }}
                    >
                      解绑
                    </Button>
                  </>
                ) : (
                  <Button type="button" variant="secondary" size="sm" onClick={() => setShow2FASetupModal(true)}>
                    绑定
                  </Button>
                )}
              </div>
            </div>

            {/* Passkey (WebAuthn) Method */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-semibold text-[var(--ink-1)]">通行密钥凭证</span>
                  <Badge variant={passkeys.length > 0 ? 'success' : 'default'}>
                    {passkeys.length > 0 ? `已绑定 ${passkeys.length} 个设备` : '未绑定'}
                  </Badge>
                </div>
                <span className="text-[13px] text-[var(--ink-3)]">使用设备的生物识别进行安全无密登录</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    let firstMethod = '';
                    if (hasTOTPSecret) {
                      firstMethod = 'totp';
                    } else if (phoneVerified && phone) {
                      firstMethod = 'phone';
                    } else if (emailVerified && email) {
                      firstMethod = 'email';
                    }
                    setPasskeyInitialRegMethod(firstMethod);
                    setShowPasskeyModal(true);
                  }}
                >
                  管理
                </Button>
              </div>
            </div>

            {/* Two-Factor Authentication (2FA) Method */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-semibold text-[var(--ink-1)]">两步验证 (2FA)</span>
                  <Badge variant={((twoFactorEnabled && twoFactorMode !== 'loose') || is2FAForced) ? 'success' : 'default'}>
                    {((twoFactorEnabled && twoFactorMode !== 'loose') || is2FAForced)
                      ? is2FAForced
                        ? '已启用 (管理员强制)'
                        : '已启用'
                      : '已关闭'}
                  </Badge>
                </div>
                <span className="text-[13px] text-[var(--ink-3)]">
                  管理在登录或敏感操作时的二次安全验证（开启需先绑定至少一种验证方式）
                </span>
              </div>
              <div className="w-full shrink-0 sm:w-[186px]">
                <Select
                  options={[
                    !is2FAForced && { value: 'off', label: '已关闭 (登录免验)' },
                    { value: 'smart', label: '智能模式 (异地验证)' },
                    { value: 'strict', label: '严格模式 (每次验证)' },
                  ].filter(Boolean) as { value: string; label: string }[]}
                  value={
                    is2FAForced
                      ? ((!twoFactorEnabled || twoFactorMode === 'loose') ? 'smart' : twoFactorMode)
                      : ((!twoFactorEnabled || twoFactorMode === 'loose') ? 'off' : twoFactorMode)
                  }
                  onChange={(val) => {
                    if (val === 'off') {
                      if (twoFactorEnabled && twoFactorMode !== 'loose') {
                        handleOpen2FADisable();
                      }
                    } else if (val === 'smart' || val === 'strict') {
                      if (!twoFactorEnabled || twoFactorMode === 'loose') {
                        const hasAnyVerifyMethod = hasTOTPSecret || phoneVerified || emailVerified;
                        if (!hasAnyVerifyMethod) {
                          showToast('请先在上方绑定并验证至少一种方式（邮箱、手机或验证器 App）后再启用两步验证', 'error');
                          return;
                        }
                        handleEnable2FAAndSetMode(val as 'smart' | 'strict');
                      } else {
                        handleUpdateTwoFactorMode(val as 'smart' | 'strict');
                      }
                    }
                  }}
                  className="!h-9 text-[12.5px]"
                />
              </div>
            </div>
          </div>
        </Card>

        <span id="sec-social" className="block scroll-mt-20" />
        {/* Social Linked Accounts（Hairline 网格，不套卡片） */}
        {visibleProviders.length > 0 ? (
          <Card>
            <h2 className="mb-4 text-[17px] font-semibold tracking-[-0.01em] text-[var(--ink-1)]">
              三方账号绑定
            </h2>
            <div className="grid grid-cols-1 gap-px overflow-hidden rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--border-hairline)] @lg:grid-cols-2 @4xl:grid-cols-3">
              {visibleProviders.map((provider) => {
                const link =
                  provider.key === 'wechat'
                    ? linkedIdentities.find(
                        (id) =>
                          id.provider === 'wechat' ||
                          id.provider === 'wechat_mp' ||
                          id.provider === 'wechat_miniapp',
                      )
                    : linkedIdentities.find((id) => id.provider === provider.key);
                const isLinked = !!link;
                const linkUser = link ? (link.provider_name || link.provider_email || '已授权') : '';
                const meta = socialMetadata[provider.key] || { icon: null };

                return (
                  <div
                    key={provider.key}
                    className="flex min-h-[124px] flex-col justify-between bg-[var(--bg-surface)] p-4 transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                  >
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {meta.icon && (
                          <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center">
                            {meta.icon}
                          </span>
                        )}
                        <span className="text-[14px] font-semibold text-[var(--ink-1)]">
                          {provider.name}
                        </span>
                      </div>
                      {isLinked ? (
                        <Badge variant="success">已绑定</Badge>
                      ) : (
                        <span className="text-[11.5px] text-[var(--ink-3)]">未绑定</span>
                      )}
                    </div>

                    <div className="mb-3.5 flex min-h-[22px] items-center">
                      {isLinked && linkUser ? (
                        <div className="flex w-full items-center gap-1 overflow-hidden text-[12.5px] text-[var(--ink-2)]">
                          <span className="shrink-0 text-[var(--ink-3)]">账号:</span>
                          <span className="truncate font-medium text-[var(--ink-1)]" title={linkUser}>
                            {linkUser}
                          </span>
                        </div>
                      ) : (
                        <span className="text-[12px] text-[var(--ink-3)]">暂未绑定账号</span>
                      )}
                    </div>

                    <div>
                      {isLinked ? (
                        <Button
                          type="button"
                          variant="danger-outline"
                          size="sm"
                          fullWidth
                          onClick={() => handleUnlinkSocial(link.id)}
                        >
                          解绑
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          fullWidth
                          onClick={() => handleLinkSocial(provider.key)}
                        >
                          绑定
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        ) : (
          <Card>
            <h2 className="mb-1.5 text-[17px] font-semibold tracking-[-0.01em] text-[var(--ink-1)]">
              三方账号绑定
            </h2>
            <p className="text-[13px] text-[var(--ink-3)]">
              当前实例暂未启用第三方登录渠道，如需绑定请联系管理员在系统设置中配置。
            </p>
          </Card>
        )}

        <span id="sec-safety" className="block scroll-mt-20" />
        {/* Danger Zone & Account Ops */}
        <Card className="border-[var(--err)]/25">
          <h2 className="mb-1.5 text-[16px] font-semibold text-[var(--err)]">
            账户安全敏感操作
          </h2>
          <p className="mb-4 text-[13px] text-[var(--ink-3)]">
            在此进行账号登录密码的修改重置，或提交账户注销申请。
          </p>
          <div className="flex flex-wrap gap-2.5">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowPasswordModal(true)}
            >
              {hasPassword ? '修改登录密码' : '设置登录密码'}
            </Button>
            <Button
              type="button"
              variant="danger-outline"
              size="sm"
              onClick={openCancelModal}
              disabled={originalUsername === 'admin'}
            >
              申请注销账号
            </Button>
          </div>
        </Card>
      </div>

      {/* ===== Extracted Component Modals ===== */}

      {/* Password Modal */}
      <PasswordModal
        isOpen={showPasswordModal}
        onClose={() => setShowPasswordModal(false)}
        hasPassword={hasPassword}
        showToast={showToast}
        onSuccess={fetchData}
      />

      {/* Two-Factor Setup & Disable Modals */}
      <TwoFactorSection
        showSetupModal={show2FASetupModal}
        onCloseSetupModal={() => setShow2FASetupModal(false)}
        showDisableModal={show2FADisableModal}
        onCloseDisableModal={() => setShow2FADisableModal(false)}
        hasPassword={hasPassword}
        hasTOTPSecret={hasTOTPSecret}
        emailVerified={emailVerified}
        phoneVerified={phoneVerified}
        email={email}
        phone={phone}
        passkeys={passkeys}
        showToast={showToast}
        onSuccess={handle2FASuccess}
      />

      {/* Passkey Management & Unbind Modals */}
      <PasskeySection
        showManageModal={showPasskeyModal}
        onCloseManageModal={() => setShowPasskeyModal(false)}
        hasPassword={hasPassword}
        hasTOTPSecret={hasTOTPSecret}
        emailVerified={emailVerified}
        phoneVerified={phoneVerified}
        email={email}
        phone={phone}
        passkeys={passkeys}
        showToast={showToast}
        onSuccess={fetchData}
        initialRegMethod={passkeyInitialRegMethod}
      />

      {/* Bind/Change & Unbind Modals */}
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
        onSuccess={fetchData}
        onUnbindChangeComplete={handleUnbindChangeComplete}
      />

      {/* Cancel Account Modal */}
      <CancelAccountModal
        isOpen={showCancelModal}
        onClose={() => setShowCancelModal(false)}
        email={email}
        phone={phone}
        emailVerified={emailVerified}
        phoneVerified={phoneVerified}
        twoFactorEnabled={twoFactorEnabled}
        emailBoundAt={emailBoundAt}
        phoneBoundAt={phoneBoundAt}
        createdAt={createdAt}
        passkeys={passkeys}
        initialVerifyType={cancelVerifyType}
        showToast={showToast}
        onSuccess={() => router.replace('/login')}
      />

      {/* Custom Toast */}
      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast(null)}
        />
      )}

      {/* Radix ConfirmDialog */}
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
    </div>
  );
}
