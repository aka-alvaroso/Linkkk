/**
 * Visits blocked by a rule are saved apart from the accesses, without counting
 * as visits anywhere.
 */

// What the IP lookup says about the visitor
const mockVisitor = {};
jest.mock('../v2/utils/access', () => ({
  ...jest.requireActual('../v2/utils/access'),
  defineCountry: async () => mockVisitor.country,
  defineIsVPN: async () => mockVisitor.isVpn,
  defineIsDatacenter: async () => mockVisitor.isDatacenter,
}));

const request = require('supertest');
const { app, createTestUser, createTestLink, createGuestSession, prisma } = require('./helpers');
const { hashPassword } = require('../v2/utils/password');
const { claimBlockedAccess, _reset } = require('../v2/utils/blockedAccessQuota');
const broadcaster = require('../v2/realtime/broadcaster');
const telegramService = require('../v2/services/telegramService');
const logger = require('../v2/utils/logger');

const DESTINATION = 'https://example.com/destination';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';
const PASSWORD = 'Secret123!';

describe('Blocked accesses', () => {
  let owner;
  let token;

  beforeAll(async () => {
    ({ user: owner, token } = await createTestUser('test_blocked_owner', 'blocked_owner@test.com'));
  });

  beforeEach(() => {
    _reset();
    Object.assign(mockVisitor, { country: 'US', isVpn: false, isDatacenter: false });
  });

  const blockRule = (settings = { reason: 'Solo para clientes' }, extra = {}) => ({
    priority: 5,
    actionType: 'block_access',
    actionSettings: settings,
    ...extra,
  });

  const gateRule = async () => ({
    priority: 1,
    actionType: 'password_gate',
    actionSettings: { passwordHash: await hashPassword(PASSWORD) },
  });

  const createLink = async (rules = [], data = {}) => {
    const link = await createTestLink(owner.id, null, DESTINATION);
    return prisma.link.update({
      where: { id: link.id },
      data: { ...data, rules: { create: rules } },
    });
  };

  // The test client is a loopback proxy, so the visitor's IP comes from this header
  const visit = (link, { ip = '203.0.113.77', userAgent = BROWSER_UA, query = '' } = {}) =>
    request(app)
      .get(`/r/${link.shortUrl}${query}`)
      .set('User-Agent', userAgent)
      .set('CF-Connecting-IP', ip);

  const unlock = (link, password = PASSWORD, userAgent = BROWSER_UA) =>
    request(app)
      .post(`/link/${link.shortUrl}/verify-password`)
      .set('User-Agent', userAgent)
      .set('CF-Connecting-IP', '203.0.113.77')
      .send({ password });

  const list = (link, authToken = token) =>
    request(app).get(`/accesses/link/${link.shortUrl}`).set('Cookie', `token=${authToken}`);

  const saved = (link) =>
    prisma.blockedAccess.findMany({ where: { linkId: link.id }, orderBy: { id: 'asc' } });

  const blockedLocation = (link, reason) =>
    expect.stringMatching(
      new RegExp(`/blocked\\?url=${link.shortUrl}&reason=${encodeURIComponent(reason)}$`)
    );

  describe('what is saved', () => {
    it('saves a visit blocked by a rule, with trimmed data', async () => {
      const link = await createLink([blockRule()]);

      const response = await visit(link, { query: '?src=qr&utm_source=news' }).expect(302);

      expect(response.headers.location).toEqual(blockedLocation(link, 'Solo para clientes'));
      const rows = await saved(link);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual({
        id: expect.any(Number),
        linkId: link.id,
        createdAt: expect.any(Date),
        ip: '203.0.113.0',
        country: 'US',
        browser: 'Chrome',
        source: 'qr',
        isVPN: false,
        isDatacenter: false,
        reason: 'Solo para clientes',
      });
    });

    it.each([
      [{ country: 'ES', isVpn: true, isDatacenter: false }],
      [{ country: 'FR', isVpn: false, isDatacenter: true }],
    ])('saves what is known about the visitor: %p', async (visitor) => {
      Object.assign(mockVisitor, visitor);
      const link = await createLink([blockRule()]);
      const gated = await createLink([await gateRule(), blockRule()]);

      await visit(link);
      await unlock(gated);

      for (const blocked of [link, gated]) {
        const [row] = await saved(blocked);
        expect(row).toMatchObject({
          country: visitor.country,
          isVPN: visitor.isVpn,
          isDatacenter: visitor.isDatacenter,
        });
      }
    });

    it('falls back to the name of the rule, and to nothing', async () => {
      const named = await createLink([blockRule({}, { name: 'Fuera de España' })]);
      const unnamed = await createLink([blockRule({})]);

      expect((await visit(named)).headers.location).toEqual(blockedLocation(named, 'Access denied'));
      expect((await visit(unnamed)).headers.location).toEqual(blockedLocation(unnamed, 'Access denied'));

      expect((await saved(named))[0].reason).toBe('Fuera de España');
      expect((await saved(unnamed))[0].reason).toBeNull();
    });

    it('uses the reason of the else action when that is the one that blocks', async () => {
      const link = await createLink([
        {
          priority: 1,
          name: 'Solo España',
          conditions: { create: [{ field: 'country', operator: 'in', value: ['ES'] }] },
          actionType: 'redirect',
          actionSettings: { url: DESTINATION },
          elseActionType: 'block_access',
          elseActionSettings: { reason: 'No disponible en tu país' },
        },
      ]);

      await visit(link).expect(302);

      expect((await saved(link))[0].reason).toBe('No disponible en tu país');
    });

    it('saves the visits that go over a visit limit', async () => {
      const link = await createLink([
        blockRule(
          { reason: 'Límite alcanzado' },
          { conditions: { create: [{ field: 'access_count', operator: 'equals', value: 2 }] } }
        ),
      ]);

      for (let i = 0; i < 2; i++) {
        expect((await visit(link)).headers.location).toBe(DESTINATION);
      }
      for (let i = 0; i < 3; i++) {
        expect((await visit(link)).headers.location).toEqual(blockedLocation(link, 'Límite alcanzado'));
      }

      expect(await saved(link)).toHaveLength(3);
      expect(await prisma.access.count({ where: { linkId: link.id } })).toBe(2);
      expect((await prisma.link.findUnique({ where: { id: link.id } })).accessCount).toBe(2);
    });

    it('saves a block that comes after the right password, and never a wrong password', async () => {
      const link = await createLink([await gateRule(), blockRule()]);

      await visit(link).expect(302);
      await unlock(link, 'wrong').expect(403);
      expect(await saved(link)).toHaveLength(0);

      const response = await unlock(link).expect(200);
      expect(response.body.data.url).toEqual(blockedLocation(link, 'Solo para clientes'));
      expect(await saved(link)).toHaveLength(1);
    });
  });

  describe('what is not saved', () => {
    it('ignores disabled links and allowed visits', async () => {
      const disabled = await createLink([blockRule()], { status: false });
      const allowed = await createLink();

      expect((await visit(disabled)).headers.location).toContain('/disabled');
      expect((await visit(allowed)).headers.location).toBe(DESTINATION);

      expect(await saved(disabled)).toHaveLength(0);
      expect(await saved(allowed)).toHaveLength(0);
    });

    it('ignores links of a banned account', async () => {
      const { user: banned } = await createTestUser('test_blocked_banned', 'blocked_banned@test.com');
      const link = await createLink([blockRule()], { userId: banned.id });
      await prisma.user.update({ where: { id: banned.id }, data: { blockedAt: new Date() } });

      expect((await visit(link)).headers.location).toContain('/disabled');

      expect(await saved(link)).toHaveLength(0);
    });

    it('ignores destinations flagged as unsafe', async () => {
      const safeBrowsing = require('../v2/services/safeBrowsing');
      jest.spyOn(safeBrowsing, 'checkUrl').mockResolvedValue({ flagged: true, threats: ['MALWARE'] });
      jest.spyOn(telegramService, 'notifyUnsafeUrl').mockResolvedValue({});
      const plain = await createLink();
      const gated = await createLink([await gateRule()]);

      expect((await visit(plain)).headers.location).toContain('flagged%20as%20unsafe');
      expect((await unlock(gated)).body.data.url).toContain('flagged%20as%20unsafe');

      expect(await saved(plain)).toHaveLength(0);
      expect(await saved(gated)).toHaveLength(0);
    });

    it('ignores detected bots, also after a password', async () => {
      const link = await createLink([blockRule()]);
      const gated = await createLink([await gateRule(), blockRule()]);
      const bot = 'Googlebot/2.1 (+http://www.google.com/bot.html)';

      await visit(link, { userAgent: bot }).expect(200);
      await unlock(gated, PASSWORD, bot).expect(200);

      expect(await saved(link)).toHaveLength(0);
      expect(await saved(gated)).toHaveLength(0);
    });
  });

  it('counts as a visit nowhere', async () => {
    const dashboard = { write: jest.fn(), end: jest.fn() };
    broadcaster.subscribe(owner.id, dashboard);
    const firstClick = jest.spyOn(telegramService, 'notifyFirstClick').mockResolvedValue({});
    const link = await createLink([blockRule()]);

    await visit(link, { query: '?utm_campaign=summer' }).expect(302);

    expect(await saved(link)).toHaveLength(1);
    const { accessCount, scanCount } = await prisma.link.findUnique({ where: { id: link.id } });
    expect([accessCount, scanCount]).toEqual([0, 0]);
    expect(await prisma.access.count({ where: { linkId: link.id } })).toBe(0);
    expect(dashboard.write).not.toHaveBeenCalled();
    // An allowed visit does reach both, so those checks mean something. The
    // first-click notice is sent in the background, hence the wait.
    await visit(await createLink());
    for (let i = 0; i < 50 && firstClick.mock.calls.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(dashboard.write).toHaveBeenCalledTimes(1);
    expect(firstClick).toHaveBeenCalledTimes(1);
    expect(firstClick).not.toHaveBeenCalledWith(expect.anything(), link.shortUrl, expect.anything());
    broadcaster.unsubscribe(owner.id, dashboard);

    const stats = await request(app)
      .get(`/accesses/link/${link.shortUrl}/stats?period=7d`)
      .set('Cookie', `token=${token}`)
      .expect(200);
    const withoutBlocks = await request(app)
      .get(`/accesses/link/${(await createLink()).shortUrl}/stats?period=7d`)
      .set('Cookie', `token=${token}`)
      .expect(200);
    expect(stats.body.data).toEqual(withoutBlocks.body.data);
  });

  describe('limits', () => {
    it('saves 5 of 20 simultaneous reloads and answers all of them the same', async () => {
      const link = await createLink([blockRule()]);

      const responses = await Promise.all(Array.from({ length: 20 }, () => visit(link)));

      const locations = new Set(responses.map((r) => `${r.status} ${r.headers.location}`));
      expect(locations.size).toBe(1);
      expect([...locations][0]).toContain('302 ');
      expect(responses[0].headers.location).toEqual(blockedLocation(link, 'Solo para clientes'));
      expect(await saved(link)).toHaveLength(5);

      await visit(link, { ip: '203.0.113.78' });
      expect(await saved(link)).toHaveLength(6);
    });

    it('counts an IPv6 network as one visitor', async () => {
      const link = await createLink([blockRule()]);

      for (let i = 1; i <= 7; i++) await visit(link, { ip: `2001:db8:1:2::${i}` });
      expect(await saved(link)).toHaveLength(5);

      await visit(link, { ip: '2001:db8:1:3::1' });
      expect(await saved(link)).toHaveLength(6);
    });

    it('does not spend slots on failed saves, and still never saves more than 5', async () => {
      const link = await createLink([blockRule()]);
      jest.spyOn(logger, 'error').mockImplementation(() => {});
      const create = jest.spyOn(prisma.blockedAccess, 'create').mockRejectedValue(new Error('down'));
      for (let i = 0; i < 6; i++) await visit(link);
      expect(create).toHaveBeenCalledTimes(6);
      create.mockRestore();

      await Promise.all(Array.from({ length: 20 }, () => visit(link)));

      expect(await saved(link)).toHaveLength(5);
    });

    it('stops saving and warns once when the daily total runs out', async () => {
      const warned = jest.spyOn(telegramService, 'notifyBlockedAccessLimit').mockResolvedValue({});
      const link = await createLink([blockRule()]);
      for (let i = 0; i < 5000; i++) {
        claimBlockedAccess({ linkId: -1 - Math.floor(i / 200), ip: `filler-${i}` });
      }

      for (let i = 0; i < 3; i++) {
        expect((await visit(link)).headers.location).toEqual(blockedLocation(link, 'Solo para clientes'));
      }

      expect(await saved(link)).toHaveLength(0);
      expect(warned).toHaveBeenCalledTimes(1);
    });
  });

  it('answers the same when it cannot be saved', async () => {
    const link = await createLink([blockRule()]);
    const gated = await createLink([await gateRule(), blockRule()]);
    const logged = jest.spyOn(logger, 'error').mockImplementation(() => {});
    jest.spyOn(prisma.blockedAccess, 'create').mockRejectedValue(new Error('disk full'));

    expect((await visit(link)).headers.location).toEqual(blockedLocation(link, 'Solo para clientes'));
    const response = await unlock(gated).expect(200);

    expect(response.body.data.url).toEqual(blockedLocation(gated, 'Solo para clientes'));
    expect(logged).toHaveBeenCalledTimes(2);
  });

  describe('list', () => {
    const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60 * 1000);

    const createAccess = (link, createdAt) =>
      prisma.access.create({
        data: {
          linkId: link.id, createdAt, userAgent: BROWSER_UA, ip: '198.51.100.9',
          country: 'ES', isVPN: false, isBot: false,
        },
      });

    const createBlocked = (link, createdAt) =>
      prisma.blockedAccess.create({
        data: {
          linkId: link.id, createdAt, browser: 'Firefox', ip: '203.0.113.0',
          country: 'US', source: 'direct', isVPN: true, isDatacenter: true, reason: 'Motivo',
        },
      });

    it('mixes both kinds, newest first, and marks each one', async () => {
      const link = await createLink();
      const oldest = await createAccess(link, at(30));
      const blocked = await createBlocked(link, at(20));
      const newest = await createAccess(link, at(10));

      const { body } = await list(link).expect(200);

      expect(body.data.map((a) => [a.id, a.blocked])).toEqual([
        [newest.id, false],
        [`blocked-${blocked.id}`, true],
        [oldest.id, false],
      ]);
      expect(body.data[1]).toEqual({
        id: `blocked-${blocked.id}`,
        linkId: link.id,
        createdAt: blocked.createdAt.toISOString(),
        userAgent: 'Firefox',
        ip: '203.0.113.0',
        country: 'US',
        source: 'direct',
        isVPN: true,
        isBot: false,
        isDatacenter: true,
        blocked: true,
        reason: 'Motivo',
      });
    });

    it('is only for the owner of the link', async () => {
      const { token: stranger } = await createTestUser('test_blocked_other', 'blocked_other@test.com');
      const { cookies } = await createGuestSession();
      const link = await createLink();
      await createBlocked(link, at(1));

      const other = await list(link, stranger);
      const guest = await request(app).get(`/accesses/link/${link.shortUrl}`).set('Cookie', cookies || []);

      for (const response of [other, guest]) {
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(response.body)).not.toContain('Motivo');
      }
    });

    it('is not shown to a guest, not even for their own link', async () => {
      const { guestSession, cookies } = await createGuestSession();
      const link = await createTestLink(null, guestSession.id, DESTINATION);
      await createBlocked(link, at(1));
      // The session does own the link: it can read the link itself
      await request(app).get(`/link/${link.shortUrl}`).set('Cookie', cookies).expect(200);

      const response = await request(app).get(`/accesses/link/${link.shortUrl}`).set('Cookie', cookies);

      expect(response.status).toBe(403);
      expect(JSON.stringify(response.body)).not.toContain('Motivo');
    });

    it('leaves the public demo as it was', async () => {
      const link = await createLink([], { shortUrl: 'demo-detection' });
      await createAccess(link, at(2));
      await createBlocked(link, at(1));

      const { body } = await request(app).get('/accesses/demo/demo-detection').expect(200);

      expect(body.data).toHaveLength(1);
      expect(body.data[0]).not.toHaveProperty('blocked');
    });

    it('disappears with its link', async () => {
      const link = await createLink();
      await createBlocked(link, at(1));

      await prisma.link.delete({ where: { id: link.id } });

      expect(await saved(link)).toHaveLength(0);
    });
  });
});
