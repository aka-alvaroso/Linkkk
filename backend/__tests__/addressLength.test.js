/**
 * How long the texts of a link can be: what is saved, and what a visit does with
 * the ones that were saved before there was a maximum.
 */

const { inspect } = require('util');
const bcryptjs = require('bcryptjs');
const request = require('supertest');
const { app, createTestUser, createTestLink, prisma } = require('./helpers');

const DESTINATION = 'https://example.com/offer';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';
const MAX = 2048;
const long = (length, start = 'https://other.example/') => start + 'a'.repeat(length - start.length);
const HUGE = long(900 * 1024);

let owner;
let token;
beforeAll(async () => {
  ({ user: owner, token } = await createTestUser('test_length', 'length@test.com'));
  await prisma.user.update({ where: { id: owner.id }, data: { role: 'PRO' } });
});

const send = (method, path, body) => request(app)[method](path).set('Cookie', `token=${token}`).send(body);
const visit = async (link) =>
  (await request(app).get(`/r/${link.shortUrl}`).set('User-Agent', BROWSER_UA)).headers.location;
const linkWith = async (rules, data = {}) => {
  const link = await createTestLink(owner.id, null, DESTINATION);
  return prisma.link.update({
    where: { id: link.id },
    data: { ...data, rules: { create: rules } },
    include: { rules: true },
  });
};
const redirect = (url) => ({ type: 'redirect', settings: { url } });
const issues = ({ status, body }) => [status, body.code, [...new Set((body.validation || []).map(({ field }) => field))]];

describe('Saving a rule', () => {
  let link;
  beforeEach(async () => { link = await createTestLink(owner.id, null, DESTINATION); });
  const create = (rule) => send('post', `/link/${link.shortUrl}/rules`, { conditions: [], ...rule });

  it('takes addresses as long as the ones of a link', async () => {
    expect((await create({ action: redirect(long(MAX)) })).status).toBe(201);
    expect((await create({ action: { type: 'notify', settings: { webhookUrl: long(MAX) } } })).status).toBe(201);
  });

  it.each([
    ['the address', { action: redirect(long(MAX + 1)) }, 'action.settings.url'],
    ['the other address', { action: redirect('{{longUrl}}'), elseAction: redirect(long(MAX + 1)) }, 'elseAction.settings.url'],
    ['the webhook', { action: { type: 'notify', settings: { webhookUrl: long(MAX + 1) } } }, 'action.settings.webhookUrl'],
    ['the countries', { action: redirect('{{longUrl}}'), conditions: [{ field: 'country', operator: 'in', value: Array(251).fill('ES') }] }, 'conditions.0.value'],
    ['the date', { action: redirect('{{longUrl}}'), conditions: [{ field: 'date', operator: 'after', value: `2026-01-01 (${'a'.repeat(100)})` }] }, 'conditions.0.value'],
  ])('rejects %s when it is too long: created, in a batch and edited', async (_name, rule, field) => {
    expect(issues(await create(rule))).toEqual([400, 'INVALID_DATA', [field]]);
    const batch = await send('post', `/link/${link.shortUrl}/rules/batch`, { rules: [{ conditions: [], ...rule }] });
    expect(issues(batch)).toEqual([400, 'INVALID_DATA', [`rules.0.${field}`]]);

    const { body } = await create({ action: redirect('{{longUrl}}') });
    expect(issues(await send('put', `/link/${link.shortUrl}/rules/${body.data.id}`, rule))).toEqual([400, 'INVALID_DATA', [field]]);
  });

  it('takes the 250 countries there are', async () => {
    const value = Array(250).fill('ES');
    expect((await create({ action: redirect('{{longUrl}}'), conditions: [{ field: 'country', operator: 'in', value }] })).status).toBe(201);
  });
});

