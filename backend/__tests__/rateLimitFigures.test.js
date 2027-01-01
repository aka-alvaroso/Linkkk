/**
 * The limits of the panel with the figures of production, seen from real
 * situations: who is never left out, and who is stopped.
 */

jest.mock('../v2/config/environment', () => require('./productionLimits').config());

const jwt = require('jsonwebtoken');
const { createTestLink, prisma } = require('./helpers');
const { repeat, tally, ORIGIN, newIp, newAccount, call, close } = require('./productionLimits');

jest.setTimeout(90000);
afterAll(close);

const DESTINATION = 'https://example.com/event';

describe('Working in the panel', () => {
  it('goes on for an hour with sixty links, each opened, edited and saved', async () => {
    const { user, token } = await newAccount();
    const link = await createTestLink(user.id, null, DESTINATION);
    const rule = await prisma.linkRule.create({
      data: { linkId: link.id, actionType: 'notify', actionSettings: {} },
    });
    const tag = await prisma.tag.create({ data: { userId: user.id, name: 'Tag' } });
    const group = await prisma.group.create({ data: { userId: user.id, name: 'Group' } });
    const at = `/link/${link.shortUrl}`;

    // What the editor asks for on each link (LinkEditor.tsx and its tabs)
    const perLink = [
      ['get', `${at}/qr`], ['get', '/tags'], ['get', '/groups'], ['get', '/domain'],
      ['get', `/accesses/link/${link.shortUrl}/stats?period=7d&tz=UTC`],
      ['get', `/accesses/link/${link.shortUrl}/stats?period=30d&tz=UTC`],
      ['get', `${at}/rules`], ['get', `${at}/qr`], ['get', `${at}/metadata`],
      ['get', `/accesses/link/${link.shortUrl}`],
      ['put', `/tags/link/${link.id}`, { tagIds: [tag.id] }], ['get', '/link'],
      ['post', `/groups/${group.id}/links/${link.id}`, {}], ['get', '/link'],
      ['put', at, { longUrl: DESTINATION }],
      ...Array(3).fill(['put', `${at}/rules/${rule.id}`, { name: 'Rule' }]),
      ['put', `${at}/qr`, { foregroundColor: '#000000' }], ['get', `${at}/qr`],
      ['put', `${at}/metadata`, { enabled: false }], ['get', '/link'],
    ];
    const ip = newIp();

    const answers = await repeat(60 * perLink.length, async (i) => {
      const [method, path, body] = perLink[i % perLink.length];
      const { status } = await call(method, path, { ip, token, body });
      return status === 200 ? 'ok' : `${method} ${path.replace(link.shortUrl, ':link')} ${status}`;
    });

    expect(tally(answers)).toEqual({ ok: 60 * perLink.length });
  });

  it('is not affected by the others in the office', async () => {
    const ip = newIp();
    const office = await Promise.all(Array.from({ length: 8 }, newAccount));

    const answers = await repeat(8 * 90, async (i) => {
      const { token } = office[i % 8];
      const paths = ['/auth/validate', '/link', '/tags'];
      return (await call('get', paths[Math.floor(i / 8) % 3], { ip, token })).status;
    });

    expect(tally(answers)).toEqual({ 200: 720 });
  });

  it('counts by account, wherever it connects from', async () => {
    const { token } = await newAccount();
    const left = async (ip, path = '/tags') =>
      Number((await call('get', path, { ip, token })).headers['ratelimit-remaining']);

    for (const path of ['/tags', '/user/none']) {
      const first = await left(newIp(), path);
      expect(await left(newIp(), path)).toBe(first - 1);
    }
  });

  it('can always be left, even after many others in the office did', async () => {
    const ip = newIp();
    const office = await Promise.all(Array.from({ length: 12 }, newAccount));
    const answers = await repeat(12, async (i) => (await call('post', '/auth/logout', { ip, token: office[i].token, body: {} })).status);
    expect(tally(answers)).toEqual({ 200: 12 });
  });

  it('lets the owner change their details and leave while someone else uses up a stolen session', async () => {
    const { user, token } = await newAccount();
    const other = newIp();
    const change = (ip) => call('put', '/user', { ip, token, body: { username: user.username } });

    const stolen = [];
    for (let i = 0; i < 11; i++) stolen.push((await change(other)).status);
    expect(stolen.pop()).toBe(429);
    expect(stolen).not.toContain(429);

    const ip = newIp();
    expect((await change(ip)).status).not.toBe(429);
    expect((await call('post', '/auth/logout', { ip: other, token, body: {} })).status).toBe(200);
  });

  describe('creating rules in batches', () => {
    const rule = (conditions = 0) => ({
      conditions: Array(conditions).fill({ field: 'is_vpn', operator: 'equals', value: true }),
      action: { type: 'notify', settings: {} },
    });
    const batch = async (link, token, ip, rules) =>
      call('post', `/link/${link.shortUrl}/rules/batch`, { ip, token, body: { rules } });

    it('has the limits of the plan', async () => {
      const { user, token } = await newAccount();
      const link = await createTestLink(user.id, null, DESTINATION);
      const ip = newIp();

      expect((await batch(link, token, ip, [rule(), rule(3)])).body.code).toBe('CONDITION_LIMIT_EXCEEDED');
      expect((await batch(link, token, ip, Array(4).fill(rule()))).body.code).toBe('RULE_LIMIT_EXCEEDED');
      expect((await batch(link, token, ip, Array(2).fill(rule(2)))).status).toBe(201);
      expect((await batch(link, token, ip, Array(2).fill(rule()))).body.code).toBe('RULE_LIMIT_EXCEEDED');
      expect(await prisma.linkRule.count({ where: { linkId: link.id } })).toBe(2);

      await prisma.user.update({ where: { id: user.id }, data: { role: 'PRO' } });
      expect((await batch(link, token, ip, Array(4).fill(rule(3)))).status).toBe(201);
    });

    it('has the limits of the plan even if they all arrive at once', async () => {
      const { user, token } = await newAccount();
      const link = await createTestLink(user.id, null, DESTINATION);
      const ip = newIp();
      const gate = { conditions: [], action: { type: 'password_gate', settings: { passwordHash: 'Right123!' } } };
      const answers = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          i % 2
            ? batch(link, token, ip, [gate])
            : call('post', `/link/${link.shortUrl}/rules`, { ip, token, body: gate }))
      );
      expect(tally(answers.map(({ status }) => status))).toEqual({ 201: 3, 403: 7 });
      expect(await prisma.linkRule.count({ where: { linkId: link.id } })).toBe(3);
    }, 30000);

    it.each([
      ['one by one', (link, token, ip) => call('post', `/link/${link.shortUrl}/rules`, { ip, token, body: rule() })],
      ['in a batch', (link, token, ip) => batch(link, token, ip, [rule()])],
    ])('waits for whoever is creating rules on the same link, %s', async (_, create) => {
      const { user, token } = await newAccount();
      const link = await createTestLink(user.id, null, DESTINATION);
      const other = await createTestLink(user.id, null, DESTINATION);
      const ip = newIp();
      let waiting;

      // Somebody else fills the link, and it is not seen until they finish
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Link" WHERE id = ${link.id} FOR NO KEY UPDATE`;
        for (let i = 0; i < 3; i++) {
          await tx.linkRule.create({ data: { linkId: link.id, actionType: 'notify', actionSettings: {} } });
        }
        waiting = create(link, token, ip);
        // Another link doesn't wait
        expect((await create(other, token, ip)).status).toBe(201);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }, { timeout: 10000 });

      expect((await waiting).body.code).toBe('RULE_LIMIT_EXCEEDED');
      expect(await prisma.linkRule.count({ where: { linkId: link.id } })).toBe(3);
    });

    it('stops at a hundred batches an hour', async () => {
      const { user, token } = await newAccount();
      const link = await createTestLink(user.id, null, DESTINATION);
      const ip = newIp();
      const answers = await repeat(102, async () => (await batch(link, token, ip, [])).status);
      expect(tally(answers)).toEqual({ 400: 100, 429: 2 });
    });
  });
});

