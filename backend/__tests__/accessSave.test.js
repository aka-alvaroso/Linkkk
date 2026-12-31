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

  const unlock = (link, userAgent = BROWSER_UA, body = {}) =>
    request(app)
      .post(`/link/${link.shortUrl}/verify-password`)
      .set('User-Agent', userAgent)
      .send({ password: PASSWORD, ...body });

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

  describe('unusual data sent by the visitor', () => {
    const EMOJI = '😀';
    const HALF = EMOJI[0];
    const VISIT_LIMIT = 2;
    // Header bytes reach the server as single-byte characters
    const asHeader = (text) => Buffer.from(text).toString('latin1');

    const limitRule = {
      priority: 5,
      actionType: 'block_access',
      actionSettings: { reason: 'Limit' },
      conditions: { create: [{ field: 'access_count', operator: 'equals', value: VISIT_LIMIT }] },
    };

    /** Sends four visits and checks that exactly the allowed ones got in, saved and counted. */
    const expectLimitToHold = async (link, open) => {
      const destinations = [];
      for (let i = 0; i < VISIT_LIMIT + 2; i++) destinations.push(await open());

      expect(destinations.map((url) => url.includes('/blocked'))).toEqual([false, false, true, true]);
      expect(destinations[0]).toBe(DESTINATION);
      expect(await prisma.access.count({ where: { linkId: link.id } })).toBe(VISIT_LIMIT);
      expect((await prisma.link.findUnique({ where: { id: link.id } })).accessCount).toBe(VISIT_LIMIT);
    };

    it.each([
      ['an emoji across the cut of a campaign', { query: { utm_source: 'a'.repeat(254) + EMOJI } }],
      ['only emojis', { query: { utm_campaign: EMOJI.repeat(250) } }],
      ['letters that grow in lowercase', { query: { utm_term: 'İ'.repeat(500) } }],
      ['a null character', { query: { utm_medium: 'a\0b' } }],
      ['bytes that are not text', { rawQuery: 'utm_source=%ED%A0%BD&utm_medium=%FF%00' }],
      ['the same parameter twice', { rawQuery: 'utm_source=a&utm_source=b&utm_medium[x]=1' }],
      ['every campaign field full', {
        query: Object.fromEntries(
          ['source', 'medium', 'campaign', 'term'].map((k) => [`utm_${k}`, EMOJI.repeat(225)])
        ),
      }],
      ['an emoji across the cut of the user agent', {
        headers: { 'User-Agent': asHeader(BROWSER_UA.padEnd(510, 'x') + EMOJI.repeat(5)) },
      }],
      ['a user agent that is not text', { headers: { 'User-Agent': `${BROWSER_UA}\xff\xfe\x80` } }],
      ['a very long user agent', { headers: { 'User-Agent': BROWSER_UA.padEnd(12000, 'x') } }],
      ['strange headers', {
        headers: {
          'CF-Connecting-IP': asHeader(`${EMOJI}, not an ip `.repeat(100)),
          'X-Forwarded-For': 'nonsense, ,;',
          Referer: '\xff',
          'Accept-Language': '\xff'.repeat(300),
        },
      }],
    ])('keeps counting with %s', async (_, { query = {}, rawQuery = '', headers = {} }) => {
      const link = await createTestLink(user.id, null, DESTINATION);
      await prisma.linkRule.create({ data: { linkId: link.id, ...limitRule } });

      await expectLimitToHold(link, async () => {
        const response = await request(app)
          .get(`/r/${link.shortUrl}${rawQuery && `?${rawQuery}`}`)
          .query(query)
          .set({ 'User-Agent': BROWSER_UA, ...headers });
        expect(response.status).toBe(302);
        return response.headers.location;
      });
    });

    it.each([
      ['half an emoji', { utm_source: HALF }],
      ['half an emoji inside the text', { utm_source: `news${HALF}letter`, other: HALF }],
      ['an emoji across the cut', { utm_campaign: 'a'.repeat(254) + EMOJI }],
      ['a null character', { utm_source: 'a\0b' }],
      ['a null character between two halves', { utm_source: `${EMOJI[0]}\0${EMOJI[1]}` }],
      ['values that are not text', { utm_source: { a: 1 }, utm_medium: ['x'], utm_term: 5 }],
      ['something that is not a list of parameters', HALF],
    ])('keeps counting after a password with %s', async (_, params) => {
      const link = await createGatedLink();
      await prisma.linkRule.create({ data: { linkId: link.id, ...limitRule } });
      // The original code failed here before saving, when passing them on
      await prisma.link.update({ where: { id: link.id }, data: { forwardParams: true } });

      await expectLimitToHold(link, async () => {
        const response = await unlock(link, BROWSER_UA, { params });
        expect(response.status).toBe(200);
        return response.body.data.url.replace(/^(https:\/\/example\.com\/destination)\?.*/, '$1');
      });
    });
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
