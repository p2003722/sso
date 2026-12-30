'use client';

import { useState, useRef } from 'react';
import ReactCrop, { type Crop, type PixelCrop } from 'react-image-crop';
import 'react-image-crop/dist/ReactCrop.css';
import Modal from './Modal';
import Button from './Button';
import { devError } from '@/lib/utils';

interface AvatarCropperProps {
  open: boolean;
  onClose: () => void;
  imageSrc: string;
  onCrop: (croppedBlob: Blob) => void;
  outputType?: 'image/png' | 'image/jpeg' | 'image/webp';
  quality?: number;
}

export default function AvatarCropper({
  open,
  onClose,
  imageSrc,
  onCrop,
  outputType = 'image/png',
  quality = 0.92,
}: AvatarCropperProps) {
  const [crop, setCrop] = useState<Crop>({
    unit: '%',
    x: 10,
    y: 10,
    width: 80,
    height: 80,
  });
  const [completedCrop, setCompletedCrop] = useState<PixelCrop | null>(null);
  const [loading, setLoading] = useState(false);
  const [prevSrc, setPrevSrc] = useState(imageSrc);
  const imgRef = useRef<HTMLImageElement>(null);

  if (imageSrc !== prevSrc) {
    setPrevSrc(imageSrc);
    setCompletedCrop(null);
    setCrop({ unit: '%', x: 10, y: 10, width: 80, height: 80 });
  }

  const onImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const { width, height } = e.currentTarget;
    if (!width || !height) return;
    const size = Math.min(width, height) * 0.8;
    const x = (width - size) / 2;
    const y = (height - size) / 2;
    const newCrop: PixelCrop = {
      unit: 'px',
      x,
      y,
      width: size,
      height: size,
    };
    setCrop(newCrop);
    setCompletedCrop(newCrop);
  };

  const handleSave = async () => {
    if (!completedCrop || !completedCrop.width || !completedCrop.height || !imgRef.current) return;
    setLoading(true);

    try {
      const image = imgRef.current;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');

      if (!ctx) {
        setLoading(false);
        return;
      }

      const scaleX = image.naturalWidth / image.width;
      const scaleY = image.naturalHeight / image.height;
      const OUTPUT_SIZE = 400;
      canvas.width = OUTPUT_SIZE;
      canvas.height = OUTPUT_SIZE;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      ctx.drawImage(
        image,
        completedCrop.x * scaleX,
        completedCrop.y * scaleY,
        completedCrop.width * scaleX,
        completedCrop.height * scaleY,
        0,
        0,
        OUTPUT_SIZE,
        OUTPUT_SIZE,
      );

      canvas.toBlob(
        (blob) => {
          setLoading(false);
          if (blob) onCrop(blob);
        },
        outputType,
        quality,
      );
    } catch (err) {
      devError('Failed to crop image:', err);
      setLoading(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="裁剪头像" preventCloseOnOverlayClick>
      <div className="flex flex-col items-center gap-4">
        <div className="flex max-h-[360px] w-full items-center justify-center overflow-auto rounded-[var(--rad-lg-inner)] border border-[var(--border-hairline)] bg-[var(--crop-well)] p-4">
          {imageSrc && (
            <ReactCrop
              crop={crop}
              onChange={(c) => setCrop(c)}
              onComplete={(c) => setCompletedCrop(c)}
              aspect={1}
              keepSelection
              className="max-w-full"
            >
              <img
                ref={imgRef}
                alt="裁剪预览"
                src={imageSrc}
                crossOrigin={/^https?:\/\//i.test(imageSrc) ? 'anonymous' : undefined}
                onLoad={onImageLoad}
                className="block max-h-[300px] max-w-full object-contain"
              />
            </ReactCrop>
          )}
        </div>

        <p className="text-center text-[12px] text-[var(--ink-3)]">
          拖拽裁剪框边缘可调整大小，拖拽裁剪框中间可调整位置。
        </p>

        <div className="mt-2 flex w-full gap-3">
          <Button variant="secondary" onClick={onClose} className="flex-1">
            取消
          </Button>
          <Button
            variant="primary"
            onClick={handleSave}
            loading={loading}
            disabled={!completedCrop || !completedCrop.width || !completedCrop.height}
            className="flex-1"
          >
            确定裁剪
          </Button>
        </div>
      </div>
    </Modal>
  );
}