describe('The rest of what a visit loads', () => {
  const EMAIL = `${'a'.repeat(250)}@test.com`;

  it('the email of an account', async () => {
    const edited = await send('put', '/user', { email: EMAIL, currentPassword: 'Test123!' });
    expect(issues(edited)).toEqual([400, 'INVALID_DATA', ['email']]);
    const registered = await request(app).post('/auth/register').send({ username: 'test_length2', email: EMAIL, password: 'Test123!' });
    expect(registered.status).toBe(400);
  });

  it('the domain', async () => {
    const res = await send('post', '/domain', { domain: `${'a.'.repeat(130)}example.com` });
    expect(res.status).toBe(400);
  });
});

describe('The whole request', () => {
  it('has a maximum, and says so', async () => {
    const res = await send('post', '/link', { longUrl: DESTINATION, more: 'a'.repeat(257 * 1024) });
    expect([res.status, res.body.code]).toEqual([413, 'REQUEST_TOO_LARGE']);
  });

  it('leaves room for a rule with all its conditions full', async () => {
    const link = await createTestLink(owner.id, null, DESTINATION);
    const condition = { field: 'query_param', operator: 'in', value: { key: 'a', value: Array(50).fill('a'.repeat(100)) } };
    const res = await send('post', `/link/${link.shortUrl}/rules`, { conditions: Array(10).fill(condition), action: redirect(long(MAX)) });
    expect(res.status).toBe(201);
  });
});

describe('All the rules of a link', () => {
  const words = (count) => ({ field: 'query_param', operator: 'in', value: { key: 'a', value: Array(count).fill('a'.repeat(500)) } });
  const big = { conditions: [words(25), words(25)], action: redirect('{{longUrl}}') }; // 25 KB
  const small = { conditions: [], action: redirect('{{longUrl}}') };
  const count = (link) => prisma.linkRule.count({ where: { linkId: link.id } });
  let link;
  beforeEach(async () => { link = await createTestLink(owner.id, null, DESTINATION); });
  const path = () => `/link/${link.shortUrl}/rules`;

  it('have a maximum together, one by one and in a batch', async () => {
    for (let i = 0; i < 2; i++) expect((await send('post', path(), big)).status).toBe(201);
    const refused = await send('post', path(), big);
    expect([refused.status, refused.body.code]).toEqual([400, 'RULES_TOO_LARGE']);
    expect((await send('post', `${path()}/batch`, { rules: [small, big] })).body.code).toBe('RULES_TOO_LARGE');
    expect(await count(link)).toBe(2);
    expect((await send('post', path(), small)).status).toBe(201);
  });

  it('cannot pass it by editing, and nothing is changed', async () => {
    for (let i = 0; i < 2; i++) await send('post', path(), big);
    const { body } = await send('post', path(), small);
    const refused = await send('put', `${path()}/${body.data.id}`, { ...big, name: 'Bigger' });
    expect(refused.body.code).toBe('RULES_TOO_LARGE');
    const rule = await prisma.linkRule.findUnique({ where: { id: body.data.id }, include: { conditions: true } });
    expect(rule).toMatchObject({ name: null, conditions: [] });
  });

  it('that already passed it can be edited as long as they do not grow', async () => {
    const row = { actionType: 'redirect', actionSettings: { url: '{{longUrl}}' }, conditions: { create: [words(50), words(50), words(50)] } };
    const old = await linkWith([row, row]);
    const rulePath = `/link/${old.shortUrl}/rules/${old.rules[0].id}`;
    expect((await send('put', rulePath, { name: '', priority: 3 })).status).toBe(200);
    expect((await send('put', rulePath, { conditions: [words(50), words(40)] })).status).toBe(200);
    expect((await send('put', rulePath, { conditions: [words(50), words(50), words(50)] })).body.code).toBe('RULES_TOO_LARGE');
  });

  it('has room for more than a hundred ordinary ones', async () => {
    const ordinary = {
      conditions: [{ field: 'country', operator: 'in', value: ['ES', 'FR'] }],
      action: redirect('https://other.example/offer?utm_source=newsletter'),
    };
    for (let i = 0; i < 8; i++) expect((await send('post', `${path()}/batch`, { rules: Array(20).fill(ordinary) })).status).toBe(201);
    expect(await count(link)).toBe(160);
  }, 30000);
});

