/**
 * QR logo: upload, size limits, save and remove. Cloudinary is always faked.
 */

jest.mock('../v2/services/cloudinary', () => ({
  uploadLogo: jest.fn(),
  deleteLogo: jest.fn(),
  uploadMetadataImage: jest.fn(),
}));

const request = require('supertest');
const { createTestUser, createTestLink } = require('./helpers');
const app = require('../v2.js');
const prisma = require('../v2/prisma/client');
const cloudinary = require('../v2/services/cloudinary');

const LOGO_URL = 'https://res.cloudinary.com/demo/image/upload/v1/linkkk/qr-logos/1/logo_a.png';

// The server only looks at the first bytes: the signature is all it takes
const png = () => Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(64)]);

describe('QR logo', () => {
  let token;
  let link;

  // resetMocks clears the fake between tests
  beforeEach(async () => {
    cloudinary.uploadLogo.mockResolvedValue({ url: LOGO_URL, publicId: 'linkkk/qr-logos/1/logo_a' });
    const account = await createTestUser('test_qrlogo', 'test_qrlogo@example.com');
    token = account.token;
    link = await createTestLink(account.user.id);
  });

  afterEach(async () => {
    await cleanupTestData();
  });

  const auth = (req) => req.set('Cookie', `token=${token}`);
  const save = (body) => auth(request(app).put(`/link/${link.shortUrl}/qr`)).send(body);
  const read = async () => (await auth(request(app).get(`/link/${link.shortUrl}/qr`))).body.data.qrConfig;
  const upload = (buffer, filename = 'logo.png', contentType = 'image/png') =>
    auth(request(app).post(`/link/${link.shortUrl}/qr/logo`)).attach('logo', buffer, { filename, contentType });

  it('lets a free account upload a logo', async () => {
    const res = await upload(png());
    expect(res.status).toBe(200);
    expect(res.body.data.logoUrl).toBe(LOGO_URL);
    expect(cloudinary.uploadLogo).toHaveBeenCalledTimes(1);
  });

  it('keeps the logo and its size after saving, and removes it', async () => {
    expect((await save({ logoUrl: LOGO_URL, logoSize: 0.25 })).status).toBe(200);
    expect(await read()).toMatchObject({ logoUrl: LOGO_URL, logoSize: 0.25 });

    expect((await save({ logoUrl: null })).status).toBe(200);
    expect(await read()).toMatchObject({ logoUrl: null, logoSize: 0.25 });
  });

  it.each([0.15, 0.35])('accepts the size %p, an end of the range', async (logoSize) => {
    expect((await save({ logoUrl: LOGO_URL, logoSize })).status).toBe(200);
  });

  // QR codes saved with the old default, and tabs still open with it, send 0.4
  it.each([0.36, 0.4])('stores the former size %p as 0.35 instead of failing', async (logoSize) => {
    expect((await save({ logoUrl: LOGO_URL, logoSize })).status).toBe(200);
    expect((await read()).logoSize).toBe(0.35);
  });

  it('saves a QR without logo that still carries the former default', async () => {
    const res = await save({ foregroundColor: '#112233', logoUrl: null, logoSize: 0.4 });
    expect(res.status).toBe(200);
    expect(await read()).toMatchObject({ foregroundColor: '#112233', logoUrl: null });
  });

  it.each([0.14, 0.41, 1, -0.2, '0.3', null])('rejects the size %p and stores nothing', async (logoSize) => {
    const res = await save({ logoUrl: LOGO_URL, logoSize });
    expect(res.status).toBe(400);
    expect(await prisma.qRConfig.count({ where: { linkId: link.id } })).toBe(0);
  });

  // Image dimensions are checked in the browser: the server check needs a
  // library that isn't among the dependencies
  it.each([
    ['a text file renamed to png', () => Buffer.from('not an image'), 'INVALID_FILE_TYPE'],
    ['a file over 2MB', () => Buffer.alloc(2 * 1024 * 1024 + 1), 'FILE_TOO_LARGE'],
  ])('rejects %s without uploading it', async (_name, make, code) => {
    const res = await upload(make());
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
    expect(cloudinary.uploadLogo).not.toHaveBeenCalled();
  });

  it('answers with an error when the upload itself fails', async () => {
    cloudinary.uploadLogo.mockRejectedValue(new Error('boom'));
    const res = await upload(png());
    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
  });

  it('leaves a link that never had QR settings as it was', async () => {
    expect(await read()).toMatchObject({ logoUrl: null, logoSize: 0.3, dotsStyle: 'square' });
    expect(await prisma.qRConfig.count({ where: { linkId: link.id } })).toBe(0);
  });
});
