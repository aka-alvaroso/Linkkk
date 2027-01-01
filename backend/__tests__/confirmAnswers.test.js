/**
 * The addresses that Google and GitHub send the browser to always answer, and
 * with a page of the site when the person was confirming their account.
 */

// The figures of production
jest.mock('../v2/config/environment', () => {
  const real = jest.requireActual('../v2/config/environment');
  return { ...real, env: { ...real.env, isDevelopment: false } };
});
jest.mock('../v2/services/googleOAuth');
jest.mock('../v2/services/githubOAuth');

require('./setup');
const request = require('supertest');
const { app, createTestUser, prisma } = require('./helpers');
const { throughCloudflare } = require('./throughCloudflare');
const config = require('../v2/config/environment');
const google = require('../v2/services/googleOAuth');
const logger = require('../v2/utils/logger');

const SETTINGS = `${config.frontend.url}/settings`;
let people = 0;
const newVisitor = () => throughCloudflare(`198.51.100.${++people}`);
const get = (path, headers = newVisitor()) => request(app).get(path).set(headers).timeout(3000);

describe('Parameters that are not text', () => {
  const STRANGE = ['state[toString]=x', 'state[]=confirm.email.x', 'state=a&state=b', 'state[length]=64', 'state[a][b]=c', ''];
  const cookies = ['x=1', `oauth_state=${'a'.repeat(64)}`, 'oauth_state=j:{"length":64}', 'oauth_confirm=j:{"a":1}'];

  beforeEach(() => {
    for (const level of ['warn', 'error']) jest.spyOn(logger, level).mockImplementation(() => {});
  });

  it.each(['google', 'github'])('coming back from %s ends in the page to sign in', async (provider) => {
    for (const query of STRANGE) {
      for (const cookie of cookies) {
        const res = await get(`/auth/callback/${provider}?code=c&${query}`, { ...newVisitor(), Cookie: cookie });
        expect(res.headers.location).toBe(`${config.frontend.url}/auth/login?error=oauth_failed`);
      }
    }
  });

  it('leaving to confirm goes back to the settings', async () => {
    const { token } = await createTestUser(`test_an_${Date.now()}`, `an_${Date.now()}@example.com`);
    for (const query of ['action[toString]=x', 'action[]=email', 'action=email&action=delete']) {
      const res = await get(`/auth/oauth/confirm?${query}`, { ...newVisitor(), Cookie: `token=${token}` });
      expect(res.headers.location).toBe(`${SETTINGS}?confirmed=0`);
    }
  });
});

describe('Too many confirmations', () => {
  const spend = async (visitor) => {
    for (let i = 0; i < 30; i++) expect((await get('/auth/oauth/confirm', visitor)).status).toBe(302);
  };

  it('leaving goes back to the settings, without reaching the provider', async () => {
    google.getAuthorizationUrl.mockReturnValue('https://provider.test/');
    const name = `test_lim_${Date.now()}`;
    const { user, token } = await createTestUser(name, `${name}@example.com`);
    await prisma.user.update({ where: { id: user.id }, data: { oauthProvider: 'google', oauthId: name } });
    const visitor = { ...newVisitor(), Cookie: `token=${token}` };
    await spend(visitor);

    for (const path of ['/auth/oauth/confirm?action=email', '/auth/OAuth/Confirm/?action=email']) {
      const res = await get(path, visitor);
      expect(res.headers.location).toBe(`${SETTINGS}?confirmed=limited&action=email`);
    }
    expect((await get('/auth/oauth/confirm?action=other', visitor)).headers.location).toBe(`${SETTINGS}?confirmed=limited`);
    expect(google.getAuthorizationUrl).not.toHaveBeenCalled();
  });

  it.each(['google', 'github'])('coming back from %s too', async (provider) => {
    const visitor = newVisitor();
    await spend(visitor);
    const res = await get(`/auth/callback/${provider}?code=c&state=confirm.delete.abc`, visitor);
    expect(res.headers.location).toBe(`${SETTINGS}?confirmed=limited&action=delete`);
    expect(google.exchangeCodeForToken).not.toHaveBeenCalled();
  });

  it('signing in goes back to the page to sign in, which says why', async () => {
    const visitor = newVisitor();
    await spend(visitor);
    for (const path of [
      '/auth/oauth/google', '/auth/oauth/github',
      `/auth/callback/google?code=c&state=${'a'.repeat(64)}`, '/auth/callback/github?state[toString]=x',
    ]) {
      const res = await get(path, visitor);
      expect(res.headers.location).toBe(`${config.frontend.url}/auth/login?error=too_many_attempts`);
    }
  });
});
