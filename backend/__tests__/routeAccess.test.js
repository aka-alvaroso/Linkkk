require('./setup');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { app, prisma, createTestUser } = require('./helpers');
const { listRoutes, exampleUrl } = require('./listRoutes');

// Every address that answers without a session, and why. Anything else must
// reject whoever has not signed in: adding a line here is a decision.
const PUBLIC = {
  'GET /csrf-token': 'needed before signing in',
  'GET /status': 'health check',
  'GET /r/:shortUrl': 'opening a short link',
  'GET /:shortUrl': 'opening a short link on a custom domain',
  'POST /link/:shortUrl/verify-password': 'the visitor types the password of the link',
  'GET /accesses/demo/:shortUrl': 'landing page demo, fixed list of links',
  'GET /auth/validate': 'tells the web whether there is a session',
  'POST /auth/guest': 'starts a guest session',
  'POST /auth/register': 'sign up',
  'POST /auth/login': 'sign in',
  'POST /auth/forgot-password': 'password recovery',
  'POST /auth/reset-password': 'password recovery, needs the token of the email',
  'GET /auth/oauth/google': 'sign in',
  'GET /auth/callback/google': 'sign in',
  'GET /auth/oauth/github': 'sign in',
  'GET /auth/callback/github': 'sign in',
  'GET /auth/oauth/confirm': 'without a session it only sends to sign in',
  'POST /auth/link-oauth': 'sign in, asks for the password',
  'POST /subscription/webhook': 'Stripe, checked by its signature',
  'GET /internal/check-domain': 'Caddy, only from this machine',
};

// Plain functions mounted on a path. They are not routes, so a new one has to
// be looked at by hand.
const KNOWN_MOUNTS = [
  '/subscription/webhook rawParser',
  '/subscription <anonymous>', // csrfProtection, except for the webhook
  '/subscription auth',
  '/subscription authUser',
  ...['/auth', '/link', '/user', '/tags', '/groups', '/domain'].map((path) => `${path} csrfProtection`),
];

// In the order of v2.js. Several have no name of their own.
const GLOBALS = [
  'query', 'expressInit', // Express
  'tidyHost',
  '<anonymous>', '<anonymous>', // Sentry request and tracing
  'helmetMiddleware',
  '<anonymous>', // security headers
  '<anonymous>', // ceiling for each address
  'cookieParser',
  '<anonymous>', // general rate limit
  'corsMiddleware',
  '<anonymous>', // JSON body
  'urlencodedParser',
  '<anonymous>', // content type
  '<anonymous>', // JSON depth
  'csrfTokenGenerator',
  '<anonymous>', // 404
  '<anonymous>', '<anonymous>', // error handlers
];

const { routes, mounts, globals } = listRoutes(app);
const protectedRoutes = routes.filter(({ name }) => !PUBLIC[name]);
const call = ({ method, path }) => request(app)[method.toLowerCase()](exampleUrl(path));

// A user and a guest that do exist: only the signature of their sessions is
// wrong, so nothing else can be the reason to reject them
let userId;
let guestSessionId;

const session = (claims, audience, key) =>
  jwt.sign(claims, key, { algorithm: 'HS256', issuer: 'linkkk-api', audience });
const userSession = (key) => session({ id: userId }, 'linkkk-users', key);
const guestSession = (key) => session({ guestSessionId }, 'linkkk-guests', key);
const FORGED_KEY = 'not-the-key-of-the-server';

describe('Access to every address of the API', () => {
  beforeAll(async () => {
    const name = `test_access_${Date.now()}`;
    userId = (await createTestUser(name, `${name}@example.com`)).user.id;
    guestSessionId = (await prisma.guestSession.create({ data: {} })).id;
  });

  it('would accept those sessions if the server had signed them', async () => {
    const asUser = await request(app)
      .get('/link')
      .set('Cookie', `token=${userSession(process.env.V2_AUTH_SECRET_KEY)}`);
    expect(asUser.status).toBe(200);
    const asGuest = await request(app)
      .get('/link')
      .set('Cookie', `guestToken=${guestSession(process.env.V2_GUEST_SECRET_KEY)}`);
    expect(asGuest.status).toBe(200);
  });

  it('finds the addresses of every router', () => {
    const names = routes.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining([
      'GET /status',
      'GET /link',
      'PUT /link/:shortUrl/rules/:ruleId',
      'DELETE /user',
      'POST /subscription/cancel',
      'GET /realtime/stream',
    ]));
    expect(protectedRoutes.length).toBeGreaterThan(40);
  });

  it('has no public address in the list that no longer exists', () => {
    const names = routes.map(({ name }) => name);
    expect(Object.keys(PUBLIC).filter((name) => !names.includes(name))).toEqual([]);
  });

  it('has no unknown function answering on a path', () => {
    expect(mounts.sort()).toEqual([...KNOWN_MOUNTS].sort());
  });

  // A function without a path sees every request and could answer any address,
  // listed nowhere. Changing this list means having looked at it.
  it('has no unknown function answering on every path', () => {
    expect(globals).toEqual(GLOBALS);
  });

  it.each(protectedRoutes.map((route) => [route.name, route]))(
    '%s rejects whoever has not signed in',
    async (_name, route) => {
      const anonymous = await call(route);
      expect(anonymous.status).toBe(401);
      expect(anonymous.body.code).toBe('UNAUTHORIZED');

      for (const cookie of [`token=${userSession(FORGED_KEY)}`, `guestToken=${guestSession(FORGED_KEY)}`]) {
        const forged = await call(route).set('Cookie', cookie);
        expect(forged.status).toBe(401);
      }
    }
  );

  it('GET /internal/check-domain rejects other machines', async () => {
    const res = await request(app)
      .get('/internal/check-domain?domain=example.com')
      .set('X-Forwarded-For', '203.0.113.7');
    expect(res.status).toBe(403);
  });
});

describe('listRoutes', () => {
  it('reads nested routers, several methods and trailing slashes', () => {
    const inner = express.Router();
    inner.route('/').get(() => {}).post(() => {});
    inner.all('/any', () => {});
    const outer = express.Router();
    outer.use('/inner', inner);
    const sample = express();
    sample.use('/outer', outer);
    sample.use('/function', function answer() {});

    const { routes: found, mounts: functions } = listRoutes(sample);
    expect(found.map(({ name }) => name)).toEqual([
      'GET /outer/inner',
      'POST /outer/inner',
      'ALL /outer/inner/any',
    ]);
    expect(functions).toEqual(['/function answer']);
    sample.use(function everywhere(req, res, next) { next(); });
    expect(listRoutes(sample).globals).toEqual(['query', 'expressInit', 'everywhere']);
  });

  it('fails instead of skipping a router it cannot read', () => {
    const sample = express();
    sample.use('/:tenant', express.Router());
    expect(() => listRoutes(sample)).toThrow('cannot read this mount path');
  });
});
