/**
 * The limits of visits and of signing in with the figures of production.
 */

jest.mock('../v2/config/environment', () => require('./productionLimits').config());

const bcryptjs = require('bcryptjs');
const request = require('supertest');
const { app, createTestLink, prisma } = require('./helpers');
const { throughCloudflare } = require('./throughCloudflare');
const { repeat, tally, ORIGIN, newIp, newAccount, call } = require('./productionLimits');

jest.setTimeout(90000);

const DESTINATION = 'https://example.com/event';
const BROWSER_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1';

const visit = (link, ip, host = 'linkkk.dev') =>
  request(app)
    .get(host === 'linkkk.dev' ? `/r/${link.shortUrl}?src=qr` : `/${link.shortUrl}?src=qr`)
    .set({ ...throughCloudflare(ip, { host }), 'User-Agent': BROWSER_UA });

describe('Visits to links', () => {
  const landed = (response) => {
    const url = response.headers.location || String(response.status);
    return url.startsWith(DESTINATION) ? 'destination' : url.replace(/\?.*/, '');
  };

  it.each([
    ['our domain', 'linkkk.dev'],
    ['a custom domain', 'go.figures-event.com'],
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

  it('also has a limit for the whole hour', async () => {
    const { user } = await newAccount();
    const response = await visit(await createTestLink(user.id, null, DESTINATION), newIp());
    expect(landed(response)).toBe('destination');
    expect(response.headers['ratelimit-policy']).toBe('6000;w=3600');
  });

  it('lets a room type a shared password, mistakes included', async () => {
    const { user } = await newAccount();
    const link = await createTestLink(user.id, null, DESTINATION);
    await prisma.linkRule.create({
      data: {
        linkId: link.id,
        actionType: 'password_gate',
        actionSettings: { passwordHash: await bcryptjs.hash('Right123!', 10) },
      },
    });
    const ip = newIp();
    const attempt = async (password) =>
      (await call('post', `/link/${link.shortUrl}/verify-password`, { ip, body: { password } })).status;

    for (let i = 0; i < 9; i++) expect(await attempt('wrong')).toBe(403);
    expect(await attempt('Right123!')).toBe(200);
    expect(await attempt('wrong')).toBe(403);
    expect(await attempt('wrong')).toBe(429);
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
    expect(await signIn(ip, user.username, password)).toBe(200);
  });
});
