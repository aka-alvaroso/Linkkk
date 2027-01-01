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

  it('does not lead to an address nobody has checked', async () => {
    const url = await visit(await createTestLink(owner.id, null, DESTINATION));
    expect(url).toContain('/blocked?');
    expect(url).not.toContain('flagged');
  });
});
