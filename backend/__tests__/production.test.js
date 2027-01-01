/**
 * What only happens in production mode: the rest of the suite runs with the
 * CSRF protection off.
 */
require('./setup');
const request = require('supertest');
const Stripe = require('stripe');
const jwt = require('jsonwebtoken');
const { app, prisma, createTestUser, createTestLink, extractCookie } = require('./helpers');
const { listRoutes, exampleUrl } = require('./listRoutes');
const { startProductionServer } = require('./productionServer');

const WEBHOOK = 'POST /subscription/webhook';
const testMode = listRoutes(app);
const changing = testMode.routes.filter(({ method }) => !['GET', 'HEAD', 'OPTIONS'].includes(method));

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

/** Addresses that change something and did not ask for the CSRF token */
const openWithoutToken = async (cookie) => {
  const open = [];
  for (const { method, path, name } of changing) {
    const req = request(server.url)[method.toLowerCase()](exampleUrl(path));
    const res = await (cookie ? req.set('Cookie', cookie) : req);
    if (res.status !== 403 || res.body.code !== 'CSRF_TOKEN_MISSING') open.push(name);
  }
  return open;
};

describe('The server of these tests', () => {
  it('does not start the scheduled jobs', () => {
    expect(server.log).toContain('Scheduled job not started: 0 3 * * *');
    expect(server.log).toContain('Scheduled job not started: */30 * * * *');
  });
});

describe('Addresses in production mode', () => {
  const names = (routes) => routes.map(({ name }) => name).sort();

  // routeAccess.test.js checks who can use each address, in test mode. An
  // address that production had on its own would escape it.
  it('are the ones of test mode, without the development shortcuts', () => {
    const expected = testMode.routes.filter(({ path }) => !path.includes('/dev/'));
    expect(names(server.api.routes)).toEqual(names(expected));
    expect(server.api.mounts.sort()).toEqual([...testMode.mounts].sort());
    expect(server.api.globals).toEqual(testMode.globals);
  });
});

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
    expect(changing.length).toBeGreaterThan(30);
    expect(await openWithoutToken(session)).toEqual([WEBHOOK]);
  }, 30000);

  // Signing in and signing up change something too
  it('asks it of whoever has not signed in', async () => {
    expect(await openWithoutToken()).toEqual([WEBHOOK]);
  }, 30000);

  it('asks it of guests', async () => {
    const { id } = await prisma.guestSession.create({ data: {} });
    const token = jwt.sign({ guestSessionId: id }, process.env.V2_GUEST_SECRET_KEY, {
      algorithm: 'HS256',
      issuer: 'linkkk-api',
      audience: 'linkkk-guests',
    });
    try {
      // The server does take this guest session
      const reading = await request(server.url).get('/link').set('Cookie', `guestToken=${token}`);
      expect(reading.status).toBe(200);
      expect(await openWithoutToken(`guestToken=${token}`)).toEqual([WEBHOOK]);
    } finally {
      await prisma.guestSession.delete({ where: { id } });
    }
  }, 30000);
});

// A request must do what its method says: a form or a link of another site
// can send GET and POST, and must not turn them into something else
describe('Method override', () => {
  const HEADERS = ['X-HTTP-Method', 'X-HTTP-Method-Override', 'X-Method-Override'];
  let owner;
  let link;

  beforeAll(async () => {
    const name = `test_override_${Date.now()}`;
    owner = await createTestUser(name, `${name}@example.com`);
  });

  // One each, so that a link lost in one case does not fail the next ones
  beforeEach(async () => {
    link = await createTestLink(owner.user.id);
  });

  afterAll(() => prisma.user.delete({ where: { id: owner.user.id } }));

  const send = (method, verb, how) => {
    const query = how === '_method in the address' ? `?_method=${verb}` : '';
    const req = request(server.url)
      [method](`/link/${link.shortUrl}${query}`)
      .set('Cookie', [`token=${owner.token}`, `csrfToken=${csrfToken}`])
      .set('X-CSRF-Token', csrfToken);
    if (HEADERS.includes(how)) req.set(how, verb);
    if (how === '_method in the body') return req.send({ _method: verb });
    return req;
  };

  it.each([...HEADERS, '_method in the address', '_method in the body'])(
    'is not accepted through %s',
    async (how) => {
      // There is nothing at POST /link/:shortUrl
      expect((await send('post', 'DELETE', how)).status).toBe(404);
      expect((await send('post', 'PUT', how)).status).toBe(404);
      if (how !== '_method in the body') {
        expect((await send('get', 'DELETE', how)).status).toBe(200);
      }
      expect(await prisma.link.findUnique({ where: { id: link.id } })).toEqual(link);
    }
  );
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
