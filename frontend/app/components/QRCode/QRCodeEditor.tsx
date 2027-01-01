'use client';

import React, { useEffect, useState, useCallback } from 'react';
import * as motion from 'motion/react-client';
import { TbDownload, TbRefresh } from 'react-icons/tb';
import Button from '@/app/components/ui/Button/Button';
import ColorPicker from './ColorPicker';
import LogoUploader from './LogoUploader';
import QRCodePreview, { downloadQRCode } from './QRCodePreview';
import { useQRConfig } from '@/app/hooks/useQRConfig';
import type { QRConfig, DotsStyle, CornersStyle } from '@/app/types/qr';
import { DEFAULT_QR_CONFIG } from '@/app/types/qr';
import { useToast } from '@/app/hooks/useToast';
import { useTranslations } from 'next-intl';
import { qrService } from '@/app/services/api/qrService';
import { LOGO_SIZE, clampLogoSize, logosToDelete } from '@/app/utils/qrLogo';

interface QRCodeEditorProps {
  shortUrl: string;
  onConfigChange?: (
    hasChanges: boolean,
    save: () => Promise<void>,
    cancel: () => void
  ) => void;
}

// `label` is a key in the QRCodeEditor messages
const DOTS_STYLES: { value: DotsStyle; label: 'styleSquare' | 'styleRounded' | 'styleDots' }[] = [
  { value: 'square', label: 'styleSquare' },
  { value: 'rounded', label: 'styleRounded' },
  { value: 'dots', label: 'styleDots' },
];

const CORNERS_STYLES: { value: CornersStyle; label: 'styleSquare' | 'styleRounded' }[] = [
  { value: 'square', label: 'styleSquare' },
  { value: 'rounded', label: 'styleRounded' },
];

