// Logic of the QR logo, kept free of imports so it can be tested with `node --test`
import type { QRConfig } from '@/app/types/qr';
import type { Options, DotType, CornerSquareType } from 'qr-code-styling';

// Share of the error correction capacity the logo may cover. Below min the logo
// is barely visible (and not drawn at all near 0.05); far above max the code
// stops being readable: up to max every reading test passed. The server
// enforces the same limits (backend/v2/validators/qr.js).
export const LOGO_SIZE = { min: 0.15, max: 0.35, step: 0.05 } as const;

export const LOGO_FILE = { maxBytes: 2 * 1024 * 1024, minSide: 150, maxSide: 2000 } as const;

export function clampLogoSize(size: number): number {
  if (Number.isNaN(size)) return LOGO_SIZE.max;
  return Math.min(LOGO_SIZE.max, Math.max(LOGO_SIZE.min, size));
}

const dotTypes: Record<QRConfig['dotsStyle'], DotType> = {
  square: 'square',
  rounded: 'rounded',
  dots: 'dots',
};

const cornerTypes: Record<QRConfig['cornersStyle'], CornerSquareType> = {
  square: 'square',
  rounded: 'extra-rounded',
};

interface QrRender {
  size: number;
  margin: number;
  // Downloads ask for 'H'; on screen it follows the logo
  errorCorrectionLevel?: 'H';
}

export function buildQrOptions(url: string, config: QRConfig, render: QrRender) {
  return {
    width: render.size,
    height: render.size,
    data: url,
    dotsOptions: { color: config.foregroundColor, type: dotTypes[config.dotsStyle] },
    cornersSquareOptions: { color: config.foregroundColor, type: cornerTypes[config.cornersStyle] },
    cornersDotOptions: { color: config.foregroundColor },
    backgroundOptions: { color: config.backgroundColor },
    imageOptions: {
      crossOrigin: 'anonymous',
      margin: render.margin,
      imageSize: clampLogoSize(config.logoSize),
    },
    // Empty rather than undefined: update() skips undefined and keeps the old logo
    image: config.logoUrl || '',
    qrOptions: {
      errorCorrectionLevel: render.errorCorrectionLevel ?? (config.logoUrl ? 'H' : 'M'),
    },
  } satisfies Partial<Options>;
}

// Returns the config as the server stored it, which becomes the new reference
// for "unsaved changes", or null if it could not be saved
export async function saveQrConfig(
  config: QRConfig,
  update: (body: QRConfig) => Promise<{ success: boolean; data?: QRConfig }>,
): Promise<QRConfig | null> {
  // A stored size may predate the current range
  const result = await update({ ...config, logoSize: clampLogoSize(config.logoSize) });
  return result.success && result.data ? result.data : null;
}

// Key under QRCodeEditor.logoUpload and LinkMetadataEditor.imageUpload for an
// error code of the upload endpoints
export function uploadErrorKey(code: string | undefined): string {
  switch (code) {
    case 'INVALID_FILE_TYPE':
    case 'UPLOAD_ERROR':
      return 'invalidType';
    case 'FILE_TOO_LARGE':
      return 'fileTooLarge';
    case 'IMAGE_TOO_SMALL':
      return 'imageTooSmall';
    case 'IMAGE_TOO_LARGE':
      return 'imageTooLarge';
    case 'UPLOAD_HOUR_LIMIT_EXCEEDED':
      return 'hourLimit';
    case 'UPLOAD_DAY_LIMIT_EXCEEDED':
      return 'dayLimit';
    default:
      return 'failed';
  }
}

export function dimensionsErrorKey(width: number, height: number): string | null {
  if (width < LOGO_FILE.minSide || height < LOGO_FILE.minSide) return 'imageTooSmall';
  if (width > LOGO_FILE.maxSide || height > LOGO_FILE.maxSide) return 'imageTooLarge';
  return null;
}

export function cloudinaryPublicId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== 'res.cloudinary.com') return null;

  const parts = parsed.pathname.split('/').filter(Boolean);
  const upload = parts.indexOf('upload');
  if (upload === -1) return null;

  let rest = parts.slice(upload + 1);
  if (/^v\d+$/.test(rest[0] ?? '')) rest = rest.slice(1);
  // Transformation segments look like w_500 or w_500,c_limit
  while (/^[a-z]_[a-z0-9]+(,[a-z]_[a-z0-9]+)*$/i.test(rest[0] ?? '')) rest = rest.slice(1);

  return rest.join('/').replace(/\.(jpg|jpeg|png|gif|webp|svg)$/i, '') || null;
}

// What to remove from Cloudinary once a save has succeeded
export function logosToDelete(savedUrl: string | null, newUrl: string | null, uploadedIds: string[]): string[] {
  const kept = newUrl ? cloudinaryPublicId(newUrl) : null;
  const previous = savedUrl ? cloudinaryPublicId(savedUrl) : null;
  const candidates = previous ? [...uploadedIds, previous] : uploadedIds;
  return [...new Set(candidates)].filter((id) => id !== kept);
}
