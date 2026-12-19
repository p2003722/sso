'use client';

import { forwardRef, useId, useState, type InputHTMLAttributes } from 'react';
import { Icon } from '@iconify/react';
import { cn } from '@/lib/utils';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
  icon?: string;
  wrapperClassName?: string;
  disablePasswordToggle?: boolean;
}

const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label,
    error,
    hint,
    className,
    wrapperClassName,
    id,
    icon,
    style,
    type,
    disablePasswordToggle = false,
    'aria-describedby': ariaDescribedBy,
    'aria-invalid': ariaInvalid,
    ...props
  },
  ref,
) {
  const autoId = useId();
  const inputId = id || autoId;
  const [showPassword, setShowPassword] = useState(false);

  const isPasswordField = type === 'password' && !disablePasswordToggle;
  const resolvedType = isPasswordField ? (showPassword ? 'text' : 'password') : type;

  const errorId = error ? `${inputId}-error` : undefined;
  const hintId = !error && hint ? `${inputId}-hint` : undefined;
  const describedBy = [ariaDescribedBy, errorId, hintId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={cn('flex w-full flex-col gap-1.5', wrapperClassName)}>
      {label && (
        <label
          htmlFor={inputId}
          className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-1)]"
        >
          {label}
        </label>
      )}
      <div className="relative w-full">
        {icon && (
          <Icon
            icon={icon}
            width={16}
            height={16}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ink-3)]"
          />
        )}
        <input
          ref={ref}
          id={inputId}
          type={resolvedType}
          style={style}
          aria-describedby={describedBy}
          aria-invalid={ariaInvalid ?? (error ? true : undefined)}
          className={cn(
            'h-10 w-full rounded-[var(--rad-sm)] border bg-[var(--bg-surface)] px-3 text-[16px] sm:text-[14px] text-[var(--ink-1)] outline-none transition-[border-color,background-color] duration-150 ease-[var(--ease-out)] placeholder:text-[var(--ink-3)] hover:not(:disabled):border-[var(--border-strong)] focus-visible:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:bg-[var(--bg-sunken)] disabled:text-[var(--ink-3)]',
            icon && 'pl-9',
            isPasswordField && 'pr-10',
            error
              ? 'border-[var(--err)] focus-visible:border-[var(--err)] focus-visible:outline-[var(--err)]'
              : 'border-[var(--border-default)] user-invalid:border-[var(--err)]',
            className,
          )}
          {...props}
        />
        {isPasswordField && (
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            disabled={props.disabled}
            aria-label={showPassword ? '隐藏密码' : '显示密码'}
            aria-pressed={showPassword}
            className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[var(--rad-xs)] text-[var(--ink-3)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)] disabled:pointer-events-none disabled:opacity-40"
          >
            <Icon
              icon={showPassword ? 'lucide:eye-off' : 'lucide:eye'}
              width={16}
              height={16}
              aria-hidden="true"
            />
          </button>
        )}
      </div>
      {error && (
        <span id={errorId} role="alert" className="text-[12px] text-[var(--err)]">
          {error}
        </span>
      )}
      {hint && !error && (
        <span id={hintId} className="text-[12px] text-[var(--ink-3)]">
          {hint}
        </span>
      )}
    </div>
  );
});

export default Input;
