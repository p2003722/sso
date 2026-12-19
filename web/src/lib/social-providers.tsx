import type { ReactNode } from 'react';
import { Icon } from '@iconify/react';
import { GoogleMark, MicrosoftMark, XMark } from '@/components/icons/BrandMarks';

export interface SocialProviderMeta {
  key: string;
  name: string;
  icon: ReactNode;
}

/**
 * 全站第三方登录渠道图标与中文名共享配置：
 * 供社交登录按钮、跨端链接生成弹窗及二次确认页共用。
 */
export const SOCIAL_PROVIDERS: SocialProviderMeta[] = [
  {
    key: 'wechat',
    name: '微信',
    icon: <Icon icon="simple-icons:wechat" width={18} height={18} style={{ color: 'var(--brand-wechat)' }} />,
  },
  {
    key: 'qq',
    name: 'QQ',
    icon: <Icon icon="simple-icons:tencentqq" width={18} height={18} style={{ color: 'var(--brand-qq)' }} />,
  },
  {
    key: 'github',
    name: 'GitHub',
    icon: <Icon icon="simple-icons:github" width={18} height={18} style={{ color: 'var(--brand-github)' }} />,
  },
  {
    key: 'google',
    name: 'Google',
    icon: <GoogleMark size={18} />,
  },
  {
    key: 'apple',
    name: 'Apple',
    icon: <Icon icon="simple-icons:apple" width={18} height={18} style={{ color: 'var(--brand-apple)' }} />,
  },
  {
    key: 'weibo',
    name: '微博',
    icon: <Icon icon="simple-icons:sinaweibo" width={18} height={18} style={{ color: 'var(--brand-weibo)' }} />,
  },
  {
    key: 'gitee',
    name: 'Gitee',
    icon: <Icon icon="simple-icons:gitee" width={18} height={18} style={{ color: 'var(--brand-gitee)' }} />,
  },
  {
    key: 'gitcode',
    name: 'GitCode',
    icon: <Icon icon="simple-icons:gitcode" width={18} height={18} style={{ color: 'var(--brand-gitcode)' }} />,
  },
  {
    key: 'gitlab',
    name: 'GitLab',
    icon: <Icon icon="simple-icons:gitlab" width={18} height={18} style={{ color: 'var(--brand-gitlab)' }} />,
  },
  {
    key: 'discord',
    name: 'Discord',
    icon: <Icon icon="simple-icons:discord" width={18} height={18} style={{ color: 'var(--brand-discord)' }} />,
  },
  {
    key: 'feishu',
    name: '飞书',
    icon: <img src="/favicons/feishu.ico" alt="飞书" className="h-[18px] w-[18px] object-contain" />,
  },
  {
    key: 'microsoft',
    name: '微软',
    icon: <MicrosoftMark size={18} />,
  },
  {
    key: 'facebook',
    name: 'Facebook',
    icon: <Icon icon="simple-icons:facebook" width={18} height={18} style={{ color: 'var(--brand-facebook)' }} />,
  },
  {
    key: 'twitter',
    name: 'Twitter X',
    icon: <span className="inline-flex text-[var(--brand-x)]"><XMark size={18} /></span>,
  },
];

/**
 * 过滤并去重后端已启用的渠道列表（wechat 与 wechat_mp 在视图层合并为一个「微信」入口）。
 */
export function filterActiveSocialProviders(activeProviders: string[]): SocialProviderMeta[] {
  return SOCIAL_PROVIDERS.filter((p) => {
    if (p.key === 'wechat') {
      return activeProviders.includes('wechat') || activeProviders.includes('wechat_mp');
    }
    return activeProviders.includes(p.key);
  });
}

/**
 * 根据后端渠道标识解析人类可读的中文名称与图标。
 */
export function getSocialProviderDisplay(provider: string): SocialProviderMeta {
  const normalized = (provider || '').toLowerCase();
  if (normalized === 'wechat_mp') {
    const wx = SOCIAL_PROVIDERS[0];
    return { key: 'wechat_mp', name: '微信 (网页授权)', icon: wx.icon };
  }
  if (normalized === 'session') {
    return {
      key: 'session',
      name: '已登录账号',
      icon: <Icon icon="lucide:shield-check" width={18} height={18} className="text-[var(--accent)]" />,
    };
  }
  if (normalized === 'any' || !normalized) {
    return {
      key: 'any',
      name: '跨端通用登录',
      icon: <Icon icon="lucide:globe" width={18} height={18} className="text-[var(--accent)]" />,
    };
  }
  const matched = SOCIAL_PROVIDERS.find((p) => p.key === normalized);
  if (matched) return matched;
  return {
    key: normalized,
    name: provider.toUpperCase(),
    icon: <Icon icon="lucide:link-2" width={18} height={18} className="text-[var(--ink-2)]" />,
  };
}
