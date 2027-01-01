/**
 * Changing the email, setting the password and deleting the account ask who is
 * doing it: the password, or the Google or GitHub of the account if it has none.
 */

jest.mock('../v2/services/emailService', () => ({
  ...jest.requireActual('../v2/services/emailService'),
  sendPasswordResetEmail: jest.fn(),
  sendEmailChangedNotice: jest.fn(),
  sendPasswordChangedNotice: jest.fn(),
}));
jest.mock('../v2/services/googleOAuth');
jest.mock('../v2/services/githubOAuth');
const mockCancel = jest.fn();
jest.mock('../v2/services/stripe', () => ({
  ...jest.requireActual('../v2/services/stripe'),
  cancelSubscriptionImmediately: (...args) => mockCancel(...args),
}));

require('./setup');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { app, createGuestSession, createTestLink, createTestUser, extractCookie, prisma } = require('./helpers');
const { throughCloudflare } = require('./throughCloudflare');
const config = require('../v2/config/environment');
const email = require('../v2/services/emailService');
const logger = require('../v2/utils/logger');
const providers = {
  google: require('../v2/services/googleOAuth'),
  github: require('../v2/services/githubOAuth'),
};

const SETTINGS = `${config.frontend.url}/settings`;
const NEW_PASSWORD = 'Brand-New-Pass1!';

let count = 0;
const unique = () => `${Date.now()}_${++count}`;
// A new address each time, so that the limits by visitor don't add up
const visitor = () => throughCloudflare(`198.51.${Math.floor(count / 250)}.${(count++ % 250) + 1}`);

const session = (id, claims = {}) =>
  jwt.sign({ id, ...claims }, process.env.V2_AUTH_SECRET_KEY, {
    expiresIn: '7d', algorithm: 'HS256', issuer: 'linkkk-api', audience: 'linkkk-users',
  });

const withPassword = async () => {
  const name = unique();
  return createTestUser(`test_set_${name}`, `old_${name}@example.com`);
};

const withProvider = async (provider = 'google') => {
  const name = unique();
  const user = await prisma.user.create({
    data: {
      username: `test_oa_${name}`, email: `old_${name}@example.com`,
      oauthProvider: provider, oauthId: `id-${name}`,
    },
  });
  return { user, token: session(user.id) };
};

const cookies = (...pairs) => pairs.filter(Boolean).join('; ');
const put = (token, body, extra) =>
  request(app).put('/user').set(visitor()).set('Cookie', cookies(`token=${token}`, extra)).send(body);
const remove = (token, body, extra) =>
  request(app).delete('/user').set(visitor()).set('Cookie', cookies(`token=${token}`, extra)).send(body);
const stored = (id) => prisma.user.findUnique({ where: { id } });
const alive = async (token) =>
  (await request(app).get('/auth/validate').set(visitor()).set('Cookie', `token=${token}`)).status === 200;

