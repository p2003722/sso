'use client';

import { Icon } from '@iconify/react';
import { evaluatePasswordStrength } from '@/lib/password';
import { cn } from '@/lib/utils';

interface PasswordStrengthProps {
  password: string;
  hidePolicyHint?: boolean;
}

export default function PasswordStrength({
  password,
  hidePolicyHint = false,
}: PasswordStrengthProps) {
  if (!password) return null;

  const strength = evaluatePasswordStrength(password);
  const requirements = [
    { label: '至少 8 位', met: strength.hasMinLength },
    { label: '大写', met: strength.hasUpper },
    { label: '小写', met: strength.hasLower },
    { label: '数字', met: strength.hasDigit },
    { label: '特殊字符', met: strength.hasSpecial },
  ];

  const isWeakPatternHint =
    strength.level <= 2 &&
    (strength.hint.includes('重复') || strength.hint.includes('连续'));

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <div className="flex h-1 flex-1 gap-1 overflow-hidden rounded-[var(--rad-pill)]">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className={cn(
                'h-full flex-1 rounded-[var(--rad-pill)] transition-colors duration-200',
                i <= strength.level ? strength.barClass : 'bg-[var(--border-hairline)]',
              )}
            />
          ))}
        </div>
        {strength.label && (
          <span className={cn('whitespace-nowrap text-[12px] font-semibold', strength.textClass)}>
            {strength.label}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {requirements.map((req) => (
          <div
            key={req.label}
            className={cn(
              'flex items-center gap-1 text-[11.5px] transition-colors duration-150',
              req.met ? 'text-[var(--ok)]' : 'text-[var(--ink-3)]',
            )}
          >
            <Icon
              icon={req.met ? 'lucide:check' : 'lucide:circle'}
              width={11}
              height={11}
              className="shrink-0"
              aria-hidden="true"
            />
            <span>{req.label}</span>
          </div>
        ))}
        <span
          className={cn(
            'text-[11.5px] transition-colors duration-150',
            strength.categories >= 3 ? 'text-[var(--ok)]' : 'text-[var(--ink-3)]',
          )}
        >
          （至少含 3 类）
        </span>
      </div>

      {strength.hint && !(hidePolicyHint && !strength.meetsPolicy) && (
        <p
          className={cn(
            'text-[11.5px] leading-[1.45]',
            isWeakPatternHint ? 'text-[var(--warn)]' : 'text-[var(--ink-3)]',
          )}
        >
          {strength.hint}
        </p>
      )}
    </div>
  );
}
