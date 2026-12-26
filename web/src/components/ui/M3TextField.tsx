'use client';

import {
  forwardRef,
  useId,
  useState,
  type AnimationEvent,
  type ChangeEvent,
  type FocusEvent,
  type InputHTMLAttributes,
} from 'react';
import { Icon } from '@iconify/react';
import { cn } from '@/lib/utils';

export interface M3TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  hint?: string;
  wrapperClassName?: string;
  disablePasswordToggle?: boolean;
}

/**
 * 1:1 复刻 Google Material 3 Outlined Text Field（原生 <fieldset><legend> 断口描边）：
 * - 未聚焦空值：56px 高、4px 圆角、1px 灰框、16px 内嵌标签、零断口
 * - Hover（未聚焦）：边框加深至 var(--ink-1)，标签同步加深
 * - Focus：2px 主色框、<legend> 顶线断口展开、12px 标签 150ms 上浮变蓝嵌入缺口、零外溢光晕
 * - 有值失焦：标签保持上浮回落 var(--ink-2)、1px 灰框
 * - 错误态：2px 错误色框 + 下方 alert-circle 图标红字提示
 * - 零 Shadow DOM，完全兼容 React 19 SSR 水合与浏览器自动填充 / Passkey Conditional UI
 */
const M3TextField = forwardRef<HTMLInputElement, M3TextFieldProps>(function M3TextField(
  {
    label,
    error,
    hint,
    className,
    wrapperClassName,
    id,
    type,
    value,
    defaultValue,
    placeholder,
    disabled,
    disablePasswordToggle = false,
    onFocus,
    onBlur,
    onChange,
    onAnimationStart,
    'aria-describedby': ariaDescribedBy,
    'aria-invalid': ariaInvalid,
    ...props
  },
  ref,
) {
  const autoId = useId();
  const inputId = id || autoId;
  const [focused, setFocused] = useState(false);
  const [autofilled, setAutofilled] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [internalHasValue, setInternalHasValue] = useState(() => {
    if (defaultValue === undefined || defaultValue === null) return false;
    return String(defaultValue).length > 0;
  });

  const isControlled = value !== undefined;
  const hasValue = isControlled
    ? value !== null && String(value).length > 0
    : internalHasValue;
  const floated = focused || hasValue || autofilled;

  const isPasswordField = type === 'password' && !disablePasswordToggle;
  const resolvedType = isPasswordField ? (showPassword ? 'text' : 'password') : type;

  const errorId = error ? `${inputId}-error` : undefined;
  const hintId = !error && hint ? `${inputId}-hint` : undefined;
  const describedBy = [ariaDescribedBy, errorId, hintId].filter(Boolean).join(' ') || undefined;

  const handleFocus = (e: FocusEvent<HTMLInputElement>) => {
    setFocused(true);
    onFocus?.(e);
  };

  const handleBlur = (e: FocusEvent<HTMLInputElement>) => {
    setFocused(false);
    setInternalHasValue(e.currentTarget.value.length > 0);
    onBlur?.(e);
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const nextHasValue = e.currentTarget.value.length > 0;
    if (!isControlled) {
      setInternalHasValue(nextHasValue);
    }
    if (!nextHasValue && autofilled) {
      setAutofilled(false);
    }
    onChange?.(e);
  };

  const handleAnimationStart = (e: AnimationEvent<HTMLInputElement>) => {
    if (e.animationName === 'm3-autofill-start') {
      setAutofilled(true);
    } else if (e.animationName === 'm3-autofill-cancel') {
      setAutofilled(false);
    }
    onAnimationStart?.(e);
  };

  return (
    <div className={cn('w-full min-w-0', wrapperClassName)}>
      <div className="group relative h-14 w-full">
        <input
          ref={ref}
          id={inputId}
          type={resolvedType}
          value={value}
          defaultValue={defaultValue}
          disabled={disabled}
          placeholder={placeholder}
          aria-describedby={describedBy}
          aria-invalid={ariaInvalid ?? (error ? true : undefined)}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onChange={handleChange}
          onAnimationStart={handleAnimationStart}
          className={cn(
            'm3-input peer relative z-10 h-full w-full rounded-[4px] bg-transparent px-4 text-[16px] leading-[24px] text-[var(--ink-1)] !outline-none transition-colors placeholder:text-[var(--ink-3)]/85 placeholder:opacity-0 focus:placeholder:opacity-100 focus:!outline-none focus-visible:!outline-none disabled:cursor-not-allowed disabled:text-[var(--ink-3)]',
            isPasswordField && 'pr-12',
            className,
          )}
          {...props}
        />

        {/* 原生 fieldset/legend 顶线断口描边：提至 z-20 确保始终覆盖 input 自动填充阴影（border-2+px-[10px]+px-1 与 border+px-[11px]+px-1 均严格等于 left-4=16px） */}
        <fieldset
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute -top-[5.5px] right-0 bottom-0 left-0 z-20 m-0 min-w-0 rounded-[4px] pt-0 pb-0 transition-[border-color] duration-150 ease-[cubic-bezier(0.2,0,0,1)]',
            error
              ? focused
                ? 'border-2 border-[var(--err)] px-[10px]'
                : 'border border-[var(--err)] px-[11px] group-has-[.m3-input:focus]:!border-2 group-has-[.m3-input:focus]:!border-[var(--err)] group-has-[.m3-input:focus]:!px-[10px]'
              : disabled
                ? 'border border-[var(--border-hairline)] px-[11px]'
                : focused
                  ? 'border-2 border-[var(--accent)] px-[10px]'
                  : 'border border-[var(--border-strong)] px-[11px] group-hover:border-[var(--ink-1)] group-has-[.m3-input:focus]:!border-2 group-has-[.m3-input:focus]:!border-[var(--accent)] group-has-[.m3-input:focus]:!px-[10px]',
          )}
        >
          <legend
            className={cn(
              'block h-[11px] overflow-hidden whitespace-nowrap p-0 text-[12px] leading-[11px] font-normal transition-[max-width,padding] duration-150 ease-[cubic-bezier(0.2,0,0,1)]',
              floated
                ? 'max-w-full px-1'
                : 'max-w-[0.01px] px-0 group-has-[.m3-input:focus]:max-w-full group-has-[.m3-input:focus]:px-1 group-has-[.m3-input:-webkit-autofill]:max-w-full group-has-[.m3-input:-webkit-autofill]:px-1',
            )}
          >
            <span className="invisible">{label}</span>
          </legend>
        </fieldset>

        {/* 浮动标签：z-30，未浮起 16px 居中，浮起 12px 精准嵌入顶线断口（兼容 SSR autoFocus 与自动填充预览） */}
        <label
          htmlFor={inputId}
          className={cn(
            'pointer-events-none absolute left-4 z-30 max-w-[calc(100%-32px)] origin-left truncate font-normal transition-[top,transform,font-size,color] duration-150 ease-[cubic-bezier(0.2,0,0,1)]',
            isPasswordField && !floated && 'max-w-[calc(100%-60px)]',
            floated
              ? 'top-0 -translate-y-1/2 text-[12px] leading-none'
              : 'top-1/2 -translate-y-1/2 text-[16px] leading-none group-has-[.m3-input:focus]:top-0 group-has-[.m3-input:focus]:text-[12px] group-has-[.m3-input:-webkit-autofill]:top-0 group-has-[.m3-input:-webkit-autofill]:text-[12px]',
            error
              ? 'text-[var(--err)]'
              : disabled
                ? 'text-[var(--ink-3)]'
                : focused
                  ? 'text-[var(--accent)]'
                  : 'text-[var(--ink-2)] group-hover:text-[var(--ink-1)] group-has-[.m3-input:focus]:!text-[var(--accent)]',
          )}
        >
          {label}
        </label>

        {isPasswordField && (
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            disabled={disabled}
            aria-label={showPassword ? '隐藏密码' : '显示密码'}
            aria-pressed={showPassword}
            className="absolute top-1/2 right-2 z-30 inline-flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)] disabled:pointer-events-none disabled:opacity-40"
          >
            <Icon
              icon={showPassword ? 'lucide:eye-off' : 'lucide:eye'}
              width={20}
              height={20}
              aria-hidden="true"
            />
          </button>
        )}
      </div>

      {error && (
        <p
          id={errorId}
          role="alert"
          className="anim-fade-in mt-1.5 flex items-center gap-1.5 pl-0 text-[12px] leading-[1.4] text-[var(--err)]"
        >
          <Icon icon="lucide:alert-circle" width={15} height={15} className="shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}

      {hint && !error && (
        <p id={hintId} className="mt-1.5 pl-0 text-[12px] leading-[1.4] text-[var(--ink-3)]">
          {hint}
        </p>
      )}
    </div>
  );
});

export default M3TextField;
