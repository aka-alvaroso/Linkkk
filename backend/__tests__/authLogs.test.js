/**
 * What signing in and recovering the password leave in the logs: enough to
 * follow an account by its number, never the address, email or username.
 */

jest.mock('../v2/services/emailService', () => ({
  ...jest.requireActual('../v2/services/emailService'),
  sendPasswordResetEmail: jest.fn(),
}));

jest.mock('../v2/services/googleOAuth');
jest.mock('../v2/services/githubOAuth');
const mockSubscriptions = {};
jest.mock('stripe', () => function MockStripe() {
  return { subscriptions: mockSubscriptions };
});

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { app, createTestUser, prisma } = require('./helpers');
const { throughCloudflare } = require('./throughCloudflare');
const config = require('../v2/config/environment');
const services = {
  google: require('../v2/services/googleOAuth'),
  github: require('../v2/services/githubOAuth'),
};
const { syncExpiredSubscriptions } = require('../v2/jobs/syncSubscriptions');
const logger = require('../v2/utils/logger');
const { sanitizeIp } = require('../v2/utils/logSanitizer');

const VISITOR = '203.0.113.7';

describe('Logs of the account', () => {
  let person;
  let banned;
  let logged;

  beforeAll(async () => {
    person = await createTestUser('test_log_person', 'log_person@test.com');
    banned = await createTestUser('test_log_banned', 'log_banned@test.com');
    await prisma.user.update({ where: { id: banned.user.id }, data: { blockedAt: new Date() } });
  });

  beforeEach(() => {
    logged = [];
    for (const level of ['info', 'warn', 'error']) {
      jest.spyOn(logger, level).mockImplementation((message, meta) => logged.push({ message, ...meta }));
    }
  });

  const post = (path, body) =>
    request(app).post(`/auth/${path}`).set(throughCloudflare(VISITOR)).send(body);

  const entry = async (message) => {
    // Some are written after the answer
    for (let i = 0; i < 100 && !logged.some((log) => log.message === message); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return logged.find((log) => log.message === message);
  };

  const resetToken = async (userId) => {
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.passwordResetToken.create({
      data: {
        userId,
        tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    return token;
  };

  it.each([
    ['User logged in successfully', () => person, (who) =>
      post('login', { usernameOrEmail: who.user.email, password: who.password })],
    ['Login attempt on blocked account', () => banned, (who) =>
      post('login', { usernameOrEmail: who.user.email, password: who.password })],
    ['Password reset requested', () => person, (who) => post('forgot-password', { email: who.user.email })],
    ['Password reset requested for blocked account', () => banned, (who) =>
      post('forgot-password', { email: who.user.email })],
    ['Password reset completed', () => person, async (who) =>
      post('reset-password', { token: await resetToken(who.user.id), password: 'Another123!' })],
  ])('%s', async (message, whose, act) => {
    const who = whose();
    await act(who);

    const log = await entry(message);
    expect(log).toMatchObject({ userId: who.user.id, ip: sanitizeIp(VISITOR) });

    expectNothingPersonal(who.user.email, who.user.username);
  });

  const expectNothingPersonal = (...personal) => {
    const everything = JSON.stringify(logged);
    for (const value of [VISITOR, ...personal]) expect(everything).not.toContain(value);
  };

  it('User registered successfully', async () => {
    await post('register', { username: 'test_log_new', email: 'log_new@test.com', password: 'Another123!' });
    expect(await entry('User registered successfully')).toMatchObject({ userId: expect.any(Number) });
    expectNothingPersonal('log_new@test.com', 'test_log_new');
  });

  describe.each([['google', 'Google'], ['github', 'GitHub']])('with %s', (provider, name) => {
    // The OAuth sign-ins create accounts named after the provider's data, not test_*,
    // so the global cleanup misses them. Remove them before and after, even if a test fails.
    const removeOAuthAccounts = () =>
      prisma.user.deleteMany({
        where: {
          OR: [
            { oauthProvider: provider, oauthId: { in: [`log_${provider}`, `log_${provider}_2`] } },
            { email: { in: [`log_${provider}@test.com`, `log_${provider}_2@test.com`] } },
          ],
        },
      });
    beforeAll(removeOAuthAccounts);
    afterAll(removeOAuthAccounts);

    const signIn = (account) => {
      services[provider].exchangeCodeForToken.mockResolvedValue({ access_token: 'x' });
      services[provider].getUserInfo.mockResolvedValue({ name: 'log_someone', login: 'log_someone', ...account });
      return request(app)
        .get(`/auth/callback/${provider}?code=x&state=same`)
        .set({ ...throughCloudflare(VISITOR), Cookie: 'oauth_state=same' });
    };

    it('leaves nothing personal when registering, signing in or linking', async () => {
      const account = { id: `log_${provider}`, email: `log_${provider}@test.com` };
      await signIn(account);
      expect(await entry(`User registered via ${name} OAuth`)).toMatchObject({ userId: expect.any(Number) });
      await signIn(account);
      expect(await entry(`User logged in via ${name} OAuth`)).toMatchObject({ userId: expect.any(Number) });

      const other = await createTestUser(`test_log_${provider}_link`, `log_${provider}_link@test.com`);
      const linking = await signIn({ id: `log_${provider}_2`, email: other.user.email });
      expect(await entry('OAuth account linking required')).toMatchObject({ existingUserId: other.user.id });
      const cookie = linking.headers['set-cookie'].find((c) => c.startsWith('oauth_link_token=')).split(';')[0];
      await post('link-oauth', { password: other.password }).set('Cookie', cookie);
      expect(await entry('OAuth account linked successfully')).toMatchObject({ userId: other.user.id, provider });

      const { username } = await prisma.user.findFirst({ where: { oauthId: account.id } });
      expectNothingPersonal(account.email, other.user.email, other.user.username, username);
    });
  });

  it('OAuth linking: user not found', async () => {
    const token = jwt.sign(
      { type: 'oauth_link', provider: 'google', oauthId: 'x', email: 'log_gone@test.com' },
      config.security.jwt.authSecret
    );
    await post('link-oauth', { password: 'Another123!' }).set('Cookie', `oauth_link_token=${token}`);
    expect(await entry('OAuth linking: user not found')).toBeDefined();
    expectNothingPersonal('log_gone@test.com');
  });

  it('[SYNC] Executing downgrade for user', async () => {
    const { secretKey } = config.stripe;
    config.stripe.secretKey = 'sk_test_dummy';
    mockSubscriptions.retrieve = async () => ({ status: 'canceled', current_period_end: 1, items: { data: [] } });
    await prisma.user.update({
      where: { id: person.user.id },
      data: {
        role: 'PRO',
        subscription: {
          create: { status: 'ACTIVE', stripeSubscriptionId: 'sub_log', currentPeriodEnd: new Date(0) },
        },
      },
    });
    await syncExpiredSubscriptions();
    config.stripe.secretKey = secretKey;
    expect(await entry('[SYNC] Executing downgrade for user')).toMatchObject({ userId: person.user.id });
    expectNothingPersonal(person.user.email, person.user.username);
  });
});
