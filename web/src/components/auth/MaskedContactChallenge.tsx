'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import { Icon } from '@iconify/react';
import {
  deriveEmailMaskFallback,
  derivePhoneMaskFallback,
  extractInitialEmailCompletion,
  extractInitialPhoneDigits,
  normalizeEmailCompletionInput,
  normalizePhonePasteDigits,
  splitPhonePrefixDisplay,
  type EmailMaskParts,
  type PhoneMaskParts,
} from '@/lib/masked-contact';
import { cn } from '@/lib/utils';

export interface MaskedContactChallengeProps {
  mode: 'email' | 'phone';
  emailMask?: EmailMaskParts | null;
  maskedEmail?: string;
  phoneMask?: PhoneMaskParts | null;
  maskedPhone?: string;
  /** 第一步输入账号时若填的是完整邮箱或手机号，自动预填中间缺失部分 */
  initialFullIdentifier?: string;
  error?: string;
  onClearError?: () => void;
  /** 实时向上层同步拼接后的完整目标与是否已补全完毕 */
  onStateChange: (fullTarget: string, isComplete: boolean) => void;
}

/**
 * QQ 邮箱同款「锁定前后缀 · 补全缺失位」核验输入组件：
 * - 手机号：展示固定号段前缀与尾号，中间提供独立单字圆角数字方格（自动跳格、退格回跳、整串粘贴智能拆格）；
 * - 邮箱：一体化 M3 组合框，左右两端锁定已知前缀与 @域名 后缀，中间无缝补全并实时预览完整邮箱。
 */
