jest.mock('../../v2/config/environment', () => ({ env: { isDevelopment: false } }));

const { tryPassword } = require('../../v2/utils/passwordAttempts');

/** Comparisons that end when the test says so. */
const bench = () => {
  const started = [];
  const ending = [];
  return {
    started,
    attempt: (address, linkId, name = address) =>
      tryPassword({ linkId, address, compare: () => new Promise((resolve, reject) => { started.push(name); ending.push({ resolve, reject }); }) }),
    end: async (result = true) => {
      const { resolve, reject } = ending.shift();
      if (result instanceof Error) reject(result); else resolve(result);
      await new Promise(setImmediate);
    },
  };
};

let link = 0;
const newLink = () => ++link;

it('compares one password at a time in the whole server', async () => {
  const { started, attempt, end } = bench();
  const all = [attempt('a', newLink()), attempt('b', newLink()), attempt('c', newLink())];
  expect(started).toEqual(['a']);
  await end();
  expect(started).toEqual(['a', 'b']);
  await end();
  await end();
  expect(await Promise.all(all)).toEqual(['right', 'right', 'right']);
});

it('takes turns between addresses: who sends many waits behind who sends one', async () => {
  const { started, attempt, end } = bench();
  const all = [1, 2, 3, 4].map((n) => attempt('many', newLink(), `many ${n}`));
  all.push(attempt('one', newLink()), attempt('another', newLink()));
  for (let i = 0; i < 6; i++) await end();
  await Promise.all(all);
  expect(started).toEqual(['many 1', 'many 2', 'one', 'another', 'many 3', 'many 4']);
});

it('says that it is busy when too many wait, from an address and in all', async () => {
  const { started, attempt, end } = bench();
  const many = Array.from({ length: 45 }, () => attempt('many', newLink()));
  const rest = Array.from({ length: 25 }, (_, i) => attempt(`other ${i}`, newLink()));
  for (let i = 0; i < 61; i++) await end();

  const count = (results, what) => results.filter((result) => result === what).length;
  const [fromMany, fromRest] = [await Promise.all(many), await Promise.all(rest)];
  expect([count(fromMany, 'right'), count(fromMany, 'busy')]).toEqual([41, 4]);
  expect([count(fromRest, 'right'), count(fromRest, 'busy')]).toEqual([20, 5]);
  expect(started).toHaveLength(61);

  // And it goes on afterwards
  const next = attempt('many', newLink());
  await end();
  expect(await next).toBe('right');
});

it('a comparison that fails does not stop the rest', async () => {
  const { attempt, end } = bench();
  const broken = expect(attempt('a', newLink())).rejects.toThrow('broken');
  const next = attempt('b', newLink());
  await end(new Error('broken'));
  await broken;
  await end();
  expect(await next).toBe('right');
});

it('ten wrong ones from an address and twenty from everywhere close a link for an hour', async () => {
  const wrong = (address, linkId) => tryPassword({ linkId, address, compare: async () => false });
  const one = newLink();
  const results = [];
  for (let i = 0; i < 12; i++) results.push(await wrong('a', one));
  expect(results).toEqual([...Array(10).fill('wrong'), 'address_limit', 'address_limit']);
  for (let i = 0; i < 10; i++) expect(await wrong(`b${i}`, one)).toBe('wrong');
  expect(await wrong('c', one)).toBe('link_limit');
  expect(await wrong('a', newLink())).toBe('wrong');
});