describe('A rule saved before there was a maximum', () => {
  const old = (settings, data = {}) => ({ actionType: 'redirect', actionSettings: settings, ...data });
  const limit = {
    priority: 9, actionType: 'block_access', actionSettings: { reason: 'Limit' },
    conditions: { create: [{ field: 'access_count', operator: 'greater_than', value: 100 }] },
  };

  it('does not stop the visit, which goes to the main address', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await visit(await linkWith([old({ url: HUGE })]))).toBe(DESTINATION);
    expect(await visit(await linkWith([old({ url: HUGE }), limit]))).toContain('/blocked?');
  });

  it('works as before when it only passes the maximum for saving', async () => {
    const url = long(4000);
    expect(await visit(await linkWith([old({ url })]))).toBe(url);
  });

  it('is not sent anything when it is the address of a webhook', async () => {
    const fetched = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
    const written = [];
    for (const level of ['log', 'warn', 'error']) jest.spyOn(console, level).mockImplementation((...args) => written.push(inspect(args, { maxStringLength: null })));
    expect(await visit(await linkWith([{ actionType: 'notify', actionSettings: { webhookUrl: HUGE } }]))).toBe(DESTINATION);
    expect(fetched.mock.calls.filter(([url]) => String(url).startsWith('https://other.example'))).toEqual([]);
    expect(Math.max(0, ...written.map((text) => text.length))).toBeLessThan(5000);
  });

  it('can be renamed, turned off, corrected and deleted', async () => {
    const link = await linkWith([old({ url: HUGE })]);
    const path = `/link/${link.shortUrl}/rules/${link.rules[0].id}`;
    expect((await send('put', path, { name: 'Old', enabled: false })).status).toBe(200);
    expect((await send('put', path, { action: redirect('https://other.example/'), enabled: true })).status).toBe(200);
    expect(await visit(link)).toBe('https://other.example/');

    const another = await linkWith([old({ url: HUGE })]);
    expect((await send('delete', `/link/${another.shortUrl}/rules/${another.rules[0].id}`)).status).toBe(200);
  });
});

describe('The notification of a visit', () => {
  const HOOK = 'https://hooks.example.com/length';
  const notify = { priority: 1, actionType: 'notify', actionSettings: { webhookUrl: HOOK } };
  const ipOf = async (rules, act) => {
    const fetched = jest.spyOn(global, 'fetch').mockClear().mockResolvedValue({ ok: true });
    await act(await linkWith(rules));
    const call = fetched.mock.calls.find(([url]) => url === HOOK);
    return JSON.parse(call[1].body).context.ip;
  };
  const from = (ip) => (link) => request(app).get(`/r/${link.shortUrl}`).set({ 'User-Agent': BROWSER_UA, 'X-Forwarded-For': ip });
  const block = { priority: 2, actionType: 'block_access', actionSettings: { reason: 'No' } };

  it('has the whole address of a visit that gets in', async () => {
    expect(await ipOf([notify], from('203.0.113.77'))).toBe('203.0.113.77');
  });

  it('has it cut when the visit is stopped after the password', async () => {
    const gate = { priority: 2, actionType: 'password_gate', actionSettings: { passwordHash: await bcryptjs.hash('Right123!', 10) } };
    // Stopped by the rule that comes after the password, which is also who notifies
    const ip = await ipOf([gate, { ...notify, priority: 3 }, { ...block, priority: 4 }], (link) =>
      request(app).post(`/link/${link.shortUrl}/verify-password`).set('X-Forwarded-For', '203.0.113.77').send({ password: 'Right123!' }));
    expect(ip).toBe('203.0.113.0');
  });

  it('has it cut when a rule stops the visit', async () => {
    expect(await ipOf([notify, block], from('203.0.113.77'))).toBe('203.0.113.0');
    expect(await ipOf([notify, block], from('2001:db8:1:2:3:4:5:6'))).toBe('2001:db8:1::');
    expect(await ipOf([notify, block], from('2001:db8::1'))).toBe('2001:db8:0::');
  });
});
