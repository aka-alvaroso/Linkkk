/**
 * Visit limits: a link whose rules depend on the number of visits never lets in
 * more than the allowed ones, and only hands out its destination to visits that
 * have been counted.
 */

const request = require('supertest');
const { app, createTestUser, createTestLink, prisma } = require('./helpers');
const bcryptjs = require('bcryptjs');
const { _reset } = require('../v2/utils/blockedAccessQuota');
const broadcaster = require('../v2/realtime/broadcaster');
const logger = require('../v2/utils/logger');

const HOST = 'limited-destination.example.com';
const DESTINATION = `https://${HOST}/offer`;
const SOLD_OUT = 'https://example.com/sold-out';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';
const BOT_UAS = [
  'Googlebot/2.1 (+http://www.google.com/bot.html)',
  'WhatsApp/2.23.20.0',
  'TelegramBot (like TwitterBot)',
  'facebookexternalhit/1.1',
  'curl/8.4.0',
];
const PASSWORD = 'Secret123!';

const count = (operator, value) => ({
  conditions: { create: [{ field: 'access_count', operator, value }] },
});

const limitRule = (max, extra = {}) => ({
  priority: 5,
  ...count('equals', max),
  actionType: 'block_access',
  actionSettings: { reason: 'Limit' },
  ...extra,
});

