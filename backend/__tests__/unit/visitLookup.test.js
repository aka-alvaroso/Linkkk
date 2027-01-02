/**
 * What we look up about the address of a visitor, and what is remembered.
 */

const logger = require('../../v2/utils/logger');

const MAX = 10000;
const answer = (country) => ({
  ok: true,
  json: async () => ({ location: { country_code: country }, risk: { is_vpn: true, is_datacenter: false } }),
});
const ip = (i) => `10.${i >> 16}.${(i >> 8) & 255}.${i & 255}`;

let access;
let now;
let asked;
beforeEach(() => {
  jest.isolateModules(() => { access = jest.requireActual('../../v2/utils/access'); });
  now = Date.now();
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(logger, 'error').mockImplementation(() => {});
  asked = jest.spyOn(global, 'fetch').mockImplementation(async () => answer('ES'));
});
afterEach(() => jest.restoreAllMocks());

const fill = async (from = 0, count = MAX) => {
  for (let i = from; i < from + count; i++) await access.defineCountry(ip(i));
};

it('goes on answering, and remembering, after thousands of visitors', async () => {
  await fill();
  for (let i = MAX; i < MAX + 50; i++) expect(await access.defineCountry(ip(i))).toBe('ES');

  asked.mockClear();
  expect(await access.defineIsVPN(ip(MAX + 49))).toBe(true);
  expect(await access.defineCountry(ip(MAX - 1))).toBe('ES');
  expect(asked).not.toHaveBeenCalled();
});

it('forgets the oldest ones to make room', async () => {
  await fill();
  await fill(MAX, 2);
  asked.mockClear();
  await access.defineCountry(ip(2));
  expect(asked).not.toHaveBeenCalled();
  await access.defineCountry(ip(0));
  expect(asked).toHaveBeenCalledTimes(1);
});

it('goes on after thousands of visitors if the service does not answer', async () => {
  await fill();
  asked.mockRejectedValue(new Error('down'));
  expect(await access.defineCountry(ip(MAX))).toBe('UNKNOWN');
  expect(await access.defineIsVPN(ip(MAX))).toBe(false);
  expect(await access.defineIsDatacenter(ip(MAX))).toBe(false);
  // And it is not asked again for a while
  expect(asked).toHaveBeenCalledTimes(MAX + 1);
});

it('remembers an answer for an hour and a failure for five minutes', async () => {
  const MINUTE = 60 * 1000;
  await access.defineCountry('203.0.113.1');
  asked.mockResolvedValue({ ok: false, status: 429 });
  expect(await access.defineCountry('203.0.113.2')).toBe('UNKNOWN');
  asked.mockClear().mockImplementation(async () => answer('FR'));

  now += 4 * MINUTE;
  expect(await access.defineCountry('203.0.113.2')).toBe('UNKNOWN');
  now += 2 * MINUTE;
  expect(await access.defineCountry('203.0.113.2')).toBe('FR');
  now += 53 * MINUTE;
  expect(await access.defineCountry('203.0.113.1')).toBe('ES');
  now += 2 * MINUTE;
  expect(await access.defineCountry('203.0.113.1')).toBe('FR');
});

it('asks once for everything about a visitor, also when several requests arrive together', async () => {
  const { defineCountry, defineIsVPN, defineIsDatacenter } = access;
  expect(await Promise.all([defineCountry('203.0.113.3'), defineIsVPN('203.0.113.3'), defineIsDatacenter('203.0.113.3')]))
    .toEqual(['ES', true, false]);
  expect(asked).toHaveBeenCalledTimes(1);
});

it('does not wait more than two seconds, not even for half an answer', async () => {
  const waitFor = (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  const started = performance.now();
  asked.mockImplementation(async (_url, { signal }) => ({ ok: true, json: () => waitFor(signal) }));
  expect(await access.defineCountry('203.0.113.4')).toBe('UNKNOWN');
  asked.mockImplementation((_url, { signal }) => waitFor(signal));
  expect(await access.defineCountry('203.0.113.5')).toBe('UNKNOWN');
  expect(performance.now() - started).toBeLessThan(5000);
}, 8000);
