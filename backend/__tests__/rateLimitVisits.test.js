/**
 * The limits of visits and of signing in with the figures of production.
 */

jest.mock('../v2/config/environment', () => require('./productionLimits').config());

const bcryptjs = require('bcryptjs');
const { createTestLink, prisma } = require('./helpers');
const { throughCloudflare } = require('./throughCloudflare');
const { repeat, tally, ORIGIN, newIp, newAccount, send, call, close } = require('./productionLimits');

jest.setTimeout(90000);
afterAll(close);
afterAll(() => prisma.customDomain.deleteMany({ where: { domain: CUSTOM_DOMAIN } }));

const DESTINATION = 'https://example.com/event';
const CUSTOM_DOMAIN = 'go.figures-event.com';
const BROWSER_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1';

const visit = (link, ip, host = 'linkkk.dev') =>
  send('GET', host === 'linkkk.dev' ? `/r/${link.shortUrl}?src=qr` : `/${link.shortUrl}?src=qr`, {
    ...throughCloudflare(ip, { host }),
    'User-Agent': BROWSER_UA,
  });

describe('Visits to links', () => {
  const landed = (response) => {
    const url = response.headers.location || String(response.status);
    return url.startsWith(DESTINATION) ? 'destination' : url.replace(/\?.*/, '');
  };

  it.each([
    ['our domain', 'linkkk.dev'],
    ['a custom domain', CUSTOM_DOMAIN],
  ])('lets in hundreds of people from the same wifi on %s, and then shows them a page', async (_, host) => {
    const { user, token } = await newAccount();
    const domain = host === 'linkkk.dev' ? null : await prisma.customDomain.create({
      data: { userId: user.id, domain: host, status: 'ACTIVE' },
    });
    const link = await createTestLink(user.id, null, DESTINATION);
    if (domain) await prisma.link.update({ where: { id: link.id }, data: { customDomainId: domain.id } });
    const ip = newIp();

    const places = await repeat(1010, async () => landed(await visit(link, ip, host)));
    expect(tally(places)).toEqual({ destination: 1000, [`${ORIGIN}/429`]: 10 });

    const refused = await visit(link, ip, host);
    expect(refused.status).toBe(302);
    expect(refused.headers['cache-control']).toBe('no-store');
    // The organiser is on the same wifi
    expect((await call('get', '/link', { ip, token })).status).toBe(200);
    expect((await call('get', '/csrf-token', { ip })).status).toBe(200);
  });

  it('also has a limit for the whole day', async () => {
    const { user } = await newAccount();
    const response = await visit(await createTestLink(user.id, null, DESTINATION), newIp());
    expect(landed(response)).toBe('destination');
    expect(response.headers['ratelimit-policy']).toBe('30000;w=86400');
  });

  describe('with a password', () => {
    const RIGHT = 'Right123!';
    let hash;
    beforeAll(async () => {
      hash = await bcryptjs.hash(RIGHT, 10);
    });

    const protectedLink = async () => {
      const { user } = await newAccount();
      const link = await createTestLink(user.id, null, DESTINATION);
      await prisma.linkRule.create({
        data: { linkId: link.id, actionType: 'password_gate', actionSettings: { passwordHash: hash } },
      });
      return link;
    };
    const attempt = async (link, ip, password = RIGHT) =>
      (await call('post', `/link/${link.shortUrl}/verify-password`, { ip, body: { password } })).status;

    it('lets in three hundred people from the same wifi, and then says so without leaving it saved', async () => {
      const link = await protectedLink();
      const ip = newIp();
      // Sent empty they count the same, without the time it takes to compare
      expect(tally(await repeat(299, () => attempt(link, ip, '')))).toEqual({ 400: 299 });
      expect(await attempt(link, ip)).toBe(200);
      expect(await attempt(link, ip)).toBe(429);

      const refused = await call('post', `/link/${link.shortUrl}/verify-password`, { ip, body: { password: RIGHT } });
      expect(refused.body.code).toBe('RATE_LIMIT_EXCEEDED');
      expect(refused.headers['cache-control']).toBe('no-store');
      expect(await attempt(link, newIp())).toBe(200);
    });

    it('takes the turn of a visit', async () => {
      const link = await protectedLink();
      const ip = newIp();
      const left = async () => Number((await visit(link, ip)).headers['ratelimit-remaining']);
      const before = await left();
      await attempt(link, ip);
      expect(await left()).toBe(before - 2);
    });

    it('opens for forty people at once, from one wifi or from many', async () => {
      const link = await protectedLink();
      const ip = newIp();
      const together = await Promise.all(
        Array.from({ length: 40 }, (_, i) => attempt(link, i % 2 ? ip : newIp()))
      );
      expect(tally(together)).toEqual({ 200: 40 });
    });

    it('cannot be closed to the rest from one address', async () => {
      const link = await protectedLink();
      const ip = newIp();
      const together = await Promise.all(Array.from({ length: 30 }, () => attempt(link, ip, 'wrong')));
      expect(tally(together)).toEqual({ 403: 10, 429: 20 });
      expect(await attempt(link, ip)).toBe(429);
      expect(await attempt(link, newIp())).toBe(200);
    });

    it('only counts wrong passwords against the link, twenty from everywhere', async () => {
      const link = await protectedLink();
      for (let i = 0; i < 25; i++) {
        expect((await call('post', `/link/${link.shortUrl}/verify-password`, { ip: newIp(), body: {} })).status).toBe(400);
      }
      const together = await Promise.all(Array.from({ length: 25 }, () => attempt(link, newIp(), 'wrong')));
      expect(tally(together)).toEqual({ 403: 20, 429: 5 });
    });
  });
});

describe('Signing in', () => {
  const signIn = async (ip, usernameOrEmail, password = 'Wrong123!') =>
    (await call('post', '/auth/login', { ip, body: { usernameOrEmail, password } })).status;

  it('stops an address that tries many accounts', async () => {
    const ip = newIp();
    const { user, password } = await newAccount();
    const answers = [];
    for (let i = 0; i < 31; i++) answers.push(await signIn(ip, `nobody_${i}`));

    expect(tally(answers)).toEqual({ 401: 30, 429: 1 });
    expect(await signIn(ip, user.username, password)).toBe(429);
    expect(await signIn(newIp(), user.username, password)).toBe(200);
  });

  it('does not count the people who get in', async () => {
    const ip = newIp();
    const office = await Promise.all(Array.from({ length: 35 }, newAccount));
    const answers = [];
    for (const { user, password } of office) answers.push(await signIn(ip, user.username, password));
    expect(tally(answers)).toEqual({ 200: 35 });
  });

  it('stops whoever insists on one account, without using up the turn of the rest', async () => {
    const ip = newIp();
    const { user, password } = await newAccount();
    const answers = [];
    for (let i = 0; i < 40; i++) answers.push(await signIn(ip, 'someone'));

    expect(tally(answers)).toEqual({ 401: 5, 429: 35 });
    const refused = await call('post', '/auth/login', { ip, body: { usernameOrEmail: 'someone', password: 'x' } });
    expect(refused.body.code).toBe('LOGIN_LIMIT_EXCEEDED');
    expect(await signIn(ip, user.username, password)).toBe(200);
  });
});