describe('Visit limit', () => {
  let owner;
  let passwordHash;

  beforeAll(async () => {
    ({ user: owner } = await createTestUser('test_visit_limit', 'visit_limit@test.com'));
    passwordHash = await bcryptjs.hash(PASSWORD, 10);
  });

  beforeEach(() => _reset());

  const gateRule = () => ({
    priority: 1,
    actionType: 'password_gate',
    actionSettings: { passwordHash },
  });

  const createLink = async (rules = [], data = {}) => {
    const link = await createTestLink(owner.id, null, DESTINATION);
    return prisma.link.update({ where: { id: link.id }, data: { ...data, rules: { create: rules } } });
  };

  let visitor = 0;
  const visit = (link, { query = '', userAgent = BROWSER_UA } = {}) =>
    request(app)
      .get(`/r/${link.shortUrl}${query}`)
      .set('User-Agent', userAgent)
      .set('CF-Connecting-IP', `203.0.113.${visitor++ % 250}`);

  const unlock = (link, { body = {}, userAgent = BROWSER_UA } = {}) =>
    request(app)
      .post(`/link/${link.shortUrl}/verify-password`)
      .set('User-Agent', userAgent)
      .set('CF-Connecting-IP', `203.0.113.${visitor++ % 250}`)
      .send({ password: PASSWORD, ...body });

  const open = async (link, options) => (await visit(link, options)).headers.location;
  const gotIn = (url) => url.startsWith(DESTINATION);

  const counters = async (link) => {
    const { accessCount, scanCount } = await prisma.link.findUnique({ where: { id: link.id } });
    return { accessCount, scanCount };
  };
  const rows = (link, source) => prisma.access.count({ where: { linkId: link.id, source } });
  const blocked = (link) => prisma.blockedAccess.count({ where: { linkId: link.id } });

  describe('QR scans', () => {
    it('count towards the limit, and are still told apart from clicks', async () => {
      const link = await createLink([limitRule(3)]);

      const urls = [];
      for (const query of ['?src=qr', '', '?src=qr', '?src=qr', '']) urls.push(await open(link, { query }));

      expect(urls.map(gotIn)).toEqual([true, true, true, false, false]);
      expect(await counters(link)).toEqual({ accessCount: 1, scanCount: 2 });
      expect([await rows(link, 'direct'), await rows(link, 'qr')]).toEqual([1, 2]);
      expect(await blocked(link)).toBe(2);
    });

    it('count towards the limit after a password', async () => {
      const link = await createLink([gateRule(), limitRule(2)]);

      const urls = [];
      for (let i = 0; i < 3; i++) {
        urls.push((await unlock(link, { body: { src: 'qr' } })).body.data.url);
      }

      expect(urls.map(gotIn)).toEqual([true, true, false]);
      expect(await counters(link)).toEqual({ accessCount: 0, scanCount: 2 });
      expect(await blocked(link)).toBe(1);
    });
  });

  describe('ways of writing the limit', () => {
    const block = { actionType: 'block_access', actionSettings: { reason: 'Limit' } };
    const enter = { actionType: 'redirect', actionSettings: { url: '{{longUrl}}' } };

    it.each([
      ['block when it equals', { priority: 1, ...count('equals', 2), ...block }],
      ['block when it is greater', { priority: 1, ...count('greater_than', 1), ...block }],
      ['block unless it is less', {
        priority: 1,
        ...count('less_than', 2),
        ...enter,
        elseActionType: 'block_access',
        elseActionSettings: { reason: 'Limit' },
      }],
      ['a list where any condition is enough', {
        priority: 1,
        match: 'OR',
        conditions: {
          create: [
            { field: 'country', operator: 'in', value: ['ZZ'] },
            { field: 'access_count', operator: 'greater_than', value: 1 },
          ],
        },
        ...block,
      }],
    ])('lets in exactly two: %s', async (_, rule) => {
      const link = await createLink([rule]);

      const urls = [];
      for (const query of ['?src=qr', '', '', '?src=qr']) urls.push(await open(link, { query }));

      expect(urls.map(gotIn)).toEqual([true, true, false, false]);
    });

    it('sends the rest to another address when that is what the rule says', async () => {
      const link = await createLink([
        { priority: 1, ...count('greater_than', 1), actionType: 'redirect', actionSettings: { url: SOLD_OUT } },
      ]);

      const urls = await Promise.all(Array.from({ length: 10 }, () => open(link)));

      expect(urls.filter(gotIn)).toHaveLength(2);
      expect(urls.filter((url) => url === SOLD_OUT)).toHaveLength(8);
      expect(await counters(link)).toEqual({ accessCount: 10, scanCount: 0 });
    });

    it('stays closed when the link had already gone past the limit', async () => {
      const link = await createLink([limitRule(5)], { accessCount: 5, scanCount: 3 });

      expect(gotIn(await open(link))).toBe(false);
      expect(await counters(link)).toEqual({ accessCount: 5, scanCount: 3 });
    });
  });

  describe('clients that introduce themselves as bots', () => {
    it.each(BOT_UAS)('get a preview without the destination, and do not count: %s', async (userAgent) => {
      const link = await createLink([limitRule(2)], {
        metadata: { create: { enabled: true, ogTitle: 'My offer' } },
      });

      const response = await visit(link, { userAgent }).expect(200);

      expect(response.text).toContain('My offer');
      expect(response.text).not.toContain(HOST);
      expect(JSON.stringify(response.headers)).not.toContain(HOST);
      expect(response.text).not.toMatch(/http-equiv|<script|<a /);
      expect(await counters(link)).toEqual({ accessCount: 0, scanCount: 0 });
      expect(await rows(link)).toBe(0);
    });

    it('do not get the address of a rule either', async () => {
      const link = await createLink([
        {
          priority: 1,
          ...count('less_than', 2),
          actionType: 'redirect',
          actionSettings: { url: 'https://secret-place.example.com/' },
          elseActionType: 'block_access',
          elseActionSettings: {},
        },
      ]);

      const response = await visit(link, { userAgent: BOT_UAS[0], query: '?src=qr' }).expect(200);

      expect(response.text).not.toContain('secret-place');
    });

    it('are still sent to the password or blocked page', async () => {
      const gated = await createLink([gateRule(), limitRule(2)]);
      const full = await createLink([limitRule(0)]);

      expect((await visit(gated, { userAgent: BOT_UAS[0] })).text).toContain('/password?');
      expect((await visit(full, { userAgent: BOT_UAS[0] })).text).toContain('/blocked?');
    });

    it('count like anyone else after a correct password', async () => {
      const link = await createLink([gateRule(), limitRule(1)]);

      const first = await unlock(link, { userAgent: BOT_UAS[0] });
      const second = await unlock(link, { userAgent: BOT_UAS[0] });

      expect([first, second].map((r) => gotIn(r.body.data.url))).toEqual([true, false]);
      expect(await counters(link)).toEqual({ accessCount: 1, scanCount: 0 });
    });
  });

  describe('simultaneous visits', () => {
    it('lets in exactly two out of fifty', async () => {
      const link = await createLink([limitRule(2)]);

      const urls = await Promise.all(
        Array.from({ length: 50 }, (_, i) => open(link, { query: i % 2 ? '?src=qr' : '' }))
      );

      expect(urls.filter(gotIn)).toHaveLength(2);
      expect(urls.filter((url) => url.includes('/blocked?'))).toHaveLength(48);
      const { accessCount, scanCount } = await counters(link);
      expect(accessCount + scanCount).toBe(2);
      expect(await rows(link)).toBe(2);
    });

    it('lets in exactly two out of fifty with the right password', async () => {
      const link = await createLink([gateRule(), limitRule(2)]);

      const responses = await Promise.all(Array.from({ length: 50 }, () => unlock(link)));
      const urls = responses.map((r) => r.body.data.url);

      expect(urls.filter(gotIn)).toHaveLength(2);
      expect(urls.filter((url) => url.includes('/blocked?'))).toHaveLength(48);
      expect(await counters(link)).toEqual({ accessCount: 2, scanCount: 0 });
    }, 30000);

    it('does not turn anyone away while there is room', async () => {
      const link = await createLink([limitRule(1000)]);

      const urls = await Promise.all(Array.from({ length: 50 }, () => open(link)));

      expect(urls.every(gotIn)).toBe(true);
      expect(await counters(link)).toEqual({ accessCount: 50, scanCount: 0 });
      expect(await rows(link)).toBe(50);
    });
  });

  describe('when something fails', () => {
    beforeEach(() => jest.spyOn(logger, 'error').mockImplementation(() => {}));

    it('does not hand out the destination if the visit cannot be counted', async () => {
      const data = { accessCount: 2147483647 }; // the counter cannot grow any more
      const plain = await createLink([limitRule(3000000000)], data);
      const gated = await createLink([gateRule(), limitRule(3000000000)], data);

      expect(await open(plain)).toMatch(/\/error$/);
      const response = await unlock(gated);
      expect(response.status).toBe(500);
      expect(JSON.stringify(response.body)).not.toContain(HOST);
    });

    it('does not skip the limit if the rules cannot be evaluated', async () => {
      const broken = {
        priority: 2,
        actionType: 'redirect',
        actionSettings: { url: 'not an address' },
      };
      const plain = await createLink([broken, limitRule(1)]);
      const gated = await createLink([gateRule(), broken, limitRule(1)]);

      expect(await open(plain)).toMatch(/\/error$/);
      expect((await unlock(gated)).status).toBe(500);
    });

    it('keeps the visit counted even if its details cannot be saved', async () => {
      const link = await createLink([limitRule(2)]);
      jest.spyOn(prisma.access, 'create').mockRejectedValue(new Error('disk full'));

      const urls = [await open(link), await open(link), await open(link)];

      expect(urls.map(gotIn)).toEqual([true, true, false]);
      expect(await counters(link)).toEqual({ accessCount: 2, scanCount: 0 });
    });
  });

  it('tells the open dashboard about a counted visit once', async () => {
    const dashboard = { write: jest.fn() };
    broadcaster.subscribe(owner.id, dashboard);
    const link = await createLink(
      [limitRule(9)],
      { accessCount: 3, scanCount: 4 }
    );

    await open(link, { query: '?src=qr' });

    broadcaster.unsubscribe(owner.id, dashboard);

    const events = dashboard.write.mock.calls.map(([text]) => text).filter((t) => t.includes(link.shortUrl));
    expect(events).toHaveLength(1);
    expect(events[0]).toContain('"accessCount":3,"scanCount":5');
    expect(events[0]).toContain('"source":"qr"');
  });

  describe('links without a limit', () => {
    it('still offer the destination in the preview', async () => {
      const link = await createLink([{ priority: 1, ...count('equals', 9), actionType: 'notify', actionSettings: {} }]);

      const response = await visit(link, { userAgent: BOT_UAS[0] }).expect(200);

      expect(response.text).toContain(DESTINATION);
      expect(response.text).toMatch(/http-equiv="refresh"/);
    });

    it('count simultaneous clicks and scans as always', async () => {
      const link = await createLink();

      const urls = await Promise.all(
        Array.from({ length: 20 }, (_, i) => open(link, { query: i % 2 ? '?src=qr' : '' }))
      );

      expect(urls.every((url) => url === DESTINATION)).toBe(true);
      expect(await counters(link)).toEqual({ accessCount: 10, scanCount: 10 });
      expect(await rows(link)).toBe(20);
    });
  });
});
