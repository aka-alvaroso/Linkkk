'use client';

import React, { useEffect, useRef } from 'react';
import QRCodeStyling from 'qr-code-styling';
import type { QRConfig } from '@/app/types/qr';
import { buildQrOptions } from '@/app/utils/qrLogo';

interface QRCodePreviewProps {
  url: string;
  config: QRConfig;
  size?: number;
  className?: string;
}

export default function QRCodePreview({
  url,
  config,
  size = 200,
  className = '',
}: QRCodePreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const qrCodeRef = useRef<QRCodeStyling | null>(null);

  // Initialize QR code
  useEffect(() => {
    if (!containerRef.current) return;

    qrCodeRef.current = new QRCodeStyling(buildQrOptions(url, config, { size, margin: 5 }));

    // Clear container and append QR code
    containerRef.current.innerHTML = '';
    qrCodeRef.current.append(containerRef.current);

    return () => {
      if (containerRef.current) {
        containerRef.current.innerHTML = '';
      }
    };
  }, [url, size]);

  // Update QR code when config changes
  useEffect(() => {
    if (!qrCodeRef.current) return;

    qrCodeRef.current.update(buildQrOptions(url, config, { size, margin: 5 }));
  }, [url, config, size]);

  return (
    <div
      ref={containerRef}
      className={`${className} flex items-center justify-center overflow-hidden`}
      style={{
        width: size,
        height: size,
        backgroundColor: config.backgroundColor,
      }}
    />
  );
}

// Export a function to copy QR code to clipboard as image
export async function copyQRCodeToClipboard(
  url: string,
  config: QRConfig,
  size: number = 500
): Promise<void> {
  const qrCode = new QRCodeStyling(
    buildQrOptions(url, config, { size, margin: 5, errorCorrectionLevel: 'H' }),
  );

  const blob = await qrCode.getRawData('png');

  if (!blob) {
    throw new Error('Failed to generate QR code image');
  }

  const blobPart = blob as unknown as BlobPart;
  const imageBlob = blob instanceof Blob ? blob : new Blob([blobPart], { type: 'image/png' });

  await navigator.clipboard.write([
    new ClipboardItem({
      'image/png': imageBlob,
    }),
  ]);
}

// Export a function to download the QR code
export async function downloadQRCode(
  url: string,
  config: QRConfig,
  filename: string = 'qrcode',
  size: number = 1000,
  format: 'png' | 'svg' = 'png'
): Promise<void> {
  const qrCode = new QRCodeStyling({
    ...buildQrOptions(url, config, { size, margin: 50, errorCorrectionLevel: 'H' }),
    // SVG is vector: printers and designers need it to avoid a pixelated QR
    type: format === 'svg' ? 'svg' : 'canvas',
  });

  await qrCode.download({
    name: filename,
    extension: format,
  });
}
