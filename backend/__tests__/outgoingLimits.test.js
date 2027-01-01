/**
 * What a link can make the server send or ask outside: notifications to other
 * addresses and checks of new destinations.
 */

const { app, createTestUser, createTestLink, prisma } = require('./helpers');
const request = require('supertest');
const safeBrowsing = require('../v2/services/safeBrowsing');

const HOOK = 'https://hooks.example.com/visit';
const DESTINATION = 'https://example.com/offer';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';

let owner;
let token;
beforeAll(async () => {
  ({ user: owner, token } = await createTestUser('test_outgoing', 'outgoing@test.com'));
});

const visit = async (link) =>
  (await request(app).get(`/r/${link.shortUrl}`).set('User-Agent', BROWSER_UA)).headers.location;
const linkWith = async (rules) => {
  const link = await createTestLink(owner.id, null, DESTINATION);
  return prisma.link.update({ where: { id: link.id }, data: { rules: { create: rules } } });
};

describe('Notifications to other addresses', () => {
  it('are sixty a minute for each link, and never stop a visit', async () => {
    let now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const fetched = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
    const sent = () => fetched.mock.calls.filter(([url]) => url === HOOK).length;
    const notify = { actionType: 'notify', actionSettings: { webhookUrl: HOOK } };
    // Two rules, two notifications for each visit
    const link = await linkWith([{ priority: 1, ...notify }, { priority: 2, ...notify }]);
    const other = await linkWith([notify]);

    for (let i = 0; i < 35; i++) expect(await visit(link)).toBe(DESTINATION);
    expect(sent()).toBe(60);

    await visit(other);
    expect(sent()).toBe(61);

    now += 60 * 1000;
    await visit(link);
    expect(sent()).toBe(63);
  });
});

describe('Notifications of a whole account', () => {
  it('are a hundred and twenty a minute, whatever links it has', async () => {
    const now = Date.now() + 5 * 60 * 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const fetched = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
    const sent = () => fetched.mock.calls.filter(([url]) => url === HOOK).length;
    const notify = [{ actionType: 'notify', actionSettings: { webhookUrl: HOOK } }];

    for (let i = 0; i < 4; i++) {
      const link = await linkWith(notify);
      for (let j = 0; j < 40; j++) expect(await visit(link)).toBe(DESTINATION);
    }
    expect(sent()).toBe(120);

    const { user: other } = await createTestUser('test_outgoing_other', 'outgoing_other@test.com');
    const link = await createTestLink(other.id, null, DESTINATION);
    await prisma.linkRule.create({ data: { linkId: link.id, ...notify[0] } });
    await visit(link);
    expect(sent()).toBe(121);
  });
});

describe('Visits when destinations cannot be checked', () => {
  const RULE = 'https://rule.example.com/offer';
  const toRule = [{ actionType: 'redirect', actionSettings: { url: RULE } }];
  let google;

  beforeEach(() => {
    process.env.GOOGLE_SAFE_BROWSING_KEY = 'test-key';
    safeBrowsing._resetCache();
    google = { ok: true, json: async () => ({}) };
    const real = global.fetch;
    jest.spyOn(global, 'fetch').mockImplementation(async (url, ...rest) =>
      String(url).includes('safebrowsing') ? google : real(url, ...rest));
  });
  afterEach(() => {
    delete process.env.GOOGLE_SAFE_BROWSING_KEY;
    safeBrowsing._resetCache();
  });

  const googleFails = () => {
    google = { ok: false, status: 503 };
  };
  const spendQuota = async () => {
    for (let i = 0; i < 500; i++) {
      await safeBrowsing.checkUrl(`https://spent.example.com/${i}`, { account: `user:${owner.id}`, visit: true });
    }
  };

  it('go on for as long as Google fails, and afterwards', async () => {
    const link = await linkWith([]);
    const ruled = await linkWith(toRule);
    googleFails();
    for (let i = 0; i < 260; i++) {
      expect(await visit(link)).toBe(DESTINATION);
      expect(await visit(ruled)).toBe(RULE);
    }
    google = { ok: true, json: async () => ({}) };
    expect(await visit(link)).toBe(DESTINATION);
    expect(await visit(ruled)).toBe(RULE);
  }, 30000);

  it('still stop at something flagged before', async () => {
    const link = await linkWith([]);
    google = { ok: true, json: async () => ({ matches: [{ threatType: 'MALWARE' }] }) };
    expect(await visit(link)).toContain('flagged');
    googleFails();
    const now = Date.now() + 7 * 60 * 60 * 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    expect(await visit(link)).toContain('flagged');
  });

  it('without quota, only stop at destinations nobody has ever checked', async () => {
    const known = await linkWith([{ actionType: 'redirect', actionSettings: { url: 'https://known.example.com/' } }]);
    expect(await visit(known)).toBe('https://known.example.com/');
    await spendQuota();

    expect(await visit(known)).toBe('https://known.example.com/');
    expect(await visit(await linkWith([]))).toBe(DESTINATION);
    const stopped = await visit(await linkWith(toRule));
    expect(stopped).toContain('/blocked?');
    // The page says it in the language of the visitor
    expect(stopped).toContain('notice=unchecked');
    expect(stopped).not.toContain('reason=');
  });

  it('do not take away from what the owner can save', async () => {
    await spendQuota();
    const created = await request(app).post('/link').set('Cookie', [`token=${token}`]).send({ longUrl: 'https://example.com/other' });
    expect(created.status).toBe(201);
  });
});

describe('When an account has asked about too many new destinations', () => {
  beforeEach(() => {
    jest.spyOn(safeBrowsing, 'checkUrl').mockResolvedValue({ flagged: false, threats: [], skipped: 'account_quota' });
  });

  it('does not save another one', async () => {
    const link = await createTestLink(owner.id, null, DESTINATION);
    const created = await request(app).post('/link').set('Cookie', [`token=${token}`]).send({ longUrl: 'https://example.com/new' });
    const updated = await request(app).put(`/link/${link.shortUrl}`).set('Cookie', [`token=${token}`]).send({ longUrl: 'https://example.com/new' });

    for (const response of [created, updated]) {
      expect(response.status).toBe(429);
      expect(response.body.code).toBe('DESTINATION_CHECK_LIMIT_EXCEEDED');
    }
    expect(safeBrowsing.checkUrl).toHaveBeenCalledWith('https://example.com/new', { account: `user:${owner.id}` });
  });
});
