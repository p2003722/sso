'use client';

import { Icon } from '@iconify/react';
import { cn } from '@/lib/utils';

interface PasswordStrengthProps {
  password: string;
}

interface Requirement {
  label: string;
  met: boolean;
}

function getRequirements(password: string): Requirement[] {
  return [
    { label: '至少 8 个字符', met: password.length >= 8 },
    { label: '包含大写字母', met: /[A-Z]/.test(password) },
    { label: '包含小写字母', met: /[a-z]/.test(password) },
    { label: '包含数字', met: /\d/.test(password) },
  ];
}

function getStrength(password: string): {
  level: number;
  label: string;
  barClass: string;
  textClass: string;
} {
  if (!password) return { level: 0, label: '', barClass: '', textClass: '' };

  const met = getRequirements(password).filter((r) => r.met).length;

  if (met <= 1) {
    return { level: 1, label: '弱', barClass: 'bg-[var(--err)]', textClass: 'text-[var(--err)]' };
  }
  if (met === 2) {
    return { level: 2, label: '一般', barClass: 'bg-[var(--warn)]', textClass: 'text-[var(--warn)]' };
  }
  if (met === 3) {
    return { level: 3, label: '良好', barClass: 'bg-[var(--accent)]', textClass: 'text-[var(--accent)]' };
  }
  return { level: 4, label: '强', barClass: 'bg-[var(--ok)]', textClass: 'text-[var(--ok)]' };
}

export default function PasswordStrength({ password }: PasswordStrengthProps) {
  if (!password) return null;

  const requirements = getRequirements(password);
  const strength = getStrength(password);

  return (
    <div className="flex flex-col gap-2">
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

      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {requirements.map((req) => (
          <div
            key={req.label}
            className={cn(
              'flex items-center gap-1 text-[12px] transition-colors duration-150',
              req.met ? 'text-[var(--ok)]' : 'text-[var(--ink-3)]',
            )}
          >
            <Icon
              icon={req.met ? 'lucide:check' : 'lucide:circle'}
              width={12}
              height={12}
              className="shrink-0"
            />
            <span>{req.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
