// Runs with Node's own test runner, no dependencies: node --test "__tests__/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_QR_CONFIG } from '../app/types/qr.ts';
import {
  LOGO_SIZE,
  saveQrConfig,
  clampLogoSize,
  buildQrOptions,
  uploadErrorKey,
  dimensionsErrorKey,
  cloudinaryPublicId,
  logosToDelete,
} from '../app/utils/qrLogo.ts';

const config = {
  foregroundColor: '#000000',
  backgroundColor: '#FFFFFF',
  logoUrl: null,
  logoSize: 0.4,
  dotsStyle: 'square',
  cornersStyle: 'rounded',
};
const LOGO = 'https://res.cloudinary.com/demo/image/upload/v17/linkkk/qr-logos/5/logo_abc_1.png';
const options = (extra, level) =>
  buildQrOptions('https://linkkk.dev/r/abc?src=qr', { ...config, ...extra }, { size: 125, margin: 5, ...level });

test('the range is the one the reading test allows', () => {
  assert.deepEqual([LOGO_SIZE.min, LOGO_SIZE.max], [0.15, 0.35]);
});

test('a size outside the range is brought inside it', () => {
  assert.equal(clampLogoSize(0), LOGO_SIZE.min);
  assert.equal(clampLogoSize(1), LOGO_SIZE.max);
  assert.equal(clampLogoSize(0.3), 0.3);
  assert.equal(clampLogoSize(Number.NaN), LOGO_SIZE.max);
});

test('the default size is inside the range', () => {
  assert.equal(DEFAULT_QR_CONFIG.logoSize, LOGO_SIZE.max);
});

test('a stored size makes no difference to a QR without logo', () => {
  assert.deepEqual(options({ logoSize: 0.4 }), options({ logoSize: 0.35 }));
  assert.equal(options({ logoSize: 0.4 }).image, '');
});

// The editor compares what it remembers with what it shows: if it kept 0.4 after
// the server stored 0.35 it would keep warning about unsaved changes
test('saving a stored 0.4 sends 0.35 and remembers what the server answered', async () => {
  const sent = [];
  const answer = { ...config, logoSize: 0.35 };
  const saved = await saveQrConfig({ ...config, logoSize: 0.4 }, async (body) => {
    sent.push(body.logoSize);
    return { success: true, data: answer };
  });
  assert.deepEqual(sent, [0.35]);
  assert.equal(saved, answer);
});

test('a failed save remembers nothing', async () => {
  assert.equal(await saveQrConfig(config, async () => ({ success: false })), null);
});

test('without a logo the QR on screen is drawn as before', () => {
  assert.equal(options({}).qrOptions.errorCorrectionLevel, 'M');
});

test('with a logo the screen uses the same correction as the download', () => {
  assert.equal(options({ logoUrl: LOGO }).qrOptions.errorCorrectionLevel, 'H');
});

test('downloads always use the highest correction', () => {
  assert.equal(options({}, { errorCorrectionLevel: 'H' }).qrOptions.errorCorrectionLevel, 'H');
});

// qr-code-styling ignores undefined on update(), which would leave the old logo drawn
test('removing the logo sends an empty image, not undefined', () => {
  assert.equal(options({}).image, '');
  assert.equal(options({ logoUrl: LOGO }).image, LOGO);
});

test('a stored size outside the range is not drawn', () => {
  assert.equal(options({ logoUrl: LOGO, logoSize: 0.9 }).imageOptions.imageSize, LOGO_SIZE.max);
});

test('each upload error has its own message', () => {
  assert.equal(uploadErrorKey('INVALID_FILE_TYPE'), 'invalidType');
  assert.equal(uploadErrorKey('UPLOAD_ERROR'), 'invalidType');
  assert.equal(uploadErrorKey('FILE_TOO_LARGE'), 'fileTooLarge');
  assert.equal(uploadErrorKey('IMAGE_TOO_SMALL'), 'imageTooSmall');
  assert.equal(uploadErrorKey('IMAGE_TOO_LARGE'), 'imageTooLarge');
  assert.equal(uploadErrorKey('UPLOAD_HOUR_LIMIT_EXCEEDED'), 'hourLimit');
  assert.equal(uploadErrorKey('UPLOAD_DAY_LIMIT_EXCEEDED'), 'dayLimit');
  assert.equal(uploadErrorKey('INTERNAL_ERROR'), 'failed');
  assert.equal(uploadErrorKey(undefined), 'failed');
});

test('every upload error has a text in both languages and both forms', () => {
  const codes = ['INVALID_FILE_TYPE', 'FILE_TOO_LARGE', 'IMAGE_TOO_SMALL', 'IMAGE_TOO_LARGE',
    'UPLOAD_HOUR_LIMIT_EXCEEDED', 'UPLOAD_DAY_LIMIT_EXCEEDED', undefined];
  for (const locale of ['en', 'es']) {
    const all = JSON.parse(readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8'));
    for (const texts of [all.QRCodeEditor.logoUpload, all.LinkMetadataEditor.imageUpload]) {
      for (const code of codes) assert.ok(texts[uploadErrorKey(code)], `${locale} ${code}`);
    }
  }
});

test('an image too small or too large is refused before uploading', () => {
  assert.equal(dimensionsErrorKey(149, 300), 'imageTooSmall');
  assert.equal(dimensionsErrorKey(300, 2001), 'imageTooLarge');
  assert.equal(dimensionsErrorKey(150, 2000), null);
});

test('reads the Cloudinary id of an uploaded logo', () => {
  assert.equal(cloudinaryPublicId(LOGO), 'linkkk/qr-logos/5/logo_abc_1');
  assert.equal(cloudinaryPublicId('https://example.com/logo.png'), null);
  assert.equal(cloudinaryPublicId('https://evil.example/res.cloudinary.com/upload/x.png'), null);
});

test('saving deletes the replaced logo and the uploads that were not kept', () => {
  const first = 'linkkk/qr-logos/5/logo_abc_2';
  assert.deepEqual(logosToDelete(LOGO, null, []), ['linkkk/qr-logos/5/logo_abc_1']);
  assert.deepEqual(
    logosToDelete(LOGO, LOGO.replace('_1.', '_3.'), [first, 'linkkk/qr-logos/5/logo_abc_3']),
    [first, 'linkkk/qr-logos/5/logo_abc_1'],
  );
});

test('saving without touching the logo deletes nothing', () => {
  assert.deepEqual(logosToDelete(LOGO, LOGO, []), []);
});

const messages = (lang) =>
  JSON.parse(readFileSync(new URL(`../messages/${lang}.json`, import.meta.url), 'utf8'));
const keys = (node, prefix = '') =>
  Object.entries(node).flatMap(([k, v]) =>
    typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  );

test('the QR editor has the same texts in Spanish and English, including the new ones', () => {
  const es = keys(messages('es').QRCodeEditor).sort();
  assert.deepEqual(es, keys(messages('en').QRCodeEditor).sort());
  for (const key of ['logoSize', 'logoSizeSmall', 'logoSizeLarge', 'logoUpload.imageTooLarge', 'logoUpload.hint', 'logoUpload.notLoadable']) {
    assert.ok(es.includes(key), `missing ${key}`);
  }
});

test('the help names the tab as it is called in the app', () => {
  for (const [lang, tab] of [['es', 'Compartir'], ['en', 'Share']]) {
    const text = JSON.stringify(messages(lang));
    assert.ok(text.includes(lang === 'es' ? `pestaña ${tab}` : `${tab} tab`), `${lang} help`);
    assert.ok(!/pestaña de QR|QR tab/.test(text), `${lang} still names a QR tab`);
  }
});