describe('The limit for everything', () => {
  const remaining = async (options, path = '/csrf-token') =>
    Number((await call('get', path, options)).headers['ratelimit-remaining']);

  it('counts by address with a token that is not ours', async () => {
    const ip = newIp();
    const forged = jwt.sign({ id: 1 }, 'x'.repeat(64), { issuer: 'linkkk-api', audience: 'linkkk-users' });

    const first = await remaining({ ip });
    expect(await remaining({ ip, token: forged })).toBe(first - 1);
  });

  it('does not count the visits to links, with a session or without it', async () => {
    const { user, token } = await newAccount();
    const link = await createTestLink(user.id, null, DESTINATION);
    for (const visitor of [{ ip: newIp() }, { ip: newIp(), token }]) {
      const left = () => remaining(visitor, '/none/none');
      const first = await left();
      for (const [path, host] of [[`/r/${link.shortUrl}`, 'linkkk.dev'], ['/r/nothing', 'linkkk.dev'], [`/${link.shortUrl}`, 'go.figures-any.com']]) {
        expect((await call('get', path, { ...visitor, Host: host })).headers['ratelimit-policy']).toBe('30000;w=86400');
      }
      expect(await left()).toBe(first - 1);
    }
  });

  it('does not let an older session use up the one in use', async () => {
    const { user, token } = await newAccount();
    const older = jwt.sign(
      { id: user.id, iat: Math.floor(Date.now() / 1000) - 1000 },
      process.env.V2_AUTH_SECRET_KEY,
      { expiresIn: '7d', issuer: 'linkkk-api', audience: 'linkkk-users' }
    );
    const ip = newIp();

    // Not a route: only the limit for everything counts it
    const left = (session) => remaining({ ip, token: session }, '/none/none');
    const first = await left(token);
    await repeat(5, () => left(older));
    expect(await left(token)).toBe(first - 1);
  });

  describe('when someone else has used up a stolen session', () => {
    const thief = newIp();
    let owner;

    beforeAll(async () => {
      owner = await newAccount();
      const spend = async (i) =>
        (await call('get', i < 620 ? '/auth/validate' : '/none/none', { ip: thief, token: owner.token })).status;
      expect(tally(await repeat(1510, spend))[429]).toBeGreaterThan(9);
      expect((await call('get', '/none/none', { ip: newIp(), token: owner.token })).status).toBe(429);
    });

    // The browser of the owner still sends that session
    it.each([
      ['get', '/csrf-token'],
      ['post', '/auth/login', () => ({ usernameOrEmail: owner.user.email, password: owner.password })],
      ['post', '/auth/logout', () => ({})],
      ['post', '/auth/forgot-password', () => ({ email: owner.user.email })],
      ['post', '/auth/reset-password', () => ({ token: 'x', password: 'x' })],
      ['post', '/auth/register', () => ({})],
      ['post', '/auth/link-oauth', () => ({})],
      ['get', '/auth/oauth/google'],
      ['get', '/auth/callback/google'],
      ['get', '/auth/oauth/github'],
      ['get', '/auth/callback/github'],
      ['get', '/AUTH/oauth/google/'],
    ])('the owner can still use %s %s', async (...[method, path, body]) => {
      const { status } = await call(method, path, { ip: newIp(), token: owner.token, body: body?.() });
      expect(status).not.toBe(429);
    });

    it('the owner signs in and the site knows who it is', async () => {
      const ip = newIp();
      const again = await call('post', '/auth/login', {
        ip, token: owner.token, body: { usernameOrEmail: owner.user.email, password: owner.password },
      });
      expect(again.status).toBe(200);
      const fresh = jwt.sign(
        { id: owner.user.id, iat: Math.floor(Date.now() / 1000) + 1 },
        process.env.V2_AUTH_SECRET_KEY,
        { expiresIn: '7d', issuer: 'linkkk-api', audience: 'linkkk-users' }
      );
      expect((await call('get', '/auth/validate', { ip, token: fresh })).status).toBe(200);
    });

    it('guessing passwords with it stops as soon as without it', async () => {
      const tries = (token) => {
        const ip = newIp();
        return repeat(8, async () => (await call('post', '/auth/login', {
          ip, token, body: { usernameOrEmail: owner.user.email, password: 'Wrong-1!' },
        })).status);
      };
      const without = tally(await tries());
      expect(without).toEqual({ 401: 5, 429: 3 });
      expect(tally(await tries(owner.token))).toEqual(without);
    });
  });

  it('counts getting in by address, whatever the session', async () => {
    const ip = newIp();
    const first = await remaining({ ip });
    for (const { token } of [await newAccount(), await newAccount()]) await remaining({ ip, token });
    expect(await remaining({ ip })).toBe(first - 3);
  });

  it('does not count the questions browsers ask before a request', async () => {
    const ip = newIp();
    const first = await remaining({ ip });
    await repeat(5, () => call('options', '/link', { ip, 'Access-Control-Request-Method': 'GET' }));
    expect(await remaining({ ip })).toBe(first - 1);
  });

  it('counts those questions when they come from another site', async () => {
    const ip = newIp();
    const first = await remaining({ ip });
    await call('options', '/link', { ip, Origin: 'https://other.example', 'Access-Control-Request-Method': 'GET' });
    expect(await remaining({ ip })).toBe(first - 2);
  });

  it('stops someone without a session, with an answer the site can read', async () => {
    const ip = newIp();
    const answers = await repeat(3005, async () => (await call('get', '/csrf-token', { ip })).status);
    expect(tally(answers)).toEqual({ 200: 3000, 429: 5 });

    const refused = await call('get', '/csrf-token', { ip });
    expect(refused.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(refused.body.code).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('has a ceiling for the address, sessions and browser questions included', async () => {
    const ip = newIp();
    const { token } = await newAccount();
    const ask = () => call('options', '/link', { ip, 'Access-Control-Request-Method': 'GET' });
    expect(tally(await repeat(9999, async () => (await ask()).status))).toEqual({ 204: 9999 });
    expect((await call('get', '/csrf-token', { ip, token })).status).toBe(200);

    expect((await ask()).status).toBe(429);
    const refused = await call('get', '/csrf-token', { ip, token });
    expect(refused.status).toBe(429);
    expect(refused.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect((await call('get', '/csrf-token', { ip: newIp(), token })).status).toBe(200);
  });
});