export default function QRCodeEditor({
  shortUrl,
  onConfigChange,
}: QRCodeEditorProps) {
  const t = useTranslations('QRCodeEditor');
  const toast = useToast();
  const {
    config,
    isLoading,
    isSaving,
    fetchConfig,
    updateConfig,
    updateLocalConfig,
  } = useQRConfig(shortUrl);

  const [originalConfig, setOriginalConfig] = useState<QRConfig>(DEFAULT_QR_CONFIG);
  const [isDownloading, setIsDownloading] = useState(false);
  // Track uploaded logo publicIds that haven't been saved yet
  const [orphanedLogoIds, setOrphanedLogoIds] = useState<string[]>([]);

  // QR URL
  const qrUrl = `https://linkkk.dev/r/${shortUrl}?src=qr`;

  // Load config on mount
  useEffect(() => {
    fetchConfig().then((result) => {
      if (result.success && result.data) {
        setOriginalConfig(result.data);
      }
    });
  }, [fetchConfig]);

  // Check if config has changes
  const hasChanges = JSON.stringify(config) !== JSON.stringify(originalConfig);

  // Save, then remove from Cloudinary what is no longer used. In that order, so
  // a failed save never leaves the stored config pointing at a deleted image.
  const handleSave = useCallback(async () => {
    // A stored size may predate the current range, which the server enforces
    const result = await updateConfig({ ...config, logoSize: clampLogoSize(config.logoSize) });
    // Thrown so the save bar stays and says what failed
    if (!result.success) throw new Error(t('saveError'));

    const unused = logosToDelete(originalConfig.logoUrl, config.logoUrl, orphanedLogoIds);
    setOriginalConfig(config);
    setOrphanedLogoIds([]);
    toast.success(t('saveSuccess'));
    const deletions = await Promise.allSettled(unused.map((publicId) => qrService.deleteLogo(publicId)));
    if (deletions.some((d) => d.status === 'rejected')) {
      console.warn('Some unused logos could not be deleted');
    }
  }, [config, originalConfig, orphanedLogoIds, updateConfig, toast, t]);

  // Cancel handler - delete orphaned logos from Cloudinary
  const handleCancel = useCallback(async () => {
    // Delete any orphaned logos that were uploaded but not saved
    if (orphanedLogoIds.length > 0) {
      try {
        await Promise.all(
          orphanedLogoIds.map((publicId) => qrService.deleteLogo(publicId))
        );
      } catch (error) {
        // Log but don't block cancellation if deletion fails
        console.error('Failed to delete orphaned logos:', error);
      }
      setOrphanedLogoIds([]);
    }
    updateLocalConfig(originalConfig);
  }, [originalConfig, updateLocalConfig, orphanedLogoIds]);

  // Notify parent of changes
  useEffect(() => {
    onConfigChange?.(hasChanges, handleSave, handleCancel);
  }, [hasChanges, handleSave, handleCancel, onConfigChange]);

  // Download handler
  const handleDownload = async (format: 'png' | 'svg' = 'png') => {
    setIsDownloading(true);
    try {
      await downloadQRCode(qrUrl, config, `qr-${shortUrl}`, 1000, format);
      toast.success(t('downloadSuccess'));
    } catch {
      toast.error(t('downloadError'));
    } finally {
      setIsDownloading(false);
    }
  };

  // Reset to defaults
  const handleReset = () => {
    updateLocalConfig(DEFAULT_QR_CONFIG);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="w-full flex flex-col gap-6"
    >
      {/* Preview and Controls */}
      <div className="flex flex-col lg:flex-row gap-6">
        {/* QR Preview */}
        <div className="flex flex-col items-center gap-4 lg:sticky lg:top-24 lg:self-start">
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.05, duration: 0.4, ease: "backInOut" }}
            className="p-2 bg-white rounded-2xl shadow-sm border border-dark/5"
          >
            <QRCodePreview url={qrUrl} config={config} size={125} />
          </motion.div>

          {/* Download button */}
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.075, duration: 0.4, ease: "backInOut" }}
            className="flex flex-col gap-2 w-full"
          >
            <Button
              variant="solid"
              size="sm"
              rounded="xl"
              leftIcon={<TbDownload size={20} />}
              className="bg-primary text-dark w-full"
              onClick={() => handleDownload('png')}
              loading={isDownloading}
            >
              {t('download')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              rounded="xl"
              leftIcon={<TbDownload size={20} />}
              className="bg-transparent w-full"
              onClick={() => handleDownload('svg')}
              disabled={isDownloading}
            >
              {t('downloadSvg')}
            </Button>
          </motion.div>
        </div>

        {/* Controls */}
        <div className="flex-1 flex flex-col gap-4">
          {/* Colors */}
          <ColorPicker
            label={t('foregroundColor')}
            value={config.foregroundColor}
            onChange={(color) => updateLocalConfig({ foregroundColor: color })}
          />

          <ColorPicker
            label={t('backgroundColor')}
            value={config.backgroundColor}
            onChange={(color) => updateLocalConfig({ backgroundColor: color })}
          />

          {/* Dots Style */}
          <div className="flex flex-col gap-2">
            <motion.label
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.12, duration: 0.4, ease: "backInOut" }}
              className="text-sm font-medium text-dark/70"
            >
              {t('dotsStyle')}
            </motion.label>
            <div className="flex gap-2 flex-wrap">
              {DOTS_STYLES.map((style, i) => (
                <motion.button
                  initial={{ opacity: 0, y: -20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.1 + 0.05 * i, duration: 0.4, ease: "backInOut" }}
                  key={style.value}
                  type="button"
                  onClick={() => updateLocalConfig({ dotsStyle: style.value })}
                  className={`px-4 py-2 rounded-xl text-sm font-medium transition-all ${config.dotsStyle === style.value
                    ? 'bg-dark text-light'
                    : 'bg-dark/5 text-dark/70 hover:bg-dark/10'
                    }`}
                >
                  {t(style.label)}
                </motion.button>
              ))}
            </div>
          </div>

          {/* Corners Style */}
          <div className="flex flex-col gap-2">
            <motion.label
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.14, duration: 0.4, ease: "backInOut" }} className="text-sm font-medium text-dark/70">
              {t('cornersStyle')}
            </motion.label>
            <div className="flex gap-2 flex-wrap">
              {CORNERS_STYLES.map((style, i) => (
                <motion.button
                  initial={{ opacity: 0, y: -20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.12 + 0.05 * i, duration: 0.4, ease: "backInOut" }}
                  key={style.value}
                  type="button"
                  onClick={() => updateLocalConfig({ cornersStyle: style.value })}
                  className={`px-4 py-2 rounded-xl text-sm font-medium transition-all ${config.cornersStyle === style.value
                    ? 'bg-dark text-light'
                    : 'bg-dark/5 text-dark/70 hover:bg-dark/10'
                    }`}
                >
                  {t(style.label)}
                </motion.button>
              ))}
            </div>
          </div>

          {/* Logo Upload */}
          <LogoUploader
            shortUrl={shortUrl}
            currentLogoUrl={config.logoUrl}
            onLogoChange={(url, publicId) => {
              updateLocalConfig({ logoUrl: url });
              // Track publicId if it's a new Cloudinary upload (not from original config)
              if (publicId && url && url.startsWith('https://res.cloudinary.com')) {
                setOrphanedLogoIds((prev) => {
                  // Only add if not already tracked
                  if (!prev.includes(publicId)) {
                    return [...prev, publicId];
                  }
                  return prev;
                });
              }
            }}
          />

          {config.logoUrl && (
            <div className="flex flex-col gap-2">
              <label htmlFor={`logo-size-${shortUrl}`} className="text-sm font-medium text-dark/70">
                {t('logoSize')}
              </label>
              <input
                id={`logo-size-${shortUrl}`}
                type="range"
                min={LOGO_SIZE.min}
                max={LOGO_SIZE.max}
                step={LOGO_SIZE.step}
                value={clampLogoSize(config.logoSize)}
                onChange={(e) => updateLocalConfig({ logoSize: Number(e.target.value) })}
                className="w-full h-8 accent-dark cursor-pointer"
              />
              <div className="flex justify-between text-xs text-dark/70" aria-hidden="true">
                <span>{t('logoSizeSmall')}</span>
                <span>{t('logoSizeLarge')}</span>
              </div>
              {/* On narrow screens the main preview is far above the control */}
              <div className="lg:hidden self-center p-2 bg-white rounded-2xl border border-dark/5">
                <QRCodePreview url={qrUrl} config={config} size={125} />
              </div>
            </div>
          )}

          {/* Reset button */}
          <Button
            variant="ghost"
            size="sm"
            rounded="xl"
            leftIcon={<TbRefresh size={18} />}
            className="self-start text-dark/70 hover:text-dark"
            onClick={handleReset}
          >
            {t('resetDefaults')}
          </Button>
        </div>
      </div>
    </div>
  );
}
