/**
 * How many images an account can upload, with the figures of production.
 * Cloudinary is always faked.
 */

jest.mock('../v2/config/environment', () => require('./productionLimits').config());
jest.mock('../v2/services/cloudinary', () => ({
  uploadLogo: jest.fn(),
  deleteLogo: jest.fn(),
  uploadMetadataImage: jest.fn(),
  deleteMetadataImage: jest.fn(),
}));

const request = require('supertest');
const cloudinary = require('../v2/services/cloudinary');
const { app, createTestLink } = require('./helpers');
const { repeat, tally, newAccount } = require('./productionLimits');

const HOUR = 60 * 60 * 1000;
// The server only looks at the first bytes: the signature is all it takes
const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(64)]);

describe('Uploading images', () => {
  let now;
  let account;
  let link;

  beforeEach(async () => {
    now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const uploaded = { url: 'https://res.cloudinary.com/demo/image/upload/v1/a.png', publicId: 'a' };
    cloudinary.uploadLogo.mockResolvedValue(uploaded);
    cloudinary.uploadMetadataImage.mockResolvedValue(uploaded);
    account = await newAccount();
    link = await createTestLink(account.user.id);
  });

  const upload = async ({ kind = 'logo', file = png, who = account, to = link } = {}) => {
    const [path, field] = { logo: ['qr/logo', 'logo'], preview: ['metadata/image', 'image'] }[kind];
    const { status, body } = await request(app)
      .post(`/link/${to.shortUrl}/${path}`)
      .set('Cookie', [`token=${who.token}`])
      .attach(field, file, { filename: 'a.png', contentType: 'image/png' });
    return status === 429 ? body.code : status;
  };
  const sent = () =>
    cloudinary.uploadLogo.mock.calls.length + cloudinary.uploadMetadataImage.mock.calls.length;

  it('allows forty in an hour and a hundred in a day, logos and previews together', async () => {
    const day = [];
    for (let hour = 0; hour < 3; hour++) {
      day.push(tally(await repeat(42, (i) => upload({ kind: i % 2 ? 'logo' : 'preview' }))));
      now += HOUR + 1;
    }

    expect(day).toEqual([
      { 200: 40, UPLOAD_HOUR_LIMIT_EXCEEDED: 2 },
      { 200: 40, UPLOAD_HOUR_LIMIT_EXCEEDED: 2 },
      { 200: 20, UPLOAD_DAY_LIMIT_EXCEEDED: 20, UPLOAD_HOUR_LIMIT_EXCEEDED: 2 },
    ]);
    expect(sent()).toBe(100);

    // Another account has its own
    const other = await newAccount();
    expect(await upload({ who: other, to: await createTestLink(other.user.id) })).toBe(200);

    now += 24 * HOUR;
    expect(await upload()).toBe(200);
  }, 60000);

  it('does not take away from the day the files that were refused', async () => {
    for (let hour = 0; hour < 3; hour++) {
      expect(tally(await repeat(40, () => upload({ file: Buffer.from('not an image') })))).toEqual({ 400: 40 });
      now += HOUR + 1;
    }
    expect(await upload()).toBe(200);
  }, 60000);
});