export default function MaskedContactChallenge({
  mode,
  emailMask,
  maskedEmail,
  phoneMask,
  maskedPhone,
  initialFullIdentifier,
  error,
  onClearError,
  onStateChange,
}: MaskedContactChallengeProps) {
  const resolvedEmailMask = useMemo<EmailMaskParts>(() => {
    if (emailMask && emailMask.suffix) return emailMask;
    return deriveEmailMaskFallback(maskedEmail);
  }, [emailMask, maskedEmail]);

  const resolvedPhoneMask = useMemo<PhoneMaskParts>(() => {
    if (phoneMask && phoneMask.missing_len > 0) return phoneMask;
    return derivePhoneMaskFallback(maskedPhone);
  }, [phoneMask, maskedPhone]);

  const [emailMiddle, setEmailMiddle] = useState<string>(() =>
    extractInitialEmailCompletion(initialFullIdentifier, resolvedEmailMask),
  );
  const [phoneDigits, setPhoneDigits] = useState<string[]>(() =>
    extractInitialPhoneDigits(initialFullIdentifier, resolvedPhoneMask),
  );
  const [emailFocused, setEmailFocused] = useState(false);

  const phoneInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const emailInputRef = useRef<HTMLInputElement | null>(null);

  const fullTarget = useMemo(() => {
    if (mode === 'email') {
      return `${resolvedEmailMask.prefix}${emailMiddle}${resolvedEmailMask.suffix}`;
    }
    return `${resolvedPhoneMask.prefix}${phoneDigits.join('')}${resolvedPhoneMask.suffix}`;
  }, [mode, resolvedEmailMask, emailMiddle, resolvedPhoneMask, phoneDigits]);

  const isComplete = useMemo(() => {
    if (mode === 'email') {
      if (!resolvedEmailMask.suffix) return false;
      // 允许 1 位及以上前缀已存在的邮箱用户直接补全（含极罕见刚好 2 位名或正常 3 位以上名）
      if (resolvedEmailMask.prefix.length >= 2) {
        return emailMiddle.length >= 1;
      }
      return emailMiddle.length >= 1;
    }
    return (
      phoneDigits.length === resolvedPhoneMask.missing_len &&
      phoneDigits.every((d) => /^\d$/.test(d))
    );
  }, [mode, resolvedEmailMask, emailMiddle, phoneDigits, resolvedPhoneMask.missing_len]);

  useEffect(() => {
    onStateChange(fullTarget, isComplete);
  }, [fullTarget, isComplete, onStateChange]);

  const handlePhoneDigitChange = (index: number, raw: string) => {
    onClearError?.();
    const pastedDigits = normalizePhonePasteDigits(raw, resolvedPhoneMask);
    if (pastedDigits) {
      setPhoneDigits(pastedDigits);
      phoneInputRefs.current[pastedDigits.length - 1]?.focus();
      return;
    }
    const digit = raw.replace(/\D/g, '').slice(-1);
    setPhoneDigits((prev) => {
      const next = [...prev];
      next[index] = digit;
      return next;
    });
    if (digit && index < resolvedPhoneMask.missing_len - 1) {
      phoneInputRefs.current[index + 1]?.focus();
    }
  };

  const handlePhoneKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !phoneDigits[index] && index > 0) {
      e.preventDefault();
      setPhoneDigits((prev) => {
        const next = [...prev];
        next[index - 1] = '';
        return next;
      });
      phoneInputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      phoneInputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < resolvedPhoneMask.missing_len - 1) {
      e.preventDefault();
      phoneInputRefs.current[index + 1]?.focus();
    }
  };

  const handlePhonePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    const digits = normalizePhonePasteDigits(pasted, resolvedPhoneMask);
    if (!digits) return;
    e.preventDefault();
    onClearError?.();
    setPhoneDigits(digits);
    phoneInputRefs.current[digits.length - 1]?.focus();
  };

  if (mode === 'phone') {
    const { dialCode, local } = splitPhonePrefixDisplay(resolvedPhoneMask.prefix);
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[14px] leading-[1.6] text-[var(--ink-2)]">
          请补全已绑定的手机号码以获取短信验证码：
        </p>

        <div
          className={cn(
            'flex flex-wrap items-center gap-2 rounded-[14px] border bg-[var(--bg-sunken)]/45 px-4 py-4 transition-colors',
            error ? 'border-[var(--err)]' : 'border-[var(--border-hairline)]',
          )}
        >
          {dialCode && (
            <span className="tnum mr-0.5 inline-flex h-7 items-center rounded-[6px] bg-[var(--bg-surface)] px-2 font-mono text-[13px] font-medium text-[var(--ink-2)] ring-1 ring-[var(--border-default)]">
              {dialCode}
            </span>
          )}

          {local && (
            <span className="tnum select-none font-mono text-[20px] font-medium tracking-[0.22em] text-[var(--ink-1)]">
              {local}
            </span>
          )}

          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="补全中间手机号码">
            {Array.from({ length: resolvedPhoneMask.missing_len }).map((_, idx) => (
              <input
                key={idx}
                ref={(el) => {
                  phoneInputRefs.current[idx] = el;
                }}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                maxLength={resolvedPhoneMask.missing_len}
                autoFocus={idx === 0}
                aria-label={`第 ${idx + 1} 位缺失号码`}
                value={phoneDigits[idx] ?? ''}
                onChange={(e) => handlePhoneDigitChange(idx, e.target.value)}
                onKeyDown={(e) => handlePhoneKeyDown(idx, e)}
                onPaste={handlePhonePaste}
                className={cn(
                  'tnum h-11 w-9 rounded-[10px] border bg-[var(--bg-surface)] text-center font-mono text-[18px] font-medium text-[var(--ink-1)] outline-none transition-colors sm:h-12 sm:w-11 sm:text-[20px]',
                  error
                    ? 'border-[var(--err)] focus:border-2 focus:border-[var(--err)]'
                    : 'border-[var(--border-strong)] hover:border-[var(--ink-2)] focus:border-2 focus:border-[var(--accent)]',
                )}
              />
            ))}
          </div>

          {resolvedPhoneMask.suffix && (
            <span className="tnum select-none font-mono text-[20px] font-medium tracking-[0.22em] text-[var(--ink-1)]">
              {resolvedPhoneMask.suffix}
            </span>
          )}
        </div>

        {error ? (
          <p role="alert" className="flex items-center gap-1.5 text-[12.5px] leading-[1.4] text-[var(--err)]">
            <Icon icon="lucide:alert-circle" width={14} height={14} className="shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </p>
        ) : (
          <p className="text-[12.5px] text-[var(--ink-3)]">
            支持直接粘贴完整手机号，系统将自动填入缺失位。
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[14px] leading-[1.6] text-[var(--ink-2)]">
        请补全已绑定的邮箱地址以获取邮件验证码：
      </p>

      <div
        onClick={() => emailInputRef.current?.focus()}
        className={cn(
          'flex h-14 w-full cursor-text items-stretch overflow-hidden rounded-[4px] bg-[var(--bg-surface)] transition-shadow',
          error
            ? 'ring-2 ring-[var(--err)]'
            : emailFocused
              ? 'ring-2 ring-[var(--accent)]'
              : 'ring-1 ring-[var(--border-strong)] hover:ring-[var(--ink-2)]',
        )}
      >
        {resolvedEmailMask.prefix && (
          <span className="flex shrink-0 select-none items-center border-r border-[var(--border-hairline)] bg-[var(--bg-sunken)]/70 px-3 font-mono text-[15px] font-medium text-[var(--ink-1)]">
            {resolvedEmailMask.prefix}
          </span>
        )}

        <input
          ref={emailInputRef}
          type="text"
          name="email_completion"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          autoFocus
          aria-label="补全邮箱隐藏字符"
          placeholder="补全中间字符"
          value={emailMiddle}
          onFocus={() => setEmailFocused(true)}
          onBlur={() => setEmailFocused(false)}
          onChange={(e) => {
            onClearError?.();
            setEmailMiddle(normalizeEmailCompletionInput(e.target.value, resolvedEmailMask));
          }}
          className="min-w-0 flex-1 bg-transparent px-3 font-mono text-[15.5px] text-[var(--ink-1)] outline-none placeholder:font-sans placeholder:text-[14px] placeholder:text-[var(--ink-3)]"
        />

        {resolvedEmailMask.suffix && (
          <span className="flex shrink-0 select-none items-center border-l border-[var(--border-hairline)] bg-[var(--bg-sunken)]/70 px-3 font-mono text-[15px] font-medium text-[var(--ink-1)]">
            {resolvedEmailMask.suffix}
          </span>
        )}
      </div>

      {error ? (
        <p role="alert" className="flex items-center gap-1.5 text-[12.5px] leading-[1.4] text-[var(--err)]">
          <Icon icon="lucide:alert-circle" width={14} height={14} className="shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : (
        <p className="text-[12.5px] text-[var(--ink-3)]">
          完整邮箱预览：{' '}
          <span className="font-mono text-[var(--ink-2)]">
            {resolvedEmailMask.prefix}
            <span className={emailMiddle ? 'font-medium text-[var(--accent)]' : 'text-[var(--ink-3)]'}>
              {emailMiddle || '•••'}
            </span>
            {resolvedEmailMask.suffix}
          </span>
        </p>
      )}
    </div>
  );
}
