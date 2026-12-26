'use client';

import { forwardRef, useId, useState, type InputHTMLAttributes, type TextareaHTMLAttributes } from 'react';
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
            'h-11 w-full rounded-[8px] border bg-[var(--bg-surface)] px-3.5 text-[16px] sm:text-[14px] text-[var(--ink-1)] outline-none transition-[border-color,box-shadow,background-color] duration-150 ease-[var(--ease-out)] placeholder:text-[var(--ink-3)] hover:not(:disabled):border-[var(--border-strong)] focus:outline-none disabled:cursor-not-allowed disabled:bg-[var(--bg-sunken)] disabled:text-[var(--ink-3)]',
            icon && 'pl-9',
            isPasswordField && 'pr-10',
            error
              ? 'border-[var(--err)] ring-1 ring-[var(--err)] focus:border-[var(--err)] focus:ring-1 focus:ring-[var(--err)]'
              : 'border-[var(--border-default)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] user-invalid:border-[var(--err)]',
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
            className="absolute right-1.5 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)] disabled:pointer-events-none disabled:opacity-40"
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
        <span
          id={errorId}
          role="alert"
          className="anim-fade-in flex items-center gap-1.5 text-[12px] text-[var(--err)]"
        >
          <Icon icon="lucide:alert-circle" width={14} height={14} className="shrink-0" aria-hidden="true" />
          <span>{error}</span>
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

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...props }, ref) {
    return (
      <textarea
        ref={ref}
        className={cn(
          'w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-[14px] sm:text-[13.5px] leading-relaxed text-[var(--ink-1)] placeholder:text-[var(--ink-3)] transition-[border-color,box-shadow] duration-150 hover:not(:disabled):border-[var(--border-strong)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        {...props}
      />
    );
  },
);

export default Input;
