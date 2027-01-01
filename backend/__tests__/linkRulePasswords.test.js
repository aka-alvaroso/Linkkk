require('./setup');
const request = require('supertest');
const bcryptjs = require('bcryptjs');
const { app, prisma, createTestUser, createTestLink } = require('./helpers');

const gate = (passwordHash, extra = {}) => ({ type: 'password_gate', settings: { passwordHash, ...extra } });
const redirect = { type: 'redirect', settings: { url: 'https://example.com/other' } };

let token;
let link;

const api = (method, path = '') =>
  request(app)[method](`/link/${link.shortUrl}/rules${path}`).set('Cookie', `token=${token}`);
const open = (password) => request(app).post(`/link/${link.shortUrl}/verify-password`).send({ password });
const stored = (id) => prisma.linkRule.findUnique({ where: { id } });
const insert = (data) =>
  prisma.linkRule.create({ data: { linkId: link.id, actionType: 'password_gate', ...data } });

beforeEach(async () => {
  const name = `gate_${Math.random().toString(36).slice(2, 10)}`;
  const created = await createTestUser(name, `${name}@example.com`);
  await prisma.user.update({ where: { id: created.user.id }, data: { role: 'PRO' } });
  token = created.token;
  link = await createTestLink(created.user.id);
});

describe('creating a rule with a password', () => {
  it('hashes the password of both branches and opens the link', async () => {
    const res = await api('post').send({ conditions: [], action: gate('first'), elseAction: gate('second') });
    expect(res.status).toBe(201);
    const rule = await stored(res.body.data.id);
    expect(await bcryptjs.compare('first', rule.actionSettings.passwordHash)).toBe(true);
    expect(await bcryptjs.compare('second', rule.elseActionSettings.passwordHash)).toBe(true);
    expect((await open('first')).status).toBe(200);
    expect((await open('nope')).status).toBe(403);
  });

  it('accepts a normal password that happens to start with $2', async () => {
    const res = await api('post').send({ conditions: [], action: gate('$2 coffee') });
    expect(res.status).toBe(201);
    expect((await open('$2 coffee')).status).toBe(200);
  });

  it.each(['action', 'elseAction'])('rejects an already hashed value in %s', async (field) => {
    const hash = await bcryptjs.hash('x', 4);
    const res = await api('post').send({ conditions: [], action: redirect, [field]: gate(hash) });
    expect(res.status).toBe(400);
    expect(await prisma.linkRule.count({ where: { linkId: link.id } })).toBe(0);
  });

  it('rejects a password over 128 characters', async () => {
    expect((await api('post').send({ conditions: [], action: gate('a'.repeat(129)) })).status).toBe(400);
    expect((await api('post').send({ conditions: [], action: gate('a'.repeat(128)) })).status).toBe(201);
    expect((await open('a'.repeat(128))).status).toBe(200);
  });
});

