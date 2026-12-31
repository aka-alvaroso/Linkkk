const bcryptjs = require('bcryptjs');
const { hashPassword, comparePassword, isPasswordHash } = require('../../v2/utils/password');
const { runIsolated } = require('../runIsolated');

const BODY = 'abcdefghijklmnopqrstuuKkO5bCkM8wzCxhLzC1kH5Pj0n1k6Zay'.slice(0, 53);
const FAKE = (cost, prefix = '$2b') => `${prefix}$${cost}$${BODY}`;

describe('comparePassword', () => {
  it('opens with the hashes the server creates, now and before', async () => {
    expect(await comparePassword('secret', await hashPassword('secret'))).toBe(true);
    expect(await comparePassword('other', await hashPassword('secret'))).toBe(false);
    // Cost used until November 2025
    expect(await comparePassword('secret', await bcryptjs.hash('secret', 10))).toBe(true);
  });

  it('does not open with a cost the server never used, even with the right password', async () => {
    for (const cost of [4, 9, 11]) {
      expect(await comparePassword('secret', await bcryptjs.hash('secret', cost))).toBe(false);
    }
  });

  it.each(['14', '20', '31', '99'])('answers promptly for a stored cost of %s', async (cost) => {
    const { timedOut, result } = await runIsolated(`
      const { comparePassword } = require('./v2/utils/password');
      done(await comparePassword('x', ${JSON.stringify(FAKE(cost))}));
    `, 900 + 1500);
    expect(timedOut).toBe(false);
    expect(result).toBe(false);
  }, 15000);

  it.each([
    [undefined], [null], [''], [42], [{}], ['plain text'], ['$2b$12$short'], [`${FAKE('12')}x`], [`${FAKE('12')}\n`],
  ])('returns false for a stored value that is not a hash: %p', async (stored) => {
    expect(await comparePassword('secret', stored)).toBe(false);
  });

  it('keeps opening with passwords longer than bcrypt reads, stored before the limit', async () => {
    for (const long of ['a'.repeat(300), 'ñ'.repeat(200), `a${'😀'.repeat(150)}`]) {
      const stored = await bcryptjs.hash(long, 10);
      expect(await comparePassword(long, stored)).toBe(true);
      expect(await comparePassword(`b${long.slice(1)}`, stored)).toBe(false);
    }
  });
});

describe('isPasswordHash', () => {
  it('recognises hashes of any cost and leaves normal passwords alone', () => {
    for (const cost of ['04', '10', '12', '31']) expect(isPasswordHash(FAKE(cost))).toBe(true);
    expect(isPasswordHash(FAKE('12', '$2a'))).toBe(true);
    expect(isPasswordHash(FAKE('12', '$2y'))).toBe(true);
    for (const text of ['$2 off', '$2b$12$', 'secret', '']) expect(isPasswordHash(text)).toBe(false);
  });
});
