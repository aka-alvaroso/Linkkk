/**
 * Saving a visit must never get in the way of the visitor, and the stored
 * user agent is bounded.
 */

const request = require('supertest');
const { app, createTestUser, createTestLink, prisma } = require('./helpers');
const { hashPassword } = require('../v2/utils/password');
const logger = require('../v2/utils/logger');

const DESTINATION = 'https://example.com/destination';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36 ';
const PASSWORD = 'Secret123!';

describe('Saving a visit', () => {
  let user;

  beforeAll(async () => {
    ({ user } = await createTestUser('test_access_save', 'access_save@test.com'));
  });

  const createGatedLink = async () => {
    const link = await createTestLink(user.id, null, DESTINATION);
    await prisma.linkRule.create({
      data: {
        linkId: link.id,
        priority: 1,
        actionType: 'password_gate',
        actionSettings: { passwordHash: await hashPassword(PASSWORD) },
      },
    });
    return link;
  };

  const visit = (link, userAgent = BROWSER_UA) =>
    request(app).get(`/r/${link.shortUrl}`).set('User-Agent', userAgent);

  const unlock = (link, userAgent = BROWSER_UA) =>
    request(app)
      .post(`/link/${link.shortUrl}/verify-password`)
      .set('User-Agent', userAgent)
      .send({ password: PASSWORD });

  describe('when the database rejects it', () => {
    beforeEach(() => {
      jest.spyOn(prisma, '$transaction').mockRejectedValue(new Error('disk full'));
    });

    it('still redirects to the destination and logs the failure', async () => {
      const logged = jest.spyOn(logger, 'error').mockImplementation(() => {});
      const link = await createTestLink(user.id, null, DESTINATION);

      const response = await visit(link).expect(302);

      expect(response.headers.location).toBe(DESTINATION);
      expect(logged).toHaveBeenCalledWith(
        'Failed to save access',
        expect.objectContaining({ shortUrl: link.shortUrl, error: 'disk full' })
      );
    });

    it('still returns the destination after a correct password', async () => {
      const link = await createGatedLink();

      const response = await unlock(link).expect(200);

      expect(response.body.data).toMatchObject({ success: true, url: DESTINATION });
    });
  });

  it('keeps the row and the counter together when only one of them fails', async () => {
    const link = await createTestLink(user.id, null, DESTINATION);
    // The counter is a 32-bit integer: incrementing its maximum fails for real
    await prisma.link.update({ where: { id: link.id }, data: { accessCount: 2147483647 } });

    const response = await visit(link).expect(302);

    expect(response.headers.location).toBe(DESTINATION);
    expect(await prisma.access.count({ where: { linkId: link.id } })).toBe(0);
  });

  describe('user agent', () => {
    const storedUserAgent = async (link) =>
      (await prisma.access.findFirstOrThrow({ where: { linkId: link.id } })).userAgent;

    it.each([
      [511, 511],
      [512, 512],
      [513, 512],
      [8000, 512],
    ])('stores %i characters as %i', async (sent, stored) => {
      const link = await createTestLink(user.id, null, DESTINATION);
      const userAgent = BROWSER_UA.padEnd(sent, 'x');

      await visit(link, userAgent).expect(302);

      expect(await storedUserAgent(link)).toBe(userAgent.slice(0, stored));
    });

    it('is also bounded after a password', async () => {
      const link = await createGatedLink();

      await unlock(link, BROWSER_UA.padEnd(8000, 'x')).expect(200);

      expect(await storedUserAgent(link)).toHaveLength(512);
    });

    it('is still "Unknown" when the visitor sends none', async () => {
      const link = await createTestLink(user.id, null, DESTINATION);

      await request(app).get(`/r/${link.shortUrl}`).unset('User-Agent').expect(302);

      expect(await storedUserAgent(link)).toBe('Unknown');
    });
  });
});
