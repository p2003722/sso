'use client';

import { useRef, useState, type ChangeEvent } from 'react';
import { Icon } from '@iconify/react';
import Avatar from '@/components/ui/Avatar';
import AvatarCropper from '@/components/ui/AvatarCropper';
import Button from '@/components/ui/Button';

export type RegisterAvatarMode = 'social' | 'custom' | 'default';

interface RegisterAvatarPickerProps {
  socialAvatarUrl?: string;
  socialProviderName?: string;
  previewName?: string;
  mode: RegisterAvatarMode;
  customDataUrl: string;
  onChange: (next: { mode: RegisterAvatarMode; customDataUrl: string }) => void;
  disabled?: boolean;
}

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const MAX_SOURCE_BYTES = 5 * 1024 * 1024;

/**
 * 注册页与第三方首次建号页复用的头像选择器：
 * - 支持选择本地图片并裁剪为 400x400 JPEG Data URL 随注册请求提交
 * - 第三方注册场景支持一键在「第三方头像 / 自定义上传 / 默认头像」之间切换
 */
export default function RegisterAvatarPicker({
  socialAvatarUrl,
  socialProviderName,
  previewName,
  mode,
  customDataUrl,
  onChange,
  disabled = false,
}: RegisterAvatarPickerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [cropperOpen, setCropperOpen] = useState(false);
  const [sourceDataUrl, setSourceDataUrl] = useState('');
  const [localError, setLocalError] = useState('');

  const effectiveSrc =
    mode === 'custom' && customDataUrl
      ? customDataUrl
      : mode === 'social' && socialAvatarUrl
        ? socialAvatarUrl
        : undefined;

  const sourceHint =
    mode === 'custom' && customDataUrl
      ? '已选择自定义头像，注册时将自动上传保存。'
      : mode === 'social' && socialAvatarUrl
        ? `默认使用${socialProviderName || '第三方'}头像（已转存本地）。`
        : '注册后将自动生成专属默认头像，也可现在上传。';

  const triggerPick = () => {
    if (disabled) return;
    setLocalError('');
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!ALLOWED_TYPES.has(file.type)) {
      setLocalError('仅支持 JPEG、PNG、GIF 或 WebP 格式图片');
      return;
    }
    if (file.size > MAX_SOURCE_BYTES) {
      setLocalError('原图大小不能超过 5MB');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setLocalError('');
        setSourceDataUrl(reader.result);
        setCropperOpen(true);
      }
    };
    reader.onerror = () => {
      setLocalError('读取图片失败，请重试');
    };
    reader.readAsDataURL(file);
  };

  const handleCropped = (blob: Blob) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onChange({ mode: 'custom', customDataUrl: reader.result });
        setCropperOpen(false);
        setSourceDataUrl('');
      }
    };
    reader.onerror = () => {
      setLocalError('处理裁剪头像失败，请重试');
      setCropperOpen(false);
    };
    reader.readAsDataURL(blob);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[13px] font-medium text-[var(--ink-1)]">账号头像（选填）</span>
      <div className="flex items-center gap-3.5 rounded-[var(--rad-md)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-3">
        <button
          type="button"
          onClick={triggerPick}
          disabled={disabled}
          aria-label="选择账号头像"
          className="group relative shrink-0 cursor-pointer rounded-full border-0 bg-transparent p-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:cursor-not-allowed"
        >
          <Avatar src={effectiveSrc} name={previewName || '新'} size="lg" />
          <span
            aria-hidden="true"
            className="absolute bottom-0 right-0 flex h-5 w-5 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--ink-2)] shadow-[var(--shadow-ambient)] transition-colors group-hover:text-[var(--accent)]"
          >
            <Icon icon="lucide:camera" width={11} height={11} />
          </span>
        </button>

        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] leading-snug text-[var(--ink-2)]">{sourceHint}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={disabled}
              icon={<Icon icon="lucide:upload" width={13} height={13} />}
              onClick={triggerPick}
            >
              {mode === 'custom' && customDataUrl ? '更换头像' : '选择头像'}
            </Button>

            {socialAvatarUrl && mode !== 'social' && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => onChange({ mode: 'social', customDataUrl: '' })}
              >
                使用{socialProviderName || '第三方'}头像
              </Button>
            )}

            {mode !== 'default' && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => onChange({ mode: 'default', customDataUrl: '' })}
              >
                使用默认头像
              </Button>
            )}
          </div>
        </div>
      </div>

      {localError && (
        <p role="alert" className="pl-1 text-[12px] text-[var(--err)]">
          {localError}
        </p>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp"
        onChange={handleFileChange}
        className="hidden"
      />

      <AvatarCropper
        open={cropperOpen}
        onClose={() => {
          setCropperOpen(false);
          setSourceDataUrl('');
        }}
        imageSrc={sourceDataUrl}
        onCrop={handleCropped}
        outputType="image/jpeg"
        quality={0.9}
      />
    </div>
  );
}
