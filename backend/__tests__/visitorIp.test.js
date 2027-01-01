/**
 * The same visitor address is used by the limits, the saved visits, the rules
 * and the blocked accesses, on every way in.
 */

const mockLookedUp = [];
jest.mock('../v2/utils/access', () => ({
  ...jest.requireActual('../v2/utils/access'),
  defineCountry: async (ip) => {
    mockLookedUp.push(ip);
    return ip === '203.0.113.7' ? 'ES' : 'US';
  },
  defineIsVPN: async () => false,
  defineIsDatacenter: async () => false,
}));

const request = require('supertest');
const { app, createTestUser, createTestLink, prisma } = require('./helpers');
const { throughCloudflare } = require('./throughCloudflare');
const { _reset } = require('../v2/utils/blockedAccessQuota');

const VISITOR = '203.0.113.7';
const EDGE = '172.70.1.1';
const CUSTOM_HOST = 'go.visitor-ip-test.com';
const DESTINATION = 'https://example.com/destination';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';

describe('Visitor address', () => {
  let owner;
  let domain;

  beforeAll(async () => {
    ({ user: owner } = await createTestUser('test_visitor_ip', 'visitor_ip@test.com'));
    domain = await prisma.customDomain.create({
      data: { userId: owner.id, domain: CUSTOM_HOST, status: 'ACTIVE' },
    });
  });

  beforeEach(() => {
    _reset();
    mockLookedUp.length = 0;
  });

  const createLink = async (condition, data = {}) => {
    const link = await createTestLink(owner.id, null, DESTINATION);
    return prisma.link.update({
      where: { id: link.id },
      data: {
        ...data,
        rules: condition && {
          create: [{
            priority: 1,
            actionType: 'block_access',
            actionSettings: { reason: 'Rule' },
            conditions: { create: [condition] },
          }],
        },
      },
    });
  };

  const visit = (link, headers) =>
    request(app).get(`/r/${link.shortUrl}`).set({ 'User-Agent': BROWSER_UA, ...headers });

  it('is the one saved, looked up and compared by the rules through Cloudflare', async () => {
    const open = await createLink();
    const byIp = await createLink({ field: 'ip', operator: 'in', value: ['203.0.113.0/24'] });
    const byCountry = await createLink({ field: 'country', operator: 'in', value: ['ES'] });

    expect((await visit(open, throughCloudflare(VISITOR))).headers.location).toBe(DESTINATION);
    for (const link of [byIp, byCountry]) {
      expect((await visit(link, throughCloudflare(VISITOR))).headers.location).toContain('/blocked?');
      expect((await visit(link, throughCloudflare('198.51.100.9'))).headers.location).toBe(DESTINATION);
    }

    expect((await prisma.access.findFirst({ where: { linkId: open.id } })).ip).toBe(VISITOR);
    expect((await prisma.blockedAccess.findFirst({ where: { linkId: byIp.id } })).ip).toBe('203.0.113.0');
    expect(new Set(mockLookedUp)).toEqual(new Set([VISITOR, '198.51.100.9']));
  });

  it.each([
    ['directly', VISITOR],
    ['from a Cloudflare address', EDGE],
  ])('cannot be made up on a custom domain reached %s', async (_, peer) => {
    const link = await createLink(undefined, { customDomainId: domain.id });

    for (const fake of ['1.1.1.1', '2.2.2.2']) {
      const headers = throughCloudflare(fake, { edge: peer, host: CUSTOM_HOST });
      expect((await visit(link, headers)).headers.location).toBe(DESTINATION);
    }

    const ips = (await prisma.access.findMany({ where: { linkId: link.id } })).map((row) => row.ip);
    expect(ips).toEqual([peer, peer]);
  });

  it.each(['linkkk.dev.', 'Linkkk.dev:443', 'LINKKK.DEV.:443'])('is the same when our name is written %s', async (host) => {
    const link = await createLink();
    expect((await visit(link, throughCloudflare(VISITOR, { host }))).headers.location).toBe(DESTINATION);
    expect((await prisma.access.findFirst({ where: { linkId: link.id } })).ip).toBe(VISITOR);
  });

  it('opens a custom domain however its name is written', async () => {
    const link = await createLink();
    const Host = `${CUSTOM_HOST.toUpperCase()}.:443`;
    const response = await request(app).get(`/${link.shortUrl}`).set({ 'User-Agent': BROWSER_UA, Host });
    expect(response.headers.location).toBe(DESTINATION);
  });

  it('limits the saved blocked accesses per visitor, not per Cloudflare server', async () => {
    const link = await createLink({ field: 'country', operator: 'in', value: ['ES', 'US'] });

    for (let i = 0; i < 7; i++) await visit(link, throughCloudflare(VISITOR, { edge: `172.70.1.${i}` }));
    await visit(link, throughCloudflare('198.51.100.9'));

    expect(await prisma.blockedAccess.count({ where: { linkId: link.id } })).toBe(6);
  });

  it('is counted by the general limit, before any route', async () => {
    const left = async (headers) =>
      Number((await request(app).get('/status').set(headers)).headers['ratelimit-remaining']);

    const first = await left(throughCloudflare('198.51.100.77', { edge: '172.70.1.1', host: 'api.linkkk.dev' }));
    const second = await left(throughCloudflare('198.51.100.77', { edge: '162.158.9.9', host: 'api.linkkk.dev' }));
    const other = await left(throughCloudflare('198.51.100.78', { edge: '172.70.1.1', host: 'api.linkkk.dev' }));

    expect([second, other]).toEqual([first - 1, first]);
  });

  it('keeps the internal endpoint for this machine only', async () => {
    const check = (headers = {}) =>
      request(app).get(`/internal/check-domain?domain=${CUSTOM_HOST}`).set(headers);

    expect((await check()).status).toBe(200);
    expect((await check({ 'X-Forwarded-For': VISITOR })).status).toBe(403);
    expect((await check(throughCloudflare(VISITOR))).status).toBe(403);
    expect((await check(throughCloudflare('127.0.0.1'))).status).toBe(403);
  });
});
