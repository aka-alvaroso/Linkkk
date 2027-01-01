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
const dns = require('dns').promises;
const logger = require('../v2/utils/logger');
const { _reset } = require('../v2/utils/blockedAccessQuota');
const { forgetActiveDomains } = require('../v2/utils/customDomains');

const VISITOR = '203.0.113.7';
const CUSTOM_HOST = 'go.visitor-ip-test.com';
const DESTINATION = 'https://example.com/destination';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';

describe('Visitor address', () => {
  let owner;
  let token;
  let domain;

  beforeAll(async () => {
    ({ user: owner, token } = await createTestUser('test_visitor_ip', 'visitor_ip@test.com'));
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

  describe('on a custom domain', () => {
    const through = (ip, options) => throughCloudflare(ip, { host: CUSTOM_HOST, ...options });
    // Caddy sends the visits of a custom domain to /r/:shortUrl; straight to the backend they are /:shortUrl
    const PATHS = [['/r/'], ['/']];
    const open = (prefix, link, headers) =>
      request(app).get(`${prefix}${link.shortUrl}`).set({ 'User-Agent': BROWSER_UA, ...headers });
    const left = async (headers, prefix = '/r/') =>
      Number((await open(prefix, { shortUrl: 'nothing' }, headers)).headers['ratelimit-remaining']);

    beforeEach(() => forgetActiveDomains());

    it.each(PATHS)('behind Cloudflare keeps the address, the country and the rules of the visitor: %s', async (prefix) => {
      const data = { customDomainId: domain.id };
      const plain = await createLink(undefined, data);
      const byIp = await createLink({ field: 'ip', operator: 'in', value: ['203.0.113.0/24'] }, data);
      const byCountry = await createLink({ field: 'country', operator: 'in', value: ['ES'] }, data);

      expect((await open(prefix, plain, through(VISITOR))).headers.location).toBe(DESTINATION);
      for (const link of [byIp, byCountry]) {
        expect((await open(prefix, link, through(VISITOR))).headers.location).toContain('/blocked?');
        expect((await open(prefix, link, through('198.51.100.9'))).headers.location).toBe(DESTINATION);
      }
      const saved = await prisma.access.findFirst({ where: { linkId: plain.id } });
      expect(saved).toMatchObject({ ip: VISITOR, country: 'ES' });
    });

    it.each(PATHS)('behind Cloudflare has its limits by visitor, not by Cloudflare server: %s', async (prefix) => {
      const [one, another] = prefix === '/' ? ['198.51.100.30', '198.51.100.31'] : ['198.51.100.32', '198.51.100.33'];
      const first = await left(through(one, { edge: '172.70.1.1' }), prefix);
      expect(await left(through(one, { edge: '162.158.9.9' }), prefix)).toBe(first - 1);
      expect(await left(through(another, { edge: '172.70.1.1' }), prefix)).toBe(first);
    });

    it.each(PATHS)('reached directly cannot make the address up: %s', async (prefix) => {
      const link = await createLink(undefined, { customDomainId: domain.id });
      const direct = '203.0.113.99';
      const before = await left(through('1.1.1.1', { edge: direct }), prefix);
      for (const fake of ['2.2.2.2', '3.3.3.3']) {
        expect((await open(prefix, link, through(fake, { edge: direct }))).headers.location).toBe(DESTINATION);
      }
      const ips = (await prisma.access.findMany({ where: { linkId: link.id } })).map((row) => row.ip);
      expect(ips).toEqual([direct, direct]);
      expect(await left(through('4.4.4.4', { edge: direct }), prefix)).toBe(before - 3);
    });

    it.each(['PENDING', 'VERIFYING', 'ERROR', null])('is not believed if it is not verified: %s', async (status) => {
      const host = `go.not-active-${String(status).toLowerCase()}.com`;
      const row = status && (await prisma.customDomain.create({ data: { userId: owner.id, domain: host, status } }));
      const first = await left(through('198.51.100.40', { host, edge: '172.70.5.5' }));
      expect(await left(through('198.51.100.41', { host, edge: '172.70.5.5' }))).toBe(first - 1);
      if (row) await prisma.customDomain.delete({ where: { id: row.id } });
    });

    it('is only believed for visits, not for the API', async () => {
      const api = async (ip) =>
        Number((await request(app).get('/none/none').set(through(ip, { edge: '172.70.6.6' }))).headers['ratelimit-remaining']);
      await left(through('198.51.100.50'));
      const first = await api('198.51.100.51');
      expect(await api('198.51.100.52')).toBe(first - 1);
    });

    it('asks the database once for everyone, and goes on with what it knew if it fails', async () => {
      jest.spyOn(logger, 'warn').mockImplementation(() => {});
      const asked = jest.spyOn(prisma.customDomain, 'findMany');
      await Promise.all(Array.from({ length: 20 }, (_, i) => left(through(`198.51.100.${100 + i}`))));
      await Promise.all(Array.from({ length: 20 }, (_, i) => left(through('198.51.100.60', { host: `made-up-${i}.com` }))));
      expect(asked).toHaveBeenCalledTimes(1);

      const now = Date.now();
      jest.spyOn(Date, 'now').mockImplementation(() => now + 61 * 1000);
      asked.mockRejectedValueOnce(new Error('down'));
      const first = await left(through('198.51.100.70', { edge: '172.70.7.7' }));
      expect(asked).toHaveBeenCalledTimes(2);
      expect(await left(through('198.51.100.71', { edge: '172.70.7.7' }))).toBe(first);
      expect(asked).toHaveBeenCalledTimes(2);
    });

    it('is believed as soon as it is verified, and not once it is deleted', async () => {
      const host = 'go.just-verified.com';
      await prisma.user.update({ where: { id: owner.id }, data: { role: 'PRO' } });
      const mine = (method, path) => request(app)[method](path).set('Cookie', `token=${token}`);
      const row = await prisma.customDomain.create({ data: { userId: owner.id, domain: host, status: 'PENDING' } });
      const shared = async (edge) => {
        const first = await left(through('198.51.100.80', { host, edge }));
        return (await left(through('198.51.100.81', { host, edge }))) !== first;
      };
      expect(await shared('172.70.8.1')).toBe(true);
      jest.spyOn(dns, 'resolveCname').mockResolvedValue(['linkkk.dev']);
      expect((await mine('post', `/domain/${row.id}/verify`)).status).toBe(200);
      expect(await shared('172.70.8.2')).toBe(false);
      expect((await mine('delete', `/domain/${row.id}`)).status).toBe(200);
      expect(await shared('172.70.8.3')).toBe(true);
    });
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
