'use client';

import { useState } from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Toast from '@/components/ui/Toast';
import { cn } from '@/lib/utils';

interface SnippetTab {
  key: string;
  label: string;
  title: string;
  code: string;
}

const SSO_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || 'https://sso.example.com').replace(/\/$/, '');

const SNIPPETS: SnippetTab[] = [
  {
    key: 'oidc',
    label: 'OIDC 发现端点',
    title: '标准 OpenID Connect 发现与 PKCE 授权',
    code: `GET /.well-known/openid-configuration HTTP/1.1

{
  "issuer": "${SSO_BASE_URL}",
  "authorization_endpoint": "${SSO_BASE_URL}/api/oauth/authorize",
  "token_endpoint": "${SSO_BASE_URL}/api/oauth/token",
  "jwks_uri": "${SSO_BASE_URL}/.well-known/jwks.json",
  "code_challenge_methods_supported": ["S256"]
}`,
  },
  {
    key: 'device',
    label: 'CLI 设备码',
    title: 'RFC 8628 终端与无屏设备授权流',
    code: `curl -X POST ${SSO_BASE_URL}/api/oauth/device/code \\
  -d "client_id=cli_deploy_tool" \\
  -d "scope=openid profile email"

# 响应返回 user_code 与 verification_uri
# 用户在 /device 完成确认后轮询 token 端点即可签发`,
  },
  {
    key: 'miniapp',
    label: '小程序 SDK',
    title: '微信小程序静默建号与双向签名接入',
    code: `import { createSsoClient } from 'sso-miniapp-sdk';

const sso = createSsoClient({
  baseUrl: '${SSO_BASE_URL}',
  appId: 'wx_app_client_id',
});

const session = await sso.loginWithWeChatCode();`,
  },
];

/**
 * DX 开发者集成展示区（基于 Radix Tabs Primitives + Toast 复制反馈）。
 */
export default function DeveloperIntegrationSection() {
  const [activeTab, setActiveTab] = useState('oidc');
  const [toastMsg, setToastMsg] = useState('');

  const current = SNIPPETS.find((s) => s.key === activeTab) || SNIPPETS[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(current.code);
      setToastMsg(`已复制「${current.label}」示例代码`);
    } catch {
      setToastMsg('当前环境不支持自动复制，请手动选择代码');
    }
  };

  return (
    <div className="rounded-[var(--rad-lg)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-[var(--shadow-ambient)]">
      {toastMsg && (
        <Toast message={toastMsg} type="info" onClose={() => setToastMsg('')} />
      )}

      <TabsPrimitive.Root value={activeTab} onValueChange={setActiveTab}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3 sm:px-5">
          <TabsPrimitive.List className="no-scrollbar flex items-center gap-1 overflow-x-auto rounded-[var(--rad-pill)] bg-[var(--bg-sunken)] p-[3px]">
            {SNIPPETS.map((tab) => (
              <TabsPrimitive.Trigger
                key={tab.key}
                value={tab.key}
                className={cn(
                  'cursor-pointer whitespace-nowrap rounded-[var(--rad-pill)] px-3 py-1 text-[12.5px] font-medium text-[var(--ink-2)] outline-none transition-[background-color,color,box-shadow] duration-150 hover:text-[var(--ink-1)] data-[state=active]:bg-[var(--bg-surface)] data-[state=active]:font-semibold data-[state=active]:text-[var(--ink-1)] data-[state=active]:shadow-[var(--shadow-control)]',
                )}
              >
                {tab.label}
              </TabsPrimitive.Trigger>
            ))}
          </TabsPrimitive.List>

          <Button variant="ghost" size="sm" onClick={handleCopy}>
            <Icon icon="lucide:copy" width={14} height={14} />
            <span>复制片段</span>
          </Button>
        </div>

        {SNIPPETS.map((tab) => (
          <TabsPrimitive.Content key={tab.key} value={tab.key} className="p-4 outline-none sm:p-5">
            <div className="mb-2.5 text-[12px] text-[var(--ink-3)]">{tab.title}</div>
            <pre className="overflow-x-auto rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] p-4 font-mono text-[12.5px] leading-relaxed text-[var(--ink-1)]">
              <code>{tab.code}</code>
            </pre>
          </TabsPrimitive.Content>
        ))}
      </TabsPrimitive.Root>
    </div>
  );
}
