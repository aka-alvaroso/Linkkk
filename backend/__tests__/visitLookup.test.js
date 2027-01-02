/** Visits to a link keep arriving at their destination whatever is remembered. */

jest.mock('../v2/utils/access', () => jest.requireActual('../v2/utils/access'));

const request = require('supertest');
const { app, createTestUser, createTestLink, prisma } = require('./helpers');
const access = require('../v2/utils/access');
const { throughCloudflare } = require('./throughCloudflare');

const DESTINATION = 'https://example.com/offer';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';

it('after ten thousand visitors the next ones still get in, and are saved with their country', async () => {
  jest.spyOn(global, 'fetch').mockImplementation(async () => ({ ok: true, json: async () => ({ location: { country_code: 'ES' } }) }));
  for (let i = 0; i < 10000; i++) await access.defineCountry(`10.0.${i >> 8}.${i & 255}`).catch(() => {});

  const { user } = await createTestUser('test_visit_lookup', 'visit_lookup@test.com');
  const link = await createTestLink(user.id, null, DESTINATION);
  for (let i = 1; i <= 5; i++) {
    const res = await request(app).get(`/r/${link.shortUrl}`).set({ 'User-Agent': BROWSER_UA, ...throughCloudflare(`203.0.113.${i}`) });
    expect(res.headers.location).toBe(DESTINATION);
  }
  const saved = await prisma.access.findMany({ where: { linkId: link.id } });
  expect(saved.map(({ country }) => country)).toEqual(Array(5).fill('ES'));
}, 30000);
