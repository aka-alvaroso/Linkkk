/**
 * What signing in and recovering the password leave in the logs: enough to
 * follow an account by its number, never the address, email or username.
 */

jest.mock('../v2/services/emailService', () => ({
  ...jest.requireActual('../v2/services/emailService'),
  sendPasswordResetEmail: jest.fn(),
}));

const crypto = require('crypto');
const request = require('supertest');
const { app, createTestUser, prisma } = require('./helpers');
const { throughCloudflare } = require('./throughCloudflare');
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

    const everything = JSON.stringify(logged);
    for (const personal of [VISITOR, who.user.email, who.user.username]) {
      expect(everything).not.toContain(personal);
    }
  });
});