describe('editing a rule with a password', () => {
  // The web form sends back the stored value when the password was not touched
  it.each([10, 12])('keeps the stored password when it comes back unchanged (cost %i)', async (cost) => {
    const hash = await bcryptjs.hash('secret', cost);
    const rule = await insert({ actionSettings: { passwordHash: hash, hint: 'old' } });
    const res = await api('put', `/${rule.id}`).send({ enabled: true, action: gate(hash, { hint: 'new' }) });
    expect(res.status).toBe(200);
    const after = await stored(rule.id);
    expect(after.actionSettings).toEqual({ passwordHash: hash, hint: 'new' });
    expect((await open('secret')).status).toBe(200);
  });

  it('keeps the stored password when it moves to the other branch', async () => {
    const hash = await bcryptjs.hash('secret', 12);
    const rule = await insert({ actionSettings: { passwordHash: hash } });
    const res = await api('put', `/${rule.id}`).send({ action: redirect, elseAction: gate(hash) });
    expect(res.status).toBe(200);
    expect((await stored(rule.id)).elseActionSettings.passwordHash).toBe(hash);
  });

  it('does not touch the password when the edit does not include it', async () => {
    const hash = await bcryptjs.hash('secret', 12);
    const rule = await insert({ actionSettings: { passwordHash: hash } });
    expect((await api('put', `/${rule.id}`).send({ name: 'renamed' })).status).toBe(200);
    expect((await stored(rule.id)).actionSettings.passwordHash).toBe(hash);
  });

  it('hashes a new password', async () => {
    const rule = await insert({ actionSettings: { passwordHash: await bcryptjs.hash('secret', 12) } });
    expect((await api('put', `/${rule.id}`).send({ action: gate('changed') })).status).toBe(200);
    expect((await open('changed')).status).toBe(200);
    expect((await open('secret')).status).toBe(403);
  });

  it.each(['action', 'elseAction'])('rejects a hash that is not the one of this rule in %s', async (field) => {
    const hash = await bcryptjs.hash('secret', 12);
    const rule = await insert({ actionSettings: { passwordHash: hash } });
    await insert({ actionSettings: { passwordHash: await bcryptjs.hash('neighbour', 12) } });
    const res = await api('put', `/${rule.id}`).send({ name: 'x', [field]: gate(await bcryptjs.hash('y', 12)) });
    expect(res.status).toBe(400);
    const after = await stored(rule.id);
    expect(after.actionSettings.passwordHash).toBe(hash);
    expect(after.name).toBeNull();
  });

  it('asks for the password again when the stored hash was not made by the server', async () => {
    const hash = await bcryptjs.hash('secret', 4);
    const rule = await insert({ actionSettings: { passwordHash: hash } });
    expect((await api('put', `/${rule.id}`).send({ action: gate(hash) })).status).toBe(400);
    expect((await api('put', `/${rule.id}`).send({ action: gate('again') })).status).toBe(200);
    expect((await open('again')).status).toBe(200);
  });

  it('hashes a password that was stored as plain text the next time the rule is saved', async () => {
    const rule = await insert({ actionSettings: { passwordHash: 'plain' } });
    expect((await open('plain')).status).toBe(403);
    expect((await api('put', `/${rule.id}`).send({ action: gate('plain') })).status).toBe(200);
    expect((await stored(rule.id)).actionSettings.passwordHash).not.toBe('plain');
    expect((await open('plain')).status).toBe(200);
  });
});

describe('creating several rules at once', () => {
  it('hashes every password', async () => {
    const res = await api('post', '/batch').send({
      rules: [
        { conditions: [], priority: 0, action: gate('one'), elseAction: gate('two') },
        { conditions: [], priority: 1, action: redirect },
      ],
    });
    expect(res.status).toBe(201);
    const rule = await stored(res.body.data[0].id);
    expect(await bcryptjs.compare('one', rule.actionSettings.passwordHash)).toBe(true);
    expect(await bcryptjs.compare('two', rule.elseActionSettings.passwordHash)).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/"(one|two)"/);
    expect((await open('one')).status).toBe(200);
  });

  it('creates nothing when one of the rules carries an already hashed value', async () => {
    const res = await api('post', '/batch').send({
      rules: [
        { conditions: [], action: redirect },
        { conditions: [], action: redirect, elseAction: gate(await bcryptjs.hash('x', 4)) },
      ],
    });
    expect(res.status).toBe(400);
    expect(await prisma.linkRule.count({ where: { linkId: link.id } })).toBe(0);
  });

  it('limits how many passwords one request can hash', async () => {
    const rules = [1, 2, 3].map((n) => ({ conditions: [], action: gate(`a${n}`), elseAction: gate(`b${n}`) }));
    expect((await api('post', '/batch').send({ rules })).status).toBe(400);
  });
});

describe('opening a link with a password', () => {
  it('answers at once, with the usual refusal, when the stored hash is not one of ours', async () => {
    const fake = `$2b$31$${'a'.repeat(53)}`;
    await insert({ actionSettings: { passwordHash: fake } });
    const start = Date.now();
    const res = await open('anything');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ACCESS_DENIED');
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it('refuses a huge password without failing', async () => {
    await insert({ actionSettings: { passwordHash: await bcryptjs.hash('secret', 10) } });
    expect((await open('a'.repeat(250000))).status).toBe(403);
    expect((await open('a'.repeat(500000))).status).toBe(413);
  });
});