const resetLink = async (userId) => {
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

const startConfirming = async (token, provider, action = 'delete') => {
  providers[provider].getAuthorizationUrl.mockImplementation((state) => `https://provider.test/?state=${state}`);
  const res = await request(app).get(`/auth/oauth/confirm?action=${action}`).set(visitor()).set('Cookie', `token=${token}`);
  return {
    res,
    cookie: `oauth_confirm=${extractCookie(res.headers['set-cookie'], 'oauth_confirm')}`,
    state: res.headers.location && new URL(res.headers.location).searchParams.get('state'),
  };
};
// The provider says who signed in there
const comeBack = (provider, oauthId, { cookie, state }) => {
  providers[provider].exchangeCodeForToken.mockResolvedValue({ access_token: 'x' });
  providers[provider].getUserInfo.mockResolvedValue({ id: oauthId, email: 'someone@else.test', name: 'Someone' });
  return request(app).get(`/auth/callback/${provider}?code=c&state=${state}`).set(visitor()).set('Cookie', cookie);
};
const confirmed = async ({ user, token }, action = 'delete') => {
  const back = await comeBack(user.oauthProvider, user.oauthId, await startConfirming(token, user.oauthProvider, action));
  return `account_confirmation=${extractCookie(back.headers['set-cookie'], 'account_confirmation')}`;
};

// The three things that ask who is doing it
const ACTIONS = {
  'changing the email': {
    action: 'email',
    act: (token, proof, extra) => put(token, { email: `new_${unique()}@example.com`, ...proof }, extra),
    done: async (user) => (await stored(user.id)).email !== user.email,
  },
  'changing the password': {
    action: 'password',
    act: (token, proof, extra) => put(token, { password: NEW_PASSWORD, ...proof }, extra),
    done: async (user) => (await stored(user.id)).password !== user.password,
  },
  'deleting the account': {
    action: 'delete',
    act: (token, proof, extra) => remove(token, proof, extra),
    done: async (user) => (await stored(user.id)) === null,
  },
};
const each = Object.entries(ACTIONS);

beforeEach(() => {
  email.sendEmailChangedNotice.mockResolvedValue(true);
  email.sendPasswordChangedNotice.mockResolvedValue(true);
});

describe('Accounts with a password', () => {
  it.each(each)('%s needs the password', async (_name, { act, done }) => {
    const { user, token, password } = await withPassword();

    for (const nothing of [{}, { currentPassword: '' }]) {
      const res = await act(token, nothing);
      expect([res.status, res.body.code]).toEqual([400, 'CURRENT_PASSWORD_REQUIRED']);
    }
    const wrong = await act(token, { currentPassword: 'Wrong-Pass-9!' });
    expect([wrong.status, wrong.body.code]).toEqual([400, 'CURRENT_PASSWORD_INVALID']);
    expect(await done(user)).toBe(false);

    expect((await act(token, { currentPassword: password })).status).toBe(200);
    expect(await done(user)).toBe(true);
  });

  it.each([['a list', ['x']], ['an object', { a: 1 }], ['a number', 5]])(
    'deleting does not take %s as the password', async (_name, currentPassword) => {
      const { user, token } = await withPassword();
      expect((await remove(token, { currentPassword })).status).toBe(400);
      expect(await stored(user.id)).not.toBeNull();
    });

  it('the confirmation of the provider does not replace the password', async () => {
    const { user, token } = await withPassword();
    await prisma.user.update({ where: { id: user.id }, data: { oauthProvider: 'google', oauthId: `id-${user.id}` } });
    const proof = await confirmed({ user: await stored(user.id), token });
    expect((await remove(token, {}, proof)).body.code).toBe('CURRENT_PASSWORD_REQUIRED');
  });

  it('does not stop the billing until the password is right', async () => {
    const { user, token, password } = await withPassword();
    await prisma.subscription.create({
      data: { userId: user.id, status: 'ACTIVE', stripeCustomerId: `cus_${user.id}`, stripeSubscriptionId: `sub_${user.id}` },
    });
    await remove(token, { currentPassword: 'Wrong-Pass-9!' });
    expect(mockCancel).not.toHaveBeenCalled();
    await remove(token, { currentPassword: password });
    expect(mockCancel).toHaveBeenCalledWith(`sub_${user.id}`);
  });

  it('does not delete the account if the billing could not be stopped', async () => {
    const { user, token, password } = await withPassword();
    await prisma.subscription.create({
      data: { userId: user.id, status: 'ACTIVE', stripeCustomerId: `cus_${user.id}`, stripeSubscriptionId: `sub_${user.id}` },
    });
    const link = await createTestLink(user.id);
    mockCancel.mockRejectedValueOnce(new Error('Stripe is down'));
    expect((await remove(token, { currentPassword: password })).status).toBe(500);
    expect(await stored(user.id)).not.toBeNull();
    expect(await prisma.link.findUnique({ where: { id: link.id } })).not.toBeNull();
    expect(await alive(token)).toBe(true);

    // And it can be tried again
    expect((await remove(token, { currentPassword: password })).status).toBe(200);
    expect(await stored(user.id)).toBeNull();
  });

  it('the name, or the email left as it was, need nothing', async () => {
    const { user, token } = await withPassword();
    const res = await put(token, { username: `test_n_${unique()}`.slice(0, 25), email: user.email });
    expect(res.status).toBe(200);
    expect(await alive(token)).toBe(true);
    expect(email.sendEmailChangedNotice).not.toHaveBeenCalled();
  });

  it('does not say that an email is taken until the password is right', async () => {
    const { token, password } = await withPassword();
    const other = await withPassword();
    expect((await put(token, { email: other.user.email })).body.code).toBe('CURRENT_PASSWORD_REQUIRED');
    expect((await put(token, { email: other.user.email, currentPassword: password })).body.code).toBe('EMAIL_EXISTS');
    expect(email.sendEmailChangedNotice).not.toHaveBeenCalled();
    expect(await alive(token)).toBe(true);
  });
});

describe('Changing the email', () => {
  it('closes the other sessions and keeps this one', async () => {
    const { user, token, password } = await withPassword();
    const other = session(user.id, { iat: Math.floor(Date.now() / 1000) - 60 });
    expect(await alive(other)).toBe(true);

    const res = await put(token, { email: `new_${unique()}@example.com`, currentPassword: password });
    expect(res.status).toBe(200);
    expect(await alive(other)).toBe(false);
    expect(await alive(token)).toBe(false);
    expect(await alive(extractCookie(res.headers['set-cookie'], 'token'))).toBe(true);
  });

  it('cancels the recovery links already sent', async () => {
    const { user, token, password } = await withPassword();
    const link = await resetLink(user.id);
    await put(token, { email: `new_${unique()}@example.com`, currentPassword: password });
    const res = await request(app).post('/auth/reset-password').set(visitor())
      .send({ token: link, password: NEW_PASSWORD });
    expect(res.body.code).toBe('INVALID_RESET_TOKEN');
  });

  it('a recovery asked for just before does not leave a link afterwards', async () => {
    const { user, password, token } = await withPassword();
    // The request has read the account and is about to write the link when the
    // email changes
    const find = prisma.passwordResetToken.findFirst;
    let release;
    let reached;
    const waiting = new Promise((resolve) => { reached = resolve; });
    jest.spyOn(prisma.passwordResetToken, 'findFirst').mockImplementationOnce(async (...args) => {
      reached();
      await new Promise((resolve) => { release = resolve; });
      return find.apply(prisma.passwordResetToken, args);
    });
    await request(app).post('/auth/forgot-password').set(visitor()).send({ email: user.email });
    await waiting;
    await put(token, { email: `new_${unique()}@example.com`, currentPassword: password });
    release();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);
    expect(email.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('tells the old address', async () => {
    const { user, token, password } = await withPassword();
    const newEmail = `new_${unique()}@example.com`;
    await put(token, { email: newEmail, currentPassword: password });
    expect(email.sendEmailChangedNotice).toHaveBeenCalledTimes(1);
    expect(email.sendEmailChangedNotice).toHaveBeenCalledWith({ toEmail: user.email, newEmail });
    expect(email.sendPasswordChangedNotice).not.toHaveBeenCalled();
  });

  it.each([
    ['is not sent', () => Promise.resolve(false)],
    ['breaks', () => Promise.reject(new Error('provider down'))],
    ['never ends', () => new Promise(() => {})],
  ])('stays done if the notice %s', async (_name, sending) => {
    const logged = jest.spyOn(logger, 'error').mockImplementation(() => {});
    email.sendEmailChangedNotice.mockImplementation(sending);
    const { user, token, password } = await withPassword();
    const res = await put(token, { email: `new_${unique()}@example.com`, currentPassword: password });
    expect(res.status).toBe(200);
    expect((await stored(user.id)).email).not.toBe(user.email);
    if (_name !== 'never ends') {
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(logged).toHaveBeenCalledWith('Account notice not sent', expect.objectContaining({ userId: user.id }));
      expect(JSON.stringify(logged.mock.calls)).not.toContain('@example.com');
    }
  });
});

describe('Notice of the password', () => {
  it('goes to the address of the account when it changes', async () => {
    const { user, token, password } = await withPassword();
    await put(token, { password: NEW_PASSWORD, currentPassword: password });
    expect(email.sendPasswordChangedNotice).toHaveBeenCalledWith({ toEmail: user.email });
  });

  it('goes to the old address when the email changes at once', async () => {
    const { user, token, password } = await withPassword();
    await put(token, { password: NEW_PASSWORD, email: `new_${unique()}@example.com`, currentPassword: password });
    expect(email.sendPasswordChangedNotice).toHaveBeenCalledWith({ toEmail: user.email });
  });

  it('is sent after the recovery link too', async () => {
    const { user } = await withPassword();
    const token = await resetLink(user.id);
    await request(app).post('/auth/reset-password').set(visitor()).send({ token, password: NEW_PASSWORD }).expect(200);
    expect(email.sendPasswordChangedNotice).toHaveBeenCalledWith({ toEmail: user.email });
  });

  it('is sent when it is set for the first time', async () => {
    const account = await withProvider();
    await put(account.token, { password: NEW_PASSWORD }, await confirmed(account, 'password')).expect(200);
    expect(email.sendPasswordChangedNotice).toHaveBeenCalledWith({ toEmail: account.user.email });
  });
});

describe('Accounts without a password', () => {
  it.each(each)('%s needs the provider of the account', async (_name, { act, done, action }) => {
    const account = await withProvider();
    const res = await act(account.token, { currentPassword: 'Whatever-1!' });
    expect([res.status, res.body.code]).toEqual([403, 'ACCOUNT_CONFIRMATION_REQUIRED']);
    expect(await done(account.user)).toBe(false);

    expect((await act(account.token, {}, await confirmed(account, action))).status).toBe(200);
    expect(await done(account.user)).toBe(true);
  });

  it.each(each)('%s does not take a confirmation asked for something else', async (_name, { act, done, action }) => {
    const account = await withProvider();
    for (const other of ['email', 'password', 'delete'].filter((name) => name !== action)) {
      const res = await act(account.token, {}, await confirmed(account, other));
      expect([res.status, res.body.code]).toEqual([403, 'ACCOUNT_CONFIRMATION_REQUIRED']);
    }
    expect(await done(account.user)).toBe(false);
  });

  it('one confirmation does not change the email and the password together', async () => {
    const account = await withProvider();
    for (const action of ['email', 'password']) {
      const both = { email: `new_${unique()}@example.com`, password: NEW_PASSWORD };
      expect((await put(account.token, both, await confirmed(account, action))).status).toBe(403);
    }
    expect(await stored(account.user.id)).toMatchObject({ email: account.user.email, password: null });
  });

  it.each(['', 'other', 'delete&action=email', 'constructor'])('does not confirm an unknown action: "%s"', async (action) => {
    const { token } = await withProvider();
    const { res, cookie } = await startConfirming(token, 'google', action);
    expect(res.headers.location).toBe(`${SETTINGS}?confirmed=0`);
    expect(cookie).toBe('oauth_confirm=null');
  });

  it('works with GitHub too', async () => {
    const account = await withProvider('github');
    expect((await remove(account.token, {}, await confirmed(account))).status).toBe(200);
  });

  it('a session just opened is not enough', async () => {
    const { user } = await withProvider();
    expect((await remove(session(user.id), {})).status).toBe(403);
  });

  it('comes back to the settings without signing in again or creating anything', async () => {
    const account = await withProvider();
    const users = await prisma.user.count();
    const back = await comeBack('google', account.user.oauthId, await startConfirming(account.token, 'google'));
    expect(back.headers.location).toBe(`${SETTINGS}?confirmed=1&action=delete`);
    const set = back.headers['set-cookie'];
    expect(extractCookie(set, 'token=')).toBeNull();
    expect(set.find((cookie) => cookie.startsWith('account_confirmation='))).toMatch(/Max-Age=300;.*HttpOnly/);
    expect(await prisma.user.count()).toBe(users);
  });

  it.each(['google', 'github'])('another account of %s does not confirm', async (provider) => {
    const account = await withProvider(provider);
    const other = await withProvider(provider);
    for (const id of [other.user.oauthId, 'nobody-here']) {
      const back = await comeBack(provider, id, await startConfirming(account.token, provider));
      expect(back.headers.location).toBe(`${SETTINGS}?confirmed=0&action=delete`);
      expect(extractCookie(back.headers['set-cookie'], 'account_confirmation')).toBeFalsy();
    }
  });

  it('the same number in the other provider does not confirm', async () => {
    const account = await withProvider('google');
    const back = await comeBack('github', account.user.oauthId, await startConfirming(account.token, 'google'));
    expect(back.headers.location).toBe(`${SETTINGS}?confirmed=0&action=delete`);
    expect(extractCookie(back.headers['set-cookie'], 'account_confirmation')).toBeFalsy();
  });

  it('the confirmation of one account does not serve another', async () => {
    const mine = await confirmed(await withProvider());
    const { token } = await withProvider();
    expect((await remove(token, {}, mine)).status).toBe(403);
  });

  it('cannot be used twice', async () => {
    const account = await withProvider();
    const proof = await confirmed(account, 'email');
    const first = await put(account.token, { email: `new_${unique()}@example.com` }, proof);
    expect(first.status).toBe(200);
    const current = extractCookie(first.headers['set-cookie'], 'token');
    for (const [, { act }] of each) expect((await act(current, {}, proof)).status).toBe(403);
  });

  it('ends after five minutes', async () => {
    const account = await withProvider();
    const proof = await confirmed(account);
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now');
    clock.mockReturnValue(now + 5 * 60 * 1000 + 2000);
    expect((await remove(account.token, {}, proof)).status).toBe(403);
    clock.mockReturnValue(now + 4 * 60 * 1000);
    expect((await remove(account.token, {}, proof)).status).toBe(200);
    clock.mockRestore();
  });

  it('nothing else signed by the server serves as a confirmation', async () => {
    const account = await withProvider();
    const { cookie } = await startConfirming(account.token, 'google');
    const link = jwt.sign({ id: account.user.id, type: 'oauth_link' }, process.env.V2_AUTH_SECRET_KEY, { expiresIn: '5m' });
    for (const value of [account.token, link, cookie.split('=')[1], 'x']) {
      expect((await remove(account.token, {}, `account_confirmation=${value}`)).status).toBe(403);
    }
  });

  it('the confirmation is not a session', async () => {
    const proof = (await confirmed(await withProvider())).split('=')[1];
    expect(await alive(proof)).toBe(false);
  });

  it('leaves for ten minutes with a cookie that comes back from another site', async () => {
    const { res } = await startConfirming((await withProvider()).token, 'google');
    const cookie = res.headers['set-cookie'].find((value) => value.startsWith('oauth_confirm='));
    expect(cookie).toMatch(/Max-Age=600;/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
  });

  describe.each(['google', 'github'])('coming back from %s without confirming', (provider) => {
    const back = (query, cookie = 'x=1') =>
      request(app).get(`/auth/callback/${provider}?${query}`).set(visitor()).set('Cookie', cookie);
    const expectSettings = (res, result) => {
      expect(res.headers.location).toBe(`${SETTINGS}?confirmed=${result}&action=email`);
      expect(extractCookie(res.headers['set-cookie'], 'account_confirmation')).toBeFalsy();
    };
    let start;
    beforeEach(async () => {
      const account = await withProvider(provider);
      start = { ...(await startConfirming(account.token, provider, 'email')), account };
    });

    it('says that it was canceled', async () => {
      expectSettings(await back(`error=access_denied&state=${start.state}`, start.cookie), 'canceled');
    });

    it('goes back to the settings when the provider fails', async () => {
      jest.spyOn(logger, 'error').mockImplementation(() => {});
      expectSettings(await back(`error=server_error&state=${start.state}`, start.cookie), '0');
      providers[provider].exchangeCodeForToken.mockRejectedValueOnce(new Error('down'));
      expectSettings(await back(`code=c&state=${start.state}`, start.cookie), '0');
    });

    it('says that it no longer serves after ten minutes', async () => {
      const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60 * 1000);
      expectSettings(await back(`code=c&state=${start.state}`, start.cookie), 'expired');
      clock.mockRestore();
      // The browser has already forgotten the cookie
      expectSettings(await back(`code=c&state=${start.state}`), 'expired');
    });

    it('with two tabs, the older one says it and the newer one still serves', async () => {
      const newer = await startConfirming(start.account.token, provider, 'email');
      const older = await back(`code=c&state=${start.state}`, newer.cookie);
      expectSettings(older, 'expired');
      expect(older.headers['set-cookie']?.some((value) => value.startsWith('oauth_confirm='))).toBeFalsy();
      const good = await comeBack(provider, start.account.user.oauthId, newer);
      expect(good.headers.location).toBe(`${SETTINGS}?confirmed=1&action=email`);
    });

    it('signing in goes on ending in its own page', async () => {
      const res = await back(`code=c&state=${'a'.repeat(64)}`, start.cookie);
      expect(res.headers.location).toBe(`${config.frontend.url}/auth/login?error=oauth_failed`);
    });

    it('an invented action is not repeated in the address', async () => {
      const res = await back(`code=c&state=confirm.nothing%26x%3D1.${'a'.repeat(64)}`);
      expect(res.headers.location).toBe(`${SETTINGS}?confirmed=expired`);
    });
  });

  it('coming back with another state does not confirm', async () => {
    const account = await withProvider();
    const start = await startConfirming(account.token, 'google');
    const back = await comeBack('google', account.user.oauthId, { ...start, state: 'f'.repeat(64) });
    expect(extractCookie(back.headers['set-cookie'], 'account_confirmation')).toBeFalsy();
  });

  it('a banned account cannot confirm', async () => {
    const account = await withProvider();
    const start = await startConfirming(account.token, 'google');
    await prisma.user.update({ where: { id: account.user.id }, data: { blockedAt: new Date() } });
    const back = await comeBack('google', account.user.oauthId, start);
    expect(back.headers.location).toBe(`${SETTINGS}?confirmed=0&action=delete`);
  });

  it('without a session goes to sign in, and the page knows why', async () => {
    const { user } = await withProvider();
    const closed = session(user.id, { iat: Math.floor(Date.now() / 1000) - 60 });
    await prisma.user.update({ where: { id: user.id }, data: { passwordChangedAt: new Date() } });
    const { cookies: guest } = await createGuestSession();
    for (const cookie of ['x=1', `token=${closed}`, 'token=x', guest]) {
      const res = await request(app).get('/auth/oauth/confirm?action=email').set(visitor()).set('Cookie', cookie);
      expect(res.headers.location).toBe(`${config.frontend.url}/auth/login?error=session_expired`);
      expect(extractCookie(res.headers['set-cookie'], 'oauth_confirm')).toBeFalsy();
    }
  });

  it('an account without a provider goes back to the settings', async () => {
    const { token } = await withPassword();
    const { res } = await startConfirming(token, 'google');
    expect(res.headers.location).toBe(`${SETTINGS}?confirmed=0&action=delete`);
  });

  it('still can set a password with the recovery link', async () => {
    const { user } = await withProvider();
    await request(app).post('/auth/forgot-password').set(visitor()).send({ email: user.email }).expect(200);
    for (let i = 0; i < 100 && !email.sendPasswordResetEmail.mock.calls.length; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const [{ toEmail, resetUrl }] = email.sendPasswordResetEmail.mock.calls[0];
    expect(toEmail).toBe(user.email);
    const token = new URL(resetUrl).searchParams.get('token');
    await request(app).post('/auth/reset-password').set(visitor()).send({ token, password: NEW_PASSWORD }).expect(200);
    expect((await stored(user.id)).password).not.toBeNull();
  });
});

describe('Two changes at once', () => {
  // Both have been allowed before either of them is written
  const together = (...requests) => {
    const write = prisma.$transaction.bind(prisma);
    let arrived = 0;
    let open;
    const both = new Promise((resolve) => { open = resolve; });
    const spy = jest.spyOn(prisma, '$transaction').mockImplementation(async (...args) => {
      if (++arrived === requests.length) open();
      await both;
      return write(...args);
    });
    return Promise.all(requests.map((send) => send())).finally(() => spy.mockRestore());
  };

  it.each([
    ['confirmation', withProvider, async (account) => [{}, await confirmed(account, 'email')]],
    ['password', withPassword, async ({ password }) => [{ currentPassword: password }]],
  ])('the same %s serves for one', async (_name, create, prove) => {
    const account = await create();
    const [proof, cookie] = await prove(account);
    const change = () => put(account.token, { email: `new_${unique()}@example.com`, ...proof }, cookie);
    const results = await together(change, change);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 401]);
    expect(email.sendEmailChangedNotice).toHaveBeenCalledTimes(1);
  });

  it('deleting does not go on if the email has just changed', async () => {
    const { user, token, password } = await withPassword();
    await createTestLink(user.id);
    const results = await together(
      () => put(token, { email: `new_${unique()}@example.com`, currentPassword: password }),
      () => remove(token, { currentPassword: password })
    );
    expect(results.filter(({ status }) => status === 200)).toHaveLength(1);
    const links = await prisma.link.count({ where: { userId: user.id } });
    expect(links).toBe((await stored(user.id)) ? 1 : 0);
  });
});

describe('Wrong passwords', () => {
  const guess = (token) => remove(token, { currentPassword: 'Wrong-Pass-9!' });

  it('ten in a session, wherever they come from, even all at once', async () => {
    const { user, token, password } = await withPassword();
    const results = await Promise.all(Array.from({ length: 14 }, () => guess(token)));
    expect(results.filter(({ status }) => status === 400)).toHaveLength(10);
    expect(results.filter(({ body }) => body.code === 'RATE_LIMIT_EXCEEDED')).toHaveLength(4);

    // Not even the right one, in any of the three
    for (const [, { act }] of each) expect((await act(token, { currentPassword: password })).status).toBe(429);

    // Nor sending the same session another way
    const header = await request(app).delete('/user').set(visitor())
      .set('Authorization', `Bearer ${token}`).send({ currentPassword: password });
    expect(header.status).toBe(429);

    // The owner signs in again and can go on
    const again = session(user.id, { iat: Math.floor(Date.now() / 1000) - 5 });
    expect((await remove(again, { currentPassword: password })).status).toBe(200);
  });

  it('start again after fifteen minutes', async () => {
    const { token, password } = await withPassword();
    for (let i = 0; i < 10; i++) await guess(token);
    expect((await guess(token)).status).toBe(429);
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 15 * 60 * 1000 + 1000);
    expect((await remove(token, { currentPassword: password })).status).toBe(200);
    clock.mockRestore();
  });

  it('do not keep the session from changing the name', async () => {
    const { token } = await withPassword();
    for (let i = 0; i < 11; i++) await guess(token);
    expect((await put(token, { username: `test_n_${unique()}`.slice(0, 25) })).status).toBe(200);
  });
});

describe('What the web knows about the session', () => {
  const ask = async (token) =>
    (await request(app).get('/auth/validate').set(visitor()).set('Cookie', `token=${token}`)).body.data.user;

  it('whether there is a password, never the password', async () => {
    const one = await ask((await withPassword()).token);
    expect(one).toMatchObject({ hasPassword: true, oauthProvider: null });
    const other = await ask((await withProvider('github')).token);
    expect(other).toMatchObject({ hasPassword: false, oauthProvider: 'github' });
    for (const user of [one, other]) {
      expect(user).not.toHaveProperty('password');
      expect(user).not.toHaveProperty('oauthId');
    }
  });
});
