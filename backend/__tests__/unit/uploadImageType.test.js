const express = require('express');
const request = require('supertest');
const {
  upload,
  handleMulterError,
  validateRealMimeType,
} = require('../../v2/middlewares/upload');
const { runIsolated } = require('../runIsolated');

const bytes = (...parts) =>
  Buffer.concat([...parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))), Buffer.alloc(64)]);

const PNG = bytes([0x89], 'PNG\r\n', [0x1a], '\n', [0, 0, 0, 13], 'IHDR');
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16], 'JFIF');
const GIF87 = bytes('GIF87a');
const GIF89 = bytes('GIF89a');
const WEBP = bytes('RIFF', [0x24, 0, 0, 0], 'WEBPVP8 ');

const app = express();
app.post('/image', upload.single('image'), handleMulterError, validateRealMimeType, (req, res) =>
  res.json({ mime: req.file.validatedMime })
);

const send = (buffer, filename = 'photo.png', contentType = 'image/png') =>
  request(app).post('/image').attach('image', buffer, { filename, contentType });

describe('uploaded image type', () => {
  it.each([
    ['PNG', PNG, 'image/png'],
    ['JPEG', JPEG, 'image/jpeg'],
    ['GIF87a', GIF87, 'image/gif'],
    ['GIF89a', GIF89, 'image/gif'],
    ['WEBP', WEBP, 'image/webp'],
  ])('accepts a real %s whatever its name says', async (_name, buffer, mime) => {
    const res = await send(buffer);
    expect(res.status).toBe(200);
    expect(res.body.mime).toBe(mime);
  });

  it.each([
    ['text', bytes('hello')],
    ['SVG', bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ['PDF', bytes('%PDF-1.7')],
    ['BMP', bytes('BM')],
    ['TIFF', bytes('II*', [0])],
    ['a WAV, which shares its start with WEBP', bytes('RIFF', [0x24, 0, 0, 0], 'WAVEfmt ')],
    ['an unknown GIF version', bytes('GIF90a')],
    ['an image that does not start at the first byte', Buffer.concat([Buffer.from([0]), PNG])],
    ['a file cut before the end of the signature', PNG.subarray(0, 7)],
    ['a WEBP cut before its name', WEBP.subarray(0, 11)],
    ['a single byte', Buffer.from([0xff])],
  ])('rejects %s', async (_name, buffer) => {
    const res = await send(buffer);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_FILE_TYPE');
  });

  it('rejects an empty file and a missing file', async () => {
    expect((await send(Buffer.alloc(0))).status).toBe(400);
    const res = await request(app).post('/image');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('FILE_REQUIRED');
  });

  it('answers promptly when the content is a malformed file of another kind', async () => {
    const { timedOut, result } = await runIsolated(`
      const { validateRealMimeType } = require('./v2/middlewares/upload');
      const buffer = Buffer.concat([
        Buffer.from('3026b2758e66cf11a6d900aa0062ce6c', 'hex'),
        Buffer.alloc(200),
      ]);
      const res = { status(code) { this.code = code; return this; }, json(body) { done({ status: this.code, code: body.code }); } };
      await validateRealMimeType({ file: { buffer } }, res, () => done('accepted'));
    `);
    expect(timedOut).toBe(false);
    expect(result).toEqual({ status: 400, code: 'INVALID_FILE_TYPE' });
  }, 15000);
});
