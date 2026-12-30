'use client';

import { useEffect, useRef, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Collapsible from '@/components/ui/Collapsible';
import { useAuth } from '@/hooks/useAuth';
import { useAuthCard, delayMs } from '@/contexts/AuthCardContext';
import {
  detectDefaultPasskeyDeviceName,
  dismissPasskeyPrompt,
  isWebAuthnCreateSupported,
} from '@/lib/passkey-prompt';
import {
  base64UrlToBuffer,
  bufferToBase64Url,
  devError,
  formatWebAuthnError,
  navigateAfterAuth,
  validateRedirect,
} from '@/lib/utils';

/**
 * 1:1 复刻 Google「更快登录」通行密钥推荐插画（纯内联 SVG，自适应浅/深色主题）。
 */
function PasskeyPromptIllustration() {
  return (
    <svg
      width="256"
      height="132"
      viewBox="0 0 256 132"
      fill="none"
      aria-hidden="true"
      className="mx-auto block h-auto w-full max-w-[256px] select-none"
    >
      {/* 后景浏览器窗口 */}
      <rect
        x="118"
        y="12"
        width="106"
        height="72"
        rx="10"
        className="fill-[#f1f3f4] stroke-[#dadce0] dark:fill-[#282a2c] dark:stroke-[#444746]"
        strokeWidth="1.5"
      />
      <circle cx="196" cy="24" r="2.2" className="fill-[#9aa0a6]" />
      <circle cx="204" cy="24" r="2.2" className="fill-[#9aa0a6]" />
      <circle cx="212" cy="24" r="2.2" className="fill-[#9aa0a6]" />

      {/* 左侧装饰十字星 */}
      <path
        d="M35 28L41 34M41 28L35 34"
        stroke="#f2b8b5"
        strokeWidth="5"
        strokeLinecap="round"
        opacity="0.85"
      />

      {/* 左上柔和浅蓝点阵圆角块 */}
      <rect
        x="52"
        y="34"
        width="40"
        height="40"
        rx="12"
        className="fill-[#a8c7fa] stroke-[#5b86d6] dark:fill-[#0842a0] dark:stroke-[#a8c7fa]"
        strokeWidth="1.2"
      />
      <path
        d="M64 60L72 52L80 56L70 46"
        stroke="#ffffff"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.85"
      />
      <circle cx="64" cy="60" r="2.4" fill="#ffffff" />
      <circle cx="72" cy="52" r="2.4" fill="#ffffff" />
      <circle cx="80" cy="56" r="2.4" fill="#ffffff" />
      <circle cx="70" cy="46" r="2.4" fill="#ffffff" />

      {/* 左下柔和薄荷绿笑脸徽章 */}
      <circle
        cx="54"
        cy="92"
        r="21"
        className="fill-[#d7f0d2] stroke-[#81b77b] dark:fill-[#0f5223] dark:stroke-[#6dd58c]"
        strokeWidth="1.2"
      />
      <circle
        cx="54"
        cy="92"
        r="12"
        className="stroke-[#5a8b55] dark:stroke-[#a8dab5]"
        strokeWidth="1.2"
      />
      <circle cx="49.5" cy="89" r="1.4" className="fill-[#5a8b55] dark:fill-[#a8dab5]" />
      <circle cx="58.5" cy="89" r="1.4" className="fill-[#5a8b55] dark:fill-[#a8dab5]" />
      <path
        d="M49 95.5C50.5 97.6 52.3 98.5 54 98.5C55.7 98.5 57.5 97.6 59 95.5"
        className="stroke-[#5a8b55] dark:stroke-[#a8dab5]"
        strokeWidth="1.3"
        strokeLinecap="round"
      />

      {/* 右侧挂锁投影三角 */}
      <path d="M90 112L116 68L130 112H90Z" className="fill-[#747775]/45 dark:fill-black/45" />

      {/* 挂锁锁环 */}
      <path
        d="M112 52V42C112 31.5 120.5 23 131 23C141.5 23 150 31.5 150 42V52"
        className="stroke-[#747775] dark:stroke-[#9aa0a6]"
        strokeWidth="2.4"
        strokeLinecap="round"
      />

      {/* 中央挂锁主体 */}
      <rect
        x="106"
        y="50"
        width="56"
        height="58"
        rx="12"
        className="fill-[#ffffff] stroke-[#747775] dark:fill-[#1e1f20] dark:stroke-[#9aa0a6]"
        strokeWidth="1.5"
      />
      {/* 锁面人像 + 小钥匙 */}
      <circle cx="129" cy="70" r="7" className="fill-[#5f6368] dark:fill-[#c4c7c5]" />
      <path
        d="M116 94C116 86.8 121.8 81 129 81C136.2 81 142 86.8 142 94"
        className="fill-[#5f6368] dark:fill-[#c4c7c5]"
      />
      <circle cx="145" cy="73" r="4" className="fill-[#5f6368] dark:fill-[#c4c7c5]" />
      <path
        d="M145 77V89M145 84H148.5M145 87.5H148"
        className="stroke-[#5f6368] dark:stroke-[#c4c7c5]"
        strokeWidth="2.2"
        strokeLinecap="round"
      />

      {/* 挂锁右上方辐射线 */}
      <path
        d="M167 47L171 42M173 53L178 52"
        className="stroke-[#9aa0a6]"
        strokeWidth="1.5"
        strokeLinecap="round"
      />

      {/* 右上暖橙指纹椭圆章 */}
      <ellipse
        cx="206"
        cy="38"
        rx="20"
        ry="25"
        transform="rotate(24 206 38)"
        className="fill-[#fde2c2] stroke-[#d99a5b] dark:fill-[#693c00] dark:stroke-[#ffb951]"
        strokeWidth="1.2"
      />
      <g
        transform="rotate(24 206 38)"
        className="stroke-[#b07232] dark:stroke-[#ffddb3]"
        strokeWidth="1.4"
        strokeLinecap="round"
      >
        <path d="M196 34C198 28 202.5 25 206 25C210 25 214 28.5 216 34" />
        <path d="M194 40C195.5 32.5 200.5 29.5 206 29.5C212 29.5 216.5 33 218 41" />
        <path d="M198 46C199 39 202 34.5 206 34.5C210 34.5 213 38.5 214 46" />
        <path d="M202.5 50C203 44.5 204 40.5 206 40.5C208 40.5 209.5 44.5 210 50" />
        <path d="M206 45V52" />
      </g>

      {/* 右下倾斜暖橙钥匙 */}
      <g transform="rotate(38 190 92)">
        <circle
          cx="172"
          cy="92"
          r="15"
          className="fill-[#fdd8b1] stroke-[#c78642] dark:fill-[#7a4600] dark:stroke-[#ffb951]"
          strokeWidth="1.3"
        />
        <circle
          cx="166"
          cy="92"
          r="3.2"
          className="fill-[#ffffff] stroke-[#c78642] dark:fill-[#1e1f20] dark:stroke-[#ffb951]"
          strokeWidth="1.1"
        />
        <path
          d="M186.5 87H220C222.5 87 224.5 89 224.5 91.5V92.5C224.5 95 222.5 97 220 97H214V102H208V97H202V101H196V97H186.5"
          className="fill-[#fdd8b1] stroke-[#c78642] dark:fill-[#7a4600] dark:stroke-[#ffb951]"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      </g>

      {/* 右下光标小箭头与动效线 */}
      <path
        d="M214 57L220 71L222.5 64.5L229 62L214 57Z"
        className="fill-[#747775] dark:fill-[#c4c7c5]"
      />
      <path
        d="M232 70H243M230 76H240"
        className="stroke-[#9aa0a6]"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

function PasskeyPromptContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, loading: authLoading, refreshUser } = useAuth();
  const { setBusy, setHeaderOverride } = useAuthCard();

  const redirectUrl = validateRedirect(searchParams.get('redirect'));
  const [submitting, setSubmitting] = useState(false);
  const [enrolledSuccess, setEnrolledSuccess] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [error, setError] = useState('');
  const redirectTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current !== null) {
        window.clearTimeout(redirectTimerRef.current);
        redirectTimerRef.current = null;
      }
    };
  }, []);

  // 未登录回到登录页；已有 Passkey（且非本页刚创建）直接放行原目标
  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.replace(`/login?redirect=${encodeURIComponent(redirectUrl)}`);
      return;
    }
    if (user.has_passkey === true && !enrolledSuccess) {
      navigateAfterAuth(router, redirectUrl, { fromLogin: true });
    }
  }, [authLoading, enrolledSuccess, redirectUrl, router, user]);

  // 同步左栏标题、成功态说明与无下拉箭头的账号标识
  useEffect(() => {
    if (!user) return;
    setHeaderOverride({
      title: enrolledSuccess ? '通行密钥已创建' : '更快登录',
      subtitle: enrolledSuccess
        ? '下次登录可直接使用本设备生物识别或 PIN 码快速验证'
        : undefined,
      accountChip: {
        label: user.email || user.username,
        name: user.display_name || user.username,
        avatarUrl: user.avatar_url,
      },
    });
  }, [enrolledSuccess, setHeaderOverride, user]);

  const handleSkip = async () => {
    if (!user) return;
    setError('');
    setSubmitting(true);
    setBusy(true);
    dismissPasskeyPrompt(user.id);
    await delayMs(600);
    setBusy(false);
    navigateAfterAuth(router, redirectUrl, { fromLogin: true });
  };

  const handleContinue = async () => {
    if (!user) return;
    if (!isWebAuthnCreateSupported()) {
      setError('当前浏览器暂不支持创建通行密钥，请点击「以后再说」继续使用');
      return;
    }

    setError('');
    setSubmitting(true);
    setBusy(true);

    try {
      const initRes = await fetch('/api/auth/passkey/register/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ post_login_enroll: true }),
      });
      const options = await initRes.json();
      if (!initRes.ok) {
        throw new Error(options.error || '暂时无法发起通行密钥创建，请稍后在安全设置中绑定');
      }

      if (!options?.publicKey) {
        throw new Error('服务端未返回有效的通行密钥创建参数');
      }

      options.publicKey.challenge = base64UrlToBuffer(options.publicKey.challenge);
      if (options.publicKey.user?.id) {
        options.publicKey.user.id = base64UrlToBuffer(options.publicKey.user.id);
      }
      if (Array.isArray(options.publicKey.excludeCredentials)) {
        for (const cred of options.publicKey.excludeCredentials) {
          cred.id = base64UrlToBuffer(cred.id);
        }
      }

      const credential = (await navigator.credentials.create({
        publicKey: options.publicKey,
      })) as PublicKeyCredential | null;

      if (!credential) {
        throw new Error('未获取到通行密钥凭证');
      }

      const response = credential.response as AuthenticatorAttestationResponse;
      const payload = {
        id: credential.id,
        rawId: bufferToBase64Url(credential.rawId),
        type: credential.type,
        response: {
          attestationObject: bufferToBase64Url(response.attestationObject),
          clientDataJSON: bufferToBase64Url(response.clientDataJSON),
        },
      };

      const deviceName = detectDefaultPasskeyDeviceName();
      const confirmRes = await fetch(
        `/api/auth/passkey/register/confirm?displayName=${encodeURIComponent(deviceName)}&source=post_login_prompt`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(payload),
        },
      );
      const confirmData = await confirmRes.json();
      if (!confirmRes.ok) {
        throw new Error(confirmData.error || '保存通行密钥失败，请重试');
      }

      await refreshUser();
      setEnrolledSuccess(true);
      setBusy(false);
      redirectTimerRef.current = window.setTimeout(() => {
        redirectTimerRef.current = null;
        navigateAfterAuth(router, redirectUrl, { fromLogin: true });
      }, 1200);
    } catch (err: unknown) {
      devError('创建通行密钥失败:', err);
      setError(formatWebAuthnError(err));
      setBusy(false);
      setSubmitting(false);
    }
  };

  if (authLoading || !user) {
    return <div className="flex-1" />;
  }

  if (enrolledSuccess) {
    return (
      <div className="anim-step-forward flex flex-1 flex-col justify-between py-2">
        <div className="flex items-start gap-3.5 rounded-[16px] bg-[var(--ok-soft)]/75 p-4 text-[var(--ok)]">
          <Icon icon="lucide:check-circle-2" width={22} height={22} className="mt-0.5 shrink-0" />
          <div className="text-[14px] leading-[1.6] text-[var(--ink-1)]">
            已为本设备绑定通行密钥（{detectDefaultPasskeyDeviceName()}），正在进入账号中心…
          </div>
        </div>

        <div className="mt-auto flex justify-end pt-8">
          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={() => navigateAfterAuth(router, redirectUrl, { fromLogin: true })}
            className="h-10 min-w-[88px] px-6"
          >
            立即进入
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col justify-between">
      <div>
        <div className="mb-5">
          <PasskeyPromptIllustration />
        </div>

        <p className="text-[14px] leading-[1.6] text-[var(--ink-2)]">
          使用通行密钥时，设备只需让您输入系统 PIN 码或生物识别信息（指纹、面容），即可让 SSO 确认是您本人在登录。
        </p>

        <p className="mt-3.5 text-[14px] leading-[1.6] text-[var(--ink-2)]">
          如果这部设备归您所有，才应在此创建通行密钥。{' '}
          <button
            type="button"
            onClick={() => setShowDetails((prev) => !prev)}
            className="cursor-pointer font-medium text-[var(--accent)] underline-offset-2 hover:underline"
          >
            {showDetails ? '收起详情' : '了解详情'}
          </button>
        </p>

        <Collapsible open={showDetails}>
          <div className="mt-3 rounded-[12px] bg-[var(--bg-canvas)] px-4 py-3 text-[13px] leading-[1.6] text-[var(--ink-2)]">
            通行密钥的私钥仅保存在本机安全芯片或系统钥匙串中，不会上传到服务器，可有效抵御钓鱼网站与密码泄露。创建后，您可以随时在「安全性与登录」中重命名或移除。
          </div>
        </Collapsible>

        {error && (
          <p
            role="alert"
            className="anim-fade-in mt-3 flex items-center gap-1.5 text-[12.5px] leading-[1.45] text-[var(--err)]"
          >
            <Icon
              icon="lucide:alert-circle"
              width={14}
              height={14}
              className="shrink-0"
              aria-hidden="true"
            />
            <span>{error}</span>
          </p>
        )}
      </div>

      <div className="mt-auto flex flex-wrap items-center justify-end gap-5 pt-8">
        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleSkip()}
          className="cursor-pointer rounded-full px-3.5 py-2 text-[13.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]/55 disabled:pointer-events-none disabled:opacity-50"
        >
          以后再说
        </button>

        <Button
          type="button"
          variant="primary"
          size="md"
          disabled={submitting}
          onClick={() => void handleContinue()}
          className="h-10 min-w-[88px] px-6"
        >
          继续
        </Button>
      </div>
    </div>
  );
}

export default function PasskeyPromptPage() {
  return (
    <Suspense fallback={null}>
      <PasskeyPromptContent />
    </Suspense>
  );
}
