'use client';

import { useState, useCallback } from 'react';
import Cropper, { type Area } from 'react-easy-crop';
import { Icon } from '@iconify/react';
import Modal from './Modal';
import Button from './Button';
import { devError } from '@/lib/utils';

interface AvatarCropperProps {
  open?: boolean;
  onClose: () => void;
  imageSrc: string;
  onCrop: (croppedBlob: Blob) => void;
  outputType?: 'image/png' | 'image/jpeg' | 'image/webp';
  quality?: number;
  title?: string;
  inline?: boolean;
  onError?: (message: string) => void;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (/^https?:\/\//i.test(src)) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

async function getCroppedBlob(
  imageSrc: string,
  pixelCrop: Area,
  outputType: 'image/png' | 'image/jpeg' | 'image/webp',
  quality: number,
): Promise<Blob> {
  const image = await loadImage(imageSrc);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('当前浏览器不支持画布裁剪');
  }
  const OUTPUT_SIZE = 400;
  canvas.width = OUTPUT_SIZE;
  canvas.height = OUTPUT_SIZE;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    image,
    pixelCrop.x,
    pixelCrop.y,
    pixelCrop.width,
    pixelCrop.height,
    0,
    0,
    OUTPUT_SIZE,
    OUTPUT_SIZE,
  );
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('生成裁剪图片失败'));
        }
      },
      outputType,
      quality,
    );
  });
}

/**
 * 统一图片裁剪组件（基于 react-easy-crop）：
 * - 支持滚轮缩放、缩放滑块与移动端双指捏合
 * - 支持 inline 内嵌模式（消除表单 Modal 内的双层 Modal 嵌套）
 * - 支持自定义 title 与图片加载/导出错误回退提示
 */
function AvatarCropperInner({
  onClose,
  imageSrc,
  onCrop,
  outputType = 'image/png',
  quality = 0.92,
  title = '裁剪图片',
  inline = false,
  onError,
}: Omit<AvatarCropperProps, 'open'>) {
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<Area | null>(null);
  const [loading, setLoading] = useState(false);
  const [imgError, setImgError] = useState<string | null>(null);

  const handleCropComplete = useCallback((_: Area, pixels: Area) => {
    setCroppedAreaPixels(pixels);
  }, []);

  const handleSave = async () => {
    if (!croppedAreaPixels || !imageSrc || imgError) return;
    setLoading(true);
    try {
      const blob = await getCroppedBlob(imageSrc, croppedAreaPixels, outputType, quality);
      setLoading(false);
      onCrop(blob);
    } catch (err) {
      devError('Failed to crop image:', err);
      const msg = err instanceof Error ? err.message : '裁剪图片失败，请更换图片重试';
      setImgError(msg);
      onError?.(msg);
      setLoading(false);
    }
  };

  const content = (
    <div className="flex flex-col gap-4">
      <div className="relative h-[300px] w-full overflow-hidden rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--crop-well)] sm:h-[320px]">
        {imgError ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <Icon icon="lucide:image-off" width={28} height={28} className="text-[var(--err)]" />
            <p className="text-[13px] font-medium text-[var(--ink-1)]">{imgError}</p>
            <p className="text-[12px] text-[var(--ink-3)]">请重新选择有效的 PNG、JPG、GIF 或 WebP 图片。</p>
          </div>
        ) : imageSrc ? (
          <Cropper
            image={imageSrc}
            crop={crop}
            zoom={zoom}
            aspect={1}
            showGrid={false}
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onCropComplete={handleCropComplete}
            mediaProps={{
              crossOrigin: /^https?:\/\//i.test(imageSrc) ? 'anonymous' : undefined,
              onError: () => {
                const msg = '图片加载失败，无法进行裁剪';
                setImgError(msg);
                onError?.(msg);
              },
            }}
          />
        ) : null}
      </div>

      {!imgError && (
        <div className="flex items-center gap-3 px-1">
          <Icon icon="lucide:zoom-out" width={15} height={15} className="shrink-0 text-[var(--ink-3)]" />
          <input
            type="range"
            min={1}
            max={3}
            step={0.05}
            value={zoom}
            aria-label="缩放裁剪比例"
            onChange={(e) => setZoom(Number(e.target.value))}
            className="h-1.5 w-full cursor-pointer accent-[var(--accent)]"
          />
          <Icon icon="lucide:zoom-in" width={15} height={15} className="shrink-0 text-[var(--ink-3)]" />
          <span className="w-10 shrink-0 text-right font-mono text-[12px] text-[var(--ink-2)]">
            {zoom.toFixed(1)}×
          </span>
        </div>
      )}

      <p className="text-center text-[12px] text-[var(--ink-3)]">
        支持拖拽移动位置、滚轮或双指缩放调整裁剪区域。
      </p>

      <div className="mt-1 flex w-full gap-3">
        <Button type="button" variant="secondary" onClick={onClose} className="flex-1" disabled={loading}>
          {inline ? '返回编辑' : '取消'}
        </Button>
        <Button
          type="button"
          variant="primary"
          onClick={handleSave}
          loading={loading}
          disabled={Boolean(imgError) || !croppedAreaPixels || !imageSrc}
          className="flex-1"
        >
          确定裁剪
        </Button>
      </div>
    </div>
  );

  if (inline) {
    return (
      <div className="space-y-3" data-ptr-ignore="true">
        <div className="flex items-center justify-between">
          <h3 className="text-[15px] font-medium text-[var(--ink-1)]">{title}</h3>
        </div>
        {content}
      </div>
    );
  }

  return content;
}

export default function AvatarCropper({
  open = true,
  onClose,
  imageSrc,
  onCrop,
  outputType = 'image/png',
  quality = 0.92,
  title = '裁剪图片',
  inline = false,
  onError,
}: AvatarCropperProps) {
  const inner = (
    <AvatarCropperInner
      key={imageSrc}
      onClose={onClose}
      imageSrc={imageSrc}
      onCrop={onCrop}
      outputType={outputType}
      quality={quality}
      title={title}
      inline={inline}
      onError={onError}
    />
  );

  if (inline) {
    return inner;
  }

  return (
    <Modal open={open} onClose={onClose} title={title} preventCloseOnOverlayClick>
      {inner}
    </Modal>
  );
}
