/**
 * What only happens in production mode: the rest of the suite runs with the
 * CSRF protection off.
 */
require('./setup');
const request = require('supertest');
const Stripe = require('stripe');
const { app, prisma, createTestUser, extractCookie } = require('./helpers');
const { listRoutes, exampleUrl } = require('./listRoutes');
const { startProductionServer } = require('./productionServer');

const WEBHOOK = 'POST /subscription/webhook';
const changing = listRoutes(app).routes.filter(({ method }) => !['GET', 'HEAD', 'OPTIONS'].includes(method));

let server;
let session;
let userId;
let csrfToken;
let csrfCookie;

beforeAll(async () => {
  server = await startProductionServer();
  const name = `production_${Date.now()}`;
  const { user, token } = await createTestUser(name, `${name}@example.com`);
  userId = user.id;
  session = `token=${token}`;
  const res = await request(server.url).get('/csrf-token');
  csrfToken = res.body.csrfToken;
  csrfCookie = res.headers['set-cookie'].find((cookie) => cookie.startsWith('csrfToken='));
}, 30000);

afterAll(async () => {
  await server?.stop();
  if (userId) await prisma.user.delete({ where: { id: userId } });
});

const createLink = () => request(server.url).post('/link').send({ longUrl: 'https://example.com' });
const savedLinks = () => prisma.link.count({ where: { userId } });
const cookies = () => [session, `csrfToken=${csrfToken}`];

describe('CSRF in production mode', () => {
  it('gives the token in a cookie only sent by our own site over HTTPS', () => {
    expect(csrfToken).toMatch(/^[a-f0-9]{64}$/);
    expect(extractCookie([csrfCookie], 'csrfToken')).toBe(csrfToken);
    expect(csrfCookie).toContain('HttpOnly');
    expect(csrfCookie).toContain('Secure');
    expect(csrfCookie).toContain('SameSite=Strict');
  });

  it('rejects a signed-in request without the token', async () => {
    const res = await createLink().set('Cookie', session);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_TOKEN_MISSING');
    expect(await savedLinks()).toBe(0);
  });

  it('rejects it when only the cookie arrives, as from another site', async () => {
    const res = await createLink().set('Cookie', cookies());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_TOKEN_MISSING');
    expect(await savedLinks()).toBe(0);
  });

  it.each([
    ['of the same length', () => 'f'.repeat(64)],
    ['of another length', () => 'wrong'],
  ])('rejects a wrong token %s', async (_case, wrong) => {
    const res = await createLink().set('Cookie', cookies()).set('X-CSRF-Token', wrong());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_TOKEN_INVALID');
    expect(await savedLinks()).toBe(0);
  });

  it('accepts the right token', async () => {
    const res = await createLink().set('Cookie', cookies()).set('X-CSRF-Token', csrfToken);
    expect(res.status).toBe(201);
    expect(await savedLinks()).toBe(1);
  });

  it('lets reading through without the token', async () => {
    const res = await request(server.url).get('/link').set('Cookie', session);
    expect(res.status).toBe(200);
  });

  it('asks for the token in every address that changes something', async () => {
    const open = [];
    for (const { method, path, name } of changing) {
      const res = await request(server.url)
        [method.toLowerCase()](exampleUrl(path))
        .set('Cookie', session);
      if (res.status !== 403 || res.body.code !== 'CSRF_TOKEN_MISSING') open.push(name);
    }
    expect(changing.length).toBeGreaterThan(30);
    expect(open).toEqual([WEBHOOK]);
  }, 30000);
});

describe('Stripe webhook in production mode', () => {
  const body = JSON.stringify({
    id: `evt_production_${Date.now()}`,
    object: 'event',
    type: 'customer.created',
    data: { object: {} },
  });
  const send = (secret) =>
    request(server.url)
      .post('/subscription/webhook')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', Stripe.webhooks.generateTestHeaderString({ payload: body, secret }))
      .send(body);

  afterAll(() => prisma.stripeEvent.deleteMany({ where: { stripeEventId: JSON.parse(body).id } }));

  it('needs the signature instead of the CSRF token', async () => {
    expect((await send('whsec_someone_else')).status).toBe(400);
    expect((await send(server.env.STRIPE_WEBHOOK_SECRET)).status).toBe(200);
  });
});

describe('Development shortcuts in production mode', () => {
  const shortcuts = changing.filter(({ path }) => path.includes('/dev/'));

  it('does not offer them, not even to a signed-in person', async () => {
    expect(shortcuts.map(({ name }) => name)).toContain('POST /subscription/dev/simulate-upgrade');
    for (const { path } of shortcuts) {
      const res = await request(server.url)
        .post(path)
        .set('Cookie', cookies())
        .set('X-CSRF-Token', csrfToken);
      expect(res.status).toBe(404);
    }
    expect((await prisma.user.findUnique({ where: { id: userId } })).role).toBe('STANDARD');
  });
});
