'use client';

import { Icon } from '@iconify/react';
import { cn } from '@/lib/utils';

export interface CodeBlockProps {
  code: string;
  language?: string;
  tone?: 'default' | 'dark';
  onCopy?: (code: string) => void;
  className?: string;
}

/**
 * 代码展示卡（支持默认浅色与深炭黑终端风格）：
 * 复制结果通过外部 onCopy 回调触发项目统一 Toast 提示。
 */
export function CodeBlock({
  code,
  language = 'text',
  tone = 'default',
  onCopy,
  className,
}: CodeBlockProps) {
  const isDark = tone === 'dark';

  const handleCopy = () => {
    onCopy?.(code);
  };

  return (
    <div
      className={cn(
        'relative w-full max-w-full overflow-hidden border',
        isDark
          ? 'rounded-[var(--rad-xl)] border-white/10 bg-[#151617] text-[#f3efea]'
          : 'rounded-[var(--rad-md)] border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[var(--ink-1)]',
        className,
      )}
    >
      <div
        className={cn(
          'flex items-center justify-between border-b px-4 py-2.5',
          isDark ? 'border-white/10' : 'border-[var(--border-hairline)]',
        )}
      >
        <span
          className={cn(
            'font-mono-cn text-[11px] uppercase tracking-wider',
            isDark ? 'text-white/55' : 'text-[var(--ink-3)]',
          )}
        >
          {language}
        </span>
        {onCopy && (
          <button
            type="button"
            onClick={handleCopy}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors',
              isDark
                ? 'text-white/75 hover:bg-white/10 hover:text-white'
                : 'text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-1)]',
            )}
          >
            <Icon icon="lucide:copy" width={12} height={12} />
            <span>复制代码</span>
          </button>
        )}
      </div>
      <pre
        className={cn(
          'overflow-x-auto p-5 font-mono-cn text-[12.5px] leading-[1.75]',
          isDark ? 'text-[#f3efea]/92' : 'text-[var(--ink-1)]',
        )}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

export default CodeBlock;
